<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Audit, Db, Policy};

final class Members
{
    public const STATUSES = ['pending', 'active', 'inactive', 'suspended', 'deceased'];

    public static function nextNumber(int $unitId): string
    {
        $code = (string) Db::val('SELECT code FROM org_units WHERE id = ?', [$unitId]);
        $year = date('Y');
        $key = "member:$unitId:$year";
        Db::exec('INSERT INTO sequences(name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', [$key]);
        $n = (int) Db::val('SELECT value FROM sequences WHERE name = ?', [$key]);
        return sprintf('%s-%s-%04d', $code, $year, $n);
    }

    /** Inserts a member plus an active membership card. Must be called inside a transaction when combined with other writes. */
    public static function createRecord(array $d, ?int $userId = null): int
    {
        return (int) Db::tx(function () use ($d, $userId) {
            $id = Db::insert('members', [
                'user_id' => $userId,
                'org_unit_id' => $d['org_unit_id'],
                'membership_number' => self::nextNumber((int) $d['org_unit_id']),
                'first_name' => $d['first_name'],
                'last_name' => $d['last_name'],
                'dob' => $d['dob'] ?? null,
                'email' => $d['email'] ?? null,
                'phone' => $d['phone'] ?? null,
                'address' => $d['address'] ?? null,
                'status' => $d['status'] ?? 'pending',
                'joined_on' => $d['joined_on'] ?? date('Y-m-d'),
            ]);
            self::issueCard($id);
            return $id;
        });
    }

    public static function issueCard(int $memberId): string
    {
        Db::exec('UPDATE membership_cards SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', [Db::now(), $memberId]);
        $token = bin2hex(random_bytes(16));
        Db::insert('membership_cards', ['member_id' => $memberId, 'verify_token' => $token, 'issued_at' => Db::now()]);
        return $token;
    }

    public static function find(int $id): array
    {
        $m = Db::one(
            'SELECT m.*, o.name AS unit_name, o.code AS unit_code, o.path AS unit_path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ? AND m.deleted_at IS NULL',
            [$id]
        );
        if (!$m) {
            throw new ApiException(404, 'Member not found.');
        }
        return $m;
    }

    /**
     * Delete a member and her login account. A member with payments on record keeps an anonymous, hidden row so the
     * books still add up; everyone else is removed outright. The account is wiped (it cannot be removed, because the
     * audit log records what it did). Returns 'deleted' or 'anonymised'.
     */
    public static function erase(array $actor, int $memberId): string
    {
        $m = self::find($memberId);
        if (!Policy::canInPath($actor, 'members.manage', $m['unit_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $uid = $m['user_id'] !== null ? (int) $m['user_id'] : null;
        if ($uid !== null) {
            if ($uid === (int) $actor['id']) {
                throw new ApiException(422, 'You cannot delete your own account.');
            }
            if (!Policy::canInPath($actor, 'users.manage', $m['unit_path'])) {
                throw new ApiException(403, 'You do not have permission to delete login accounts.');
            }
            $held = Db::all("SELECT ra.org_unit_id, ra.role_id FROM role_assignments ra JOIN roles r ON r.id = ra.role_id WHERE ra.user_id = ? AND r.slug <> 'member'", [$uid]);
            foreach ($held as $a) {
                foreach (Db::all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [$a['role_id']]) as $p) {
                    if (!Policy::canIn($actor, $p['name'], (int) $a['org_unit_id'])) {
                        throw new ApiException(403, 'This person holds a role with rights you do not have. Ask someone above them to delete the account.');
                    }
                }
            }
        }
        $keep = (bool) Db::val('SELECT 1 FROM financial_transactions WHERE member_id = ? UNION ALL SELECT 1 FROM contribution_obligations WHERE member_id = ? LIMIT 1', [$memberId, $memberId]);
        $photo = $m['photo_attachment_id'] ? Db::one('SELECT * FROM attachments WHERE id = ?', [$m['photo_attachment_id']]) : null;
        Db::tx(function () use ($actor, $m, $memberId, $uid, $keep, $photo) {
            if ($uid !== null) {
                Db::exec('UPDATE users SET email = ?, full_name = ?, phone = NULL, password_hash = ?, is_active = 0, must_change_password = 0, updated_at = ? WHERE id = ?',
                    ["deleted-$uid@deleted.invalid", 'Deleted user', password_hash(bin2hex(random_bytes(24)), PASSWORD_DEFAULT), Db::now(), $uid]);
                foreach (['role_assignments', 'api_tokens', 'device_tokens', 'password_resets', 'notifications'] as $t) {
                    Db::exec("DELETE FROM $t WHERE user_id = ?", [$uid]);
                }
                Audit::log($actor, 'user.deleted', 'user', $uid, ['membership_number' => $m['membership_number']], null);
            }
            if ($keep) {
                Db::exec('UPDATE members SET user_id = NULL, first_name = ?, last_name = ?, dob = NULL, email = NULL, phone = NULL, address = NULL, photo_attachment_id = NULL, status = ?, directory_opt_in = 0, deleted_at = ?, updated_at = ? WHERE id = ?',
                    ['Deleted', 'member', 'inactive', Db::now(), Db::now(), $memberId]);
                Db::exec('UPDATE membership_cards SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', [Db::now(), $memberId]);
                Db::exec('DELETE FROM event_registrations WHERE member_id = ?', [$memberId]);
                Db::exec('DELETE FROM prayer_requests WHERE member_id = ?', [$memberId]);
            } else {
                Db::exec('DELETE FROM members WHERE id = ?', [$memberId]);
            }
            if ($photo) {
                Db::exec('DELETE FROM attachments WHERE id = ?', [$photo['id']]);
            }
            self::audit($actor, $keep ? 'member.anonymised' : 'member.deleted', $memberId, ['membership_number' => $m['membership_number']], null);
        });
        if ($photo) {
            Files::delete($photo);
        }
        return $keep ? 'anonymised' : 'deleted';
    }

    public static function csvSafe(mixed $v): string
    {
        $s = (string) ($v ?? '');
        return $s !== '' && strpbrk($s[0], "=+-@\t\r") !== false ? "'" . $s : $s;
    }

    public static function present(array $m): array
    {
        unset($m['unit_path']);
        return $m;
    }

    public static function audit(?array $user, string $action, int $id, mixed $before, mixed $after): void
    {
        Audit::log($user, $action, 'member', $id, $before, $after);
    }
}
