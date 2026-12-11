<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Request, Response, Validator};
use App\Services\{Auth, Members};

final class UserController extends BaseController
{
    private function targetUser(Request $r, int $uid, string $perm = 'users.manage'): array
    {
        $u = Db::one('SELECT u.id, u.email, u.full_name, u.is_active, m.org_unit_id, o.path FROM users u JOIN members m ON m.user_id = u.id JOIN org_units o ON o.id = m.org_unit_id WHERE u.id = ?', [$uid]);
        if (!$u) {
            throw new ApiException(404, 'User not found.');
        }
        if (!Policy::canInPath($r->user, $perm, $u['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $u;
    }

    public function index(Request $r): Response
    {
        [$scope, $sp] = Policy::scopeWhere($r->user, 'users.manage', 'o.path');
        $sql = "SELECT u.id, u.email, u.full_name, u.is_active, u.last_login_at, o.name AS unit_name, o.id AS unit_id,
                       (SELECT " . Db::concatAgg('ro.name') . " FROM role_assignments ra JOIN roles ro ON ro.id = ra.role_id WHERE ra.user_id = u.id AND ro.slug <> 'member') AS roles
                  FROM users u JOIN members m ON m.user_id = u.id JOIN org_units o ON o.id = m.org_unit_id WHERE $scope";
        $params = $sp;
        if ($q = $r->q('q')) {
            $sql .= " AND (u.full_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')";
            $like = '%' . Db::likeEscape((string) $q) . '%';
            array_push($params, $like, $like);
        }
        $sql .= ' ORDER BY u.full_name';
        return $this->paged(Db::paginate($sql, $params, ...$r->page()));
    }

    public function create(Request $r): Response
    {
        $v = Validator::validate($r->body, [
            'first_name' => 'required|string|max:80', 'last_name' => 'required|string|max:80', 'email' => 'required|email',
            'phone' => 'sometimes|nullable|string|max:40', 'org_unit_id' => 'required|int', 'role' => 'sometimes|nullable|string|max:40',
        ]);
        $unit = $this->requireUnitIn($r->user, 'users.manage', $v['org_unit_id']);
        if (Db::one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [$v['email']])) {
            throw new ApiException(422, 'Validation failed', ['email' => ['An account with this email already exists.']]);
        }
        $temp = substr(bin2hex(random_bytes(6)), 0, 10) . 'A7';
        $uid = Db::tx(function () use ($v, $unit, $temp, $r) {
            $uid = Db::insert('users', [
                'email' => $v['email'], 'phone' => $v['phone'] ?? null, 'full_name' => $v['first_name'] . ' ' . $v['last_name'],
                'password_hash' => Auth::hash($temp), 'must_change_password' => 1,
            ]);
            Members::createRecord(['first_name' => $v['first_name'], 'last_name' => $v['last_name'], 'email' => $v['email'],
                'phone' => $v['phone'] ?? null, 'org_unit_id' => (int) $unit['id'], 'status' => 'active'], $uid);
            Db::insert('role_assignments', ['user_id' => $uid, 'role_id' => Db::val("SELECT id FROM roles WHERE slug = 'member'"), 'org_unit_id' => $unit['id']]);
            Audit::log($r->user, 'user.created', 'user', $uid, null, ['email' => $v['email']]);
            return $uid;
        });
        if (!empty($v['role']) && $v['role'] !== 'member') {
            $role = Db::one('SELECT id FROM roles WHERE slug = ?', [$v['role']]);
            if (!$role) {
                throw new ApiException(422, 'Validation failed', ['role' => ['Unknown role.']]);
            }
            $this->grant($r->user, $uid, (int) $role['id'], (int) $unit['id']);
        }
        // The new user chooses her own password from an emailed link. Only if the email cannot be sent does the
        // administrator get the temporary password to pass on instead.
        if (Auth::sendWelcome($uid)) {
            return $this->ok(['id' => $uid, 'email_sent' => true], 201);
        }
        return $this->ok(['id' => $uid, 'email_sent' => false, 'temporary_password' => $temp, 'note' => 'Shown once. The user must change it at first sign-in.'], 201);
    }

    public function update(Request $r): Response
    {
        $uid = $this->id($r);
        $t = $this->targetUser($r, $uid);
        $v = Validator::validate($r->body, ['is_active' => 'required|bool']);
        if (!$v['is_active'] && $uid === (int) $r->user['id']) {
            throw new ApiException(422, 'You cannot deactivate your own account.');
        }
        Db::tx(function () use ($uid, $v, $r, $t) {
            Db::update('users', $uid, ['is_active' => (int) $v['is_active']]);
            if (!$v['is_active']) {
                Auth::revokeAll($uid);
            }
            Audit::log($r->user, $v['is_active'] ? 'user.activated' : 'user.deactivated', 'user', $uid, ['is_active' => (int) $t['is_active']], ['is_active' => (int) $v['is_active']]);
        });
        return $this->ok(['id' => $uid, 'is_active' => (bool) $v['is_active']]);
    }

    public function roles(Request $r): Response
    {
        $roles = Db::all('SELECT id, slug, name, description FROM roles ORDER BY id');
        foreach ($roles as &$ro) {
            $ro['permissions'] = array_column(Db::all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ? ORDER BY p.name', [$ro['id']]), 'name');
        }
        return $this->ok($roles);
    }

    public function permissions(Request $r): Response
    {
        return $this->ok(Db::all('SELECT name, description FROM permissions ORDER BY name'));
    }

    public function setRolePermissions(Request $r): Response
    {
        Policy::require($r->user, 'roles.manage');
        $rid = $this->id($r);
        $role = Db::one('SELECT * FROM roles WHERE id = ?', [$rid]);
        if (!$role) {
            throw new ApiException(404, 'Role not found.');
        }
        if ($role['slug'] === 'super_admin') {
            throw new ApiException(422, 'The Super Administrator role always holds every permission.');
        }
        $v = Validator::validate($r->body, ['permissions' => 'required|array']);
        $known = array_column(Db::all('SELECT name FROM permissions'), 'name');
        $new = array_values(array_unique(array_map('strval', $v['permissions'])));
        foreach ($new as $p) {
            if (!in_array($p, $known, true)) {
                throw new ApiException(422, 'Validation failed', ['permissions' => ["Unknown permission: $p"]]);
            }
        }
        $before = array_column(Db::all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [$rid]), 'name');
        Db::tx(function () use ($rid, $new) {
            Db::exec('DELETE FROM permission_role WHERE role_id = ?', [$rid]);
            foreach ($new as $p) {
                Db::exec('INSERT INTO permission_role(role_id, permission_id) SELECT ?, id FROM permissions WHERE name = ?', [$rid, $p]);
            }
        });
        Policy::flush();
        Audit::log($r->user, 'role.permissions_changed', 'role', $rid, $before, $new);
        return $this->roles($r);
    }

    /** Grant a role; the assigner may only hand out permissions they themselves hold at that unit. */
    private function grant(array $actor, int $uid, int $roleId, int $unitId): void
    {
        $role = Db::one('SELECT * FROM roles WHERE id = ?', [$roleId]);
        if (!$role) {
            throw new ApiException(422, 'Validation failed', ['role_id' => ['Unknown role.']]);
        }
        $perms = array_column(Db::all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [$roleId]), 'name');
        foreach ($perms as $p) {
            // Whoever approves money may appoint the people who record it (the Treasurer). The maker-checker
            // rule still stops anyone approving an entry they recorded themselves.
            $held = Policy::canIn($actor, $p, $unitId)
                || (in_array($p, ['finance.record', 'finance.correct'], true) && Policy::canIn($actor, 'finance.approve', $unitId));
            if (!$held) {
                throw new ApiException(403, 'You cannot assign a role that carries permissions you do not hold.');
            }
        }
        Db::exec('INSERT INTO role_assignments(user_id, role_id, org_unit_id, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [$uid, $roleId, $unitId, Db::now()]);
        Policy::flush();
        Audit::log($actor, 'role.assigned', 'user', $uid, null, ['role' => $role['slug'], 'unit_id' => $unitId]);
    }

    public function assign(Request $r): Response
    {
        $uid = $this->id($r);
        $this->targetUser($r, $uid);
        $v = Validator::validate($r->body, ['role_id' => 'required|int', 'org_unit_id' => 'required|int']);
        $this->requireUnitIn($r->user, 'users.manage', $v['org_unit_id']);
        $this->grant($r->user, $uid, $v['role_id'], $v['org_unit_id']);
        return $this->ok(Auth::profile($uid), 201);
    }

    /** Delete a login account and the member record that goes with it. */
    public function destroy(Request $r): Response
    {
        $uid = $this->id($r);
        $this->targetUser($r, $uid);
        $mid = (int) Db::val('SELECT id FROM members WHERE user_id = ?', [$uid]);
        return $this->ok(['id' => $uid, 'result' => Members::erase($r->user, $mid)]);
    }

    public function unassign(Request $r): Response
    {
        $a = Db::one('SELECT ra.*, ro.slug, o.path FROM role_assignments ra JOIN roles ro ON ro.id = ra.role_id JOIN org_units o ON o.id = ra.org_unit_id WHERE ra.id = ?', [$this->id($r)]);
        if (!$a) {
            throw new ApiException(404, 'Assignment not found.');
        }
        if (!Policy::canInPath($r->user, 'users.manage', $a['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        if ($a['slug'] === 'member') {
            throw new ApiException(422, 'The base member role cannot be removed.');
        }
        if ($a['slug'] === 'super_admin' && Db::val("SELECT COUNT(*) FROM role_assignments ra JOIN users u ON u.id = ra.user_id AND u.is_active = 1 WHERE ra.role_id = ?", [$a['role_id']]) < 2) {
            throw new ApiException(422, 'At least one active Super Administrator must remain.');
        }
        Db::exec('DELETE FROM role_assignments WHERE id = ?', [$a['id']]);
        Policy::flush();
        Audit::log($r->user, 'role.unassigned', 'user', (int) $a['user_id'], ['role' => $a['slug'], 'unit_id' => $a['org_unit_id']], null);
        return $this->ok(['message' => 'Role removed.']);
    }
}
