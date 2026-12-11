<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Audit, Config, Db, Mailer, Policy, RateLimiter, Validator};
use App\Services\Setup;

final class Auth
{
    public static function hash(string $password): string
    {
        return password_hash($password, defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_BCRYPT);
    }

    public static function authenticate(string $token): ?array
    {
        $now = Db::now();
        $row = Db::one(
            'SELECT t.id AS token_id, t.last_used_at, u.id, u.email, u.full_name, u.phone, u.is_active, u.must_change_password
               FROM api_tokens t JOIN users u ON u.id = t.user_id
              WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ? AND u.is_active = 1',
            [hash('sha256', $token), $now]
        );
        if (!$row) {
            return null;
        }
        if (!$row['last_used_at'] || strtotime($row['last_used_at']) < time() - 60) {
            Db::exec('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [$now, $row['token_id']]);
        }
        $row['must_change_password'] = (int) $row['must_change_password'];
        return $row;
    }

    public static function issueToken(int $userId, string $client, ?string $device, string $ip): string
    {
        $token = bin2hex(random_bytes(32));
        $ttl = $client === 'mobile' ? 30 * 86400 : 12 * 3600;
        Db::insert('api_tokens', [
            'user_id' => $userId,
            'token_hash' => hash('sha256', $token),
            'client' => $client,
            'device_name' => $device ? substr($device, 0, 100) : null,
            'ip' => $ip,
            'created_at' => Db::now(),
            'expires_at' => date('Y-m-d H:i:s', time() + $ttl),
        ]);
        return $token;
    }

    public static function login(array $in, string $ip): array
    {
        $v = Validator::validate($in, [
            'email' => 'required|email',
            'password' => 'required|string|max:200',
            'client' => 'sometimes|in:web,mobile',
            'device_name' => 'sometimes|nullable|string|max:100',
        ]);
        RateLimiter::hit('login-ip:' . $ip, 30, 900);
        RateLimiter::hit('login-email:' . $v['email'], 8, 900);
        $user = Db::one('SELECT * FROM users WHERE lower(email) = lower(?)', [$v['email']]);
        $ok = password_verify($v['password'], $user['password_hash'] ?? '$2y$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234');
        if (!$user || !$ok) {
            Audit::log(null, 'auth.login_failed', 'user', $user['id'] ?? null, null, ['email' => $v['email']]);
            throw new ApiException(401, 'Invalid email or password.');
        }
        if (!$user['is_active']) {
            throw new ApiException(403, 'This account has been deactivated. Please contact your administrator.');
        }
        RateLimiter::clear('login-email:' . $v['email']);
        Db::update('users', (int) $user['id'], ['last_login_at' => Db::now()]);
        $token = self::issueToken((int) $user['id'], $v['client'] ?? 'web', $v['device_name'] ?? null, $ip);
        Audit::log($user, 'auth.login', 'user', (int) $user['id']);
        return ['token' => $token, 'user' => self::profile((int) $user['id'])];
    }

    public static function profile(int $userId): array
    {
        $u = Db::one('SELECT id, email, full_name, phone, is_active, must_change_password, last_login_at FROM users WHERE id = ?', [$userId]);
        $u['must_change_password'] = (bool) $u['must_change_password'];
        $u['permissions'] = Policy::permissions($u);
        $u['roles'] = Db::all(
            'SELECT ra.id AS assignment_id, r.slug AS role, r.name AS role_name, r.description AS role_description, o.id AS unit_id, o.name AS unit_name, o.code AS unit_code
               FROM role_assignments ra JOIN roles r ON r.id = ra.role_id JOIN org_units o ON o.id = ra.org_unit_id
              WHERE ra.user_id = ? ORDER BY r.id',
            [$userId]
        );
        $m = Db::one(
            'SELECT m.id, m.membership_number, m.first_name, m.last_name, m.status, m.org_unit_id, o.name AS unit_name, o.code AS unit_code,
                    m.photo_attachment_id, m.dob, m.address, m.joined_on
               FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?',
            [$userId]
        );
        $u['member'] = $m;
        $u['is_admin'] = count($u['permissions']) > 0;
        $scopes = [];
        foreach ($u['permissions'] as $perm) {
            $scopes[$perm] = array_values(array_unique(array_map('strval', Policy::paths($u, $perm))));
        }
        $u['scopes'] = (object) $scopes; // permission => unit path prefixes the permission applies to
        return $u;
    }

    public static function register(array $in, string $ip): array
    {
        RateLimiter::hit('register:' . $ip, 10, 3600);
        $v = Validator::validate($in, [
            'first_name' => 'required|string|max:80',
            'last_name' => 'required|string|max:80',
            'email' => 'required|email',
            'phone' => 'sometimes|nullable|string|max:40',
            'password' => 'required|password',
            'unit_id' => 'sometimes|nullable|int',
            'client' => 'sometimes|in:web,mobile',
        ]);
        // The section is optional: without one the member starts at the top level and an administrator assigns a section later.
        $unit = ($v['unit_id'] ?? null) === null
            ? Db::one('SELECT id, code FROM org_units WHERE id = ?', [Setup::rootUnitId()])
            : Db::one("SELECT id, code FROM org_units WHERE id = ? AND status = 'active'", [$v['unit_id']]);
        if (!$unit) {
            throw new ApiException(422, 'Validation failed', ['unit_id' => ['Choose a valid section.']]);
        }
        if (Db::one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [$v['email']])) {
            throw new ApiException(422, 'Validation failed', ['email' => ['An account with this email already exists.']]);
        }
        $userId = Db::tx(function () use ($v, $unit) {
            $uid = Db::insert('users', [
                'email' => $v['email'],
                'phone' => $v['phone'] ?? null,
                'full_name' => $v['first_name'] . ' ' . $v['last_name'],
                'password_hash' => self::hash($v['password']),
            ]);
            Members::createRecord([
                'first_name' => $v['first_name'], 'last_name' => $v['last_name'], 'email' => $v['email'],
                'phone' => $v['phone'] ?? null, 'org_unit_id' => (int) $unit['id'], 'status' => 'pending',
            ], $uid);
            $roleId = (int) Db::val("SELECT id FROM roles WHERE slug = 'member'");
            Db::insert('role_assignments', ['user_id' => $uid, 'role_id' => $roleId, 'org_unit_id' => (int) $unit['id']]);
            Audit::log(['id' => $uid], 'auth.register', 'user', $uid);
            return $uid;
        });
        $token = self::issueToken($userId, $v['client'] ?? 'web', null, $ip);
        return ['token' => $token, 'user' => self::profile($userId)];
    }

    public static function logout(array $user): void
    {
        Db::exec('UPDATE api_tokens SET revoked_at = ? WHERE id = ?', [Db::now(), $user['token_id']]);
        Audit::log($user, 'auth.logout', 'user', (int) $user['id']);
    }

    public static function revokeAll(int $userId, ?int $exceptTokenId = null): void
    {
        Db::exec(
            'UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?',
            [Db::now(), $userId, $exceptTokenId ?? 0]
        );
    }

    public static function forgot(string $email, string $ip): void
    {
        RateLimiter::hit('forgot:' . $ip, 5, 3600);
        $v = Validator::validate(['email' => $email], ['email' => 'required|email']);
        $user = Db::one('SELECT id, email, full_name FROM users WHERE lower(email) = lower(?) AND is_active = 1', [$v['email']]);
        if (!$user) {
            return; // never reveal whether an account exists
        }
        $token = bin2hex(random_bytes(24));
        Db::insert('password_resets', [
            'user_id' => $user['id'],
            'token_hash' => hash('sha256', $token),
            'expires_at' => date('Y-m-d H:i:s', time() + 3600),
        ]);
        $base = rtrim(Config::get('APP_URL', 'http://localhost:8080'), '/');
        Mailer::send($user['email'], 'Reset your password', "Hello {$user['full_name']},\nUse this link within 1 hour: $base/app/#/reset?token=$token\nIf you did not ask for this, ignore this message.");
        Audit::log($user, 'auth.password_reset_requested', 'user', (int) $user['id']);
    }

    /** Email a new account holder a link to choose her own password. Returns false if the email could not be sent. */
    public static function sendWelcome(int $userId): bool
    {
        $user = Db::one('SELECT id, email, full_name FROM users WHERE id = ?', [$userId]);
        if (!$user) {
            return false;
        }
        $token = bin2hex(random_bytes(24));
        Db::insert('password_resets', [
            'user_id' => $user['id'],
            'token_hash' => hash('sha256', $token),
            'expires_at' => date('Y-m-d H:i:s', time() + 7 * 86400),
        ]);
        $base = rtrim(Config::get('APP_URL', 'http://localhost:8080'), '/');
        return Mailer::send($user['email'], 'Set your password', "Hello {$user['full_name']},\nAn account has been made for you. Your sign-in email is {$user['email']}.\nChoose your password with this link within 7 days: $base/app/#/reset?token=$token\nIf the link has expired, use \"Forgot password\" on the sign-in page.");
    }

    public static function reset(array $in): void
    {
        $v = Validator::validate($in, ['token' => 'required|string|max:100', 'password' => 'required|password']);
        $row = Db::one(
            'SELECT id, user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
            [hash('sha256', $v['token']), Db::now()]
        );
        if (!$row) {
            throw new ApiException(422, 'This reset link is invalid or has expired.');
        }
        Db::tx(function () use ($row, $v) {
            Db::exec('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [self::hash($v['password']), Db::now(), $row['user_id']]);
            Db::exec('UPDATE password_resets SET used_at = ? WHERE id = ?', [Db::now(), $row['id']]);
            self::revokeAll((int) $row['user_id']);
            Audit::log(['id' => $row['user_id']], 'auth.password_reset', 'user', (int) $row['user_id']);
        });
    }

    public static function changePassword(array $user, array $in): void
    {
        $v = Validator::validate($in, ['current_password' => 'required|string|max:200', 'password' => 'required|password']);
        $hash = Db::val('SELECT password_hash FROM users WHERE id = ?', [$user['id']]);
        if (!password_verify($v['current_password'], (string) $hash)) {
            throw new ApiException(422, 'Validation failed', ['current_password' => ['Current password is incorrect.']]);
        }
        Db::exec('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [self::hash($v['password']), Db::now(), $user['id']]);
        self::revokeAll((int) $user['id'], (int) $user['token_id']);
        Audit::log($user, 'auth.password_changed', 'user', (int) $user['id']);
    }
}
