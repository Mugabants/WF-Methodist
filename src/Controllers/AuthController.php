<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Request, Response, Validator};
use App\Services\{Auth, Files, Members};

final class AuthController extends BaseController
{
    public function health(Request $r): Response
    {
        Db::val('SELECT 1');
        return $this->ok(['status' => 'ok', 'time' => date('c')]);
    }

    public function register(Request $r): Response
    {
        return $this->ok(Auth::register($r->body, $r->ip), 201);
    }

    public function login(Request $r): Response
    {
        return $this->ok(Auth::login($r->body, $r->ip));
    }

    public function logout(Request $r): Response
    {
        Auth::logout($r->user);
        return $this->ok(['message' => 'Signed out.']);
    }

    public function forgot(Request $r): Response
    {
        Auth::forgot((string) $r->input('email', ''), $r->ip);
        return $this->ok(['message' => 'If an account exists for that email, a reset link has been sent.']);
    }

    public function reset(Request $r): Response
    {
        Auth::reset($r->body);
        return $this->ok(['message' => 'Password updated. You can now sign in.']);
    }

    public function me(Request $r): Response
    {
        return $this->ok(Auth::profile((int) $r->user['id']));
    }

    public function updateMe(Request $r): Response
    {
        $v = Validator::validate($r->body, [
            'first_name' => 'sometimes|string|max:80',
            'last_name' => 'sometimes|string|max:80',
            'phone' => 'sometimes|nullable|string|max:40',
            'address' => 'sometimes|nullable|string|max:300',
            'dob' => 'sometimes|nullable|date',
        ]);
        $uid = (int) $r->user['id'];
        $member = Db::one('SELECT * FROM members WHERE user_id = ?', [$uid]);
        Db::tx(function () use ($v, $uid, $member, $r) {
            if ($member) {
                $mUp = array_intersect_key($v, array_flip(['first_name', 'last_name', 'phone', 'address', 'dob']));
                Db::update('members', (int) $member['id'], $mUp);
                $first = $v['first_name'] ?? $member['first_name'];
                $last = $v['last_name'] ?? $member['last_name'];
                Db::update('users', $uid, ['full_name' => "$first $last", 'phone' => $v['phone'] ?? $member['phone']]);
                Members::audit($r->user, 'member.profile_updated', (int) $member['id'], null, $mUp);
            }
        });
        return $this->ok(Auth::profile($uid));
    }

    public function changePassword(Request $r): Response
    {
        Auth::changePassword($r->user, $r->body);
        return $this->ok(['message' => 'Password changed. Other devices have been signed out.']);
    }

    public function sessions(Request $r): Response
    {
        $rows = Db::all(
            'SELECT id, client, device_name, ip, created_at, last_used_at, expires_at FROM api_tokens
              WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY id DESC',
            [$r->user['id'], Db::now()]
        );
        foreach ($rows as &$row) {
            $row['current'] = (int) $row['id'] === (int) $r->user['token_id'];
        }
        return $this->ok($rows);
    }

    public function revokeSession(Request $r): Response
    {
        $n = Db::exec('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [Db::now(), $this->id($r), $r->user['id']]);
        if (!$n) {
            throw new ApiException(404, 'Session not found.');
        }
        return $this->ok(['message' => 'Session ended.']);
    }

    public function deviceToken(Request $r): Response
    {
        $v = Validator::validate($r->body, ['token' => 'required|string|max:500', 'platform' => 'sometimes|in:web,android,ios']);
        Db::exec(
            'INSERT INTO device_tokens(user_id, token, platform, created_at, updated_at) VALUES (?,?,?,?,?)
             ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at',
            [$r->user['id'], $v['token'], $v['platform'] ?? 'web', Db::now(), Db::now()]
        );
        return $this->ok(['message' => 'Device registered.'], 201);
    }

    public function myPhoto(Request $r): Response
    {
        $m = Db::one('SELECT id FROM members WHERE user_id = ?', [$r->user['id']]);
        if (!$m) {
            throw new ApiException(404, 'No member profile.');
        }
        $aid = Files::storePhoto(Files::pick($r->files, 'photo'), 'member_photo', (int) $m['id'], (int) $r->user['id']);
        Db::update('members', (int) $m['id'], ['photo_attachment_id' => $aid]);
        Audit::log($r->user, 'member.photo_changed', 'member', (int) $m['id']);
        return $this->ok(Auth::profile((int) $r->user['id']));
    }

    public function publicUnits(Request $r): Response
    {
        return $this->ok(Db::all(
            "SELECT o.id, o.name, o.code, t.name AS type_name, p.name AS parent_name
               FROM org_units o JOIN org_unit_types t ON t.id = o.type_id LEFT JOIN org_units p ON p.id = o.parent_id
              WHERE o.status = 'active' AND o.parent_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM org_units c WHERE c.parent_id = o.id AND c.status = 'active')
              ORDER BY p.name, o.name"
        ));
    }
}
