<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Request, Response, Validator};
use App\Services\Setup;

final class OrgController extends BaseController
{
    public function units(Request $r): Response
    {
        $paths = $this->anyPaths($r->user);
        if (!$paths) {
            return $this->ok([]);
        }
        $parts = implode(' OR ', array_fill(0, count($paths), 'o.path LIKE ?'));
        $rows = Db::all(
            "SELECT o.id, o.name, o.code, o.path, o.parent_id, o.status, o.email, o.phone, o.address, t.id AS type_id, t.name AS type_name, t.level_rank,
                    (SELECT COUNT(*) FROM members m WHERE m.org_unit_id = o.id AND m.deleted_at IS NULL) AS direct_members
               FROM org_units o JOIN org_unit_types t ON t.id = o.type_id WHERE $parts ORDER BY o.path",
            array_map(fn($p) => $p . '%', $paths)
        );
        foreach ($rows as &$row) {
            $row['depth'] = substr_count($row['path'], '/') - 2;
        }
        return $this->ok($rows);
    }

    public function types(Request $r): Response
    {
        return $this->ok(Db::all('SELECT id, name, level_rank, is_active FROM org_unit_types ORDER BY level_rank'));
    }

    public function createType(Request $r): Response
    {
        $root = Setup::rootUnitId();
        Policy::require($r->user, 'org.manage', $root);
        $v = Validator::validate($r->body, ['name' => 'required|string|max:60', 'level_rank' => 'required|int|min:1|max:50']);
        if (Db::one('SELECT 1 FROM org_unit_types WHERE name = ? OR level_rank = ?', [$v['name'], $v['level_rank']])) {
            throw new ApiException(422, 'Validation failed', ['name' => ['A level with that name or rank already exists.']]);
        }
        $id = Db::insert('org_unit_types', ['name' => $v['name'], 'level_rank' => $v['level_rank']]);
        Audit::log($r->user, 'org.type_created', 'org_unit_type', $id, null, $v);
        return $this->ok(Db::one('SELECT * FROM org_unit_types WHERE id = ?', [$id]), 201);
    }

    public function createUnit(Request $r): Response
    {
        $v = Validator::validate($r->body, [
            'name' => 'required|string|max:120',
            'code' => 'required|regex:/^[A-Za-z0-9]{2,12}$/',
            'type_id' => 'required|int',
            'parent_id' => 'required|int',
            'email' => 'sometimes|nullable|email',
            'phone' => 'sometimes|nullable|string|max:40',
            'address' => 'sometimes|nullable|string|max:300',
        ]);
        $parent = $this->requireUnitIn($r->user, 'org.manage', $v['parent_id']);
        $type = Db::one('SELECT * FROM org_unit_types WHERE id = ? AND is_active = 1', [$v['type_id']]);
        if (!$type || $type['level_rank'] <= $parent['level_rank']) {
            throw new ApiException(422, 'Validation failed', ['type_id' => ['The level must be below the parent unit\'s level.']]);
        }
        if (Db::one('SELECT 1 FROM org_units WHERE code = ?', [strtoupper($v['code'])])) {
            throw new ApiException(422, 'Validation failed', ['code' => ['That code is already in use.']]);
        }
        $id = Db::tx(fn() => Setup::createUnit((int) $v['type_id'], (int) $v['parent_id'], $v['name'], $v['code'],
            array_intersect_key($v, array_flip(['email', 'phone', 'address']))));
        Policy::flush();
        Audit::log($r->user, 'org.unit_created', 'org_unit', $id, null, $v);
        return $this->ok($this->unit($id), 201);
    }

    public function updateUnit(Request $r): Response
    {
        $id = $this->id($r);
        $unit = $this->requireUnitIn($r->user, 'org.manage', $id);
        $v = Validator::validate($r->body, [
            'name' => 'sometimes|string|max:120', 'status' => 'sometimes|in:active,inactive',
            'email' => 'sometimes|nullable|email', 'phone' => 'sometimes|nullable|string|max:40', 'address' => 'sometimes|nullable|string|max:300',
        ]);
        Db::update('org_units', $id, $v);
        Audit::log($r->user, 'org.unit_updated', 'org_unit', $id, array_intersect_key($unit, $v), $v);
        return $this->ok($this->unit($id));
    }

    public function moveUnit(Request $r): Response
    {
        $id = $this->id($r);
        $v = Validator::validate($r->body, ['parent_id' => 'required|int']);
        $unit = $this->requireUnitIn($r->user, 'org.manage', $id);
        $newParent = $this->requireUnitIn($r->user, 'org.manage', $v['parent_id']);
        if ($unit['parent_id'] === null) {
            throw new ApiException(422, 'The top-level unit cannot be moved.');
        }
        if (str_starts_with($newParent['path'], $unit['path'])) {
            throw new ApiException(422, 'A unit cannot be moved beneath itself.');
        }
        if ($unit['level_rank'] <= $newParent['level_rank']) {
            throw new ApiException(422, 'The new parent must be at a higher level.');
        }
        $old = $unit['path'];
        $new = $newParent['path'] . $id . '/';
        Db::tx(function () use ($id, $old, $new, $v) {
            Db::exec('UPDATE org_units SET parent_id = ?, updated_at = ? WHERE id = ?', [$v['parent_id'], Db::now(), $id]);
            Db::exec("UPDATE org_units SET path = ? || substr(path, ?) WHERE path LIKE ?", [$new, strlen($old) + 1, $old . '%']);
        });
        Policy::flush();
        Audit::log($r->user, 'org.unit_moved', 'org_unit', $id, ['path' => $old], ['path' => $new]);
        return $this->ok($this->unit($id));
    }

    /** Everything that can point at a unit. A unit is only removed when none of these do. */
    private const UNIT_REFS = [
        ['org_units', 'parent_id', 'sections or districts beneath it'],
        ['members', 'org_unit_id', 'members'],
        ['role_assignments', 'org_unit_id', 'role assignments'],
        ['announcements', 'owner_unit_id', 'announcements'],
        ['announcement_targets', 'org_unit_id', 'announcements'],
        ['events', 'owner_unit_id', 'events'],
        ['event_targets', 'org_unit_id', 'events'],
        ['contribution_obligations', 'org_unit_id', 'contribution records'],
        ['financial_transactions', 'org_unit_id', 'financial transactions'],
        ['financial_summaries', 'org_unit_id', 'financial summaries'],
        ['documents', 'org_unit_id', 'documents'],
        ['prayer_requests', 'org_unit_id', 'prayer requests'],
        ['content_submissions', 'org_unit_id', 'member submissions'],
    ];

    public function deleteUnit(Request $r): Response
    {
        $id = $this->id($r);
        $unit = $this->requireUnitIn($r->user, 'org.manage', $id);
        if ($unit['parent_id'] === null) {
            throw new ApiException(422, 'The top-level unit cannot be removed.');
        }
        $inUse = [];
        foreach (self::UNIT_REFS as [$table, $col, $label]) {
            if (Db::one("SELECT 1 FROM $table WHERE $col = ? LIMIT 1", [$id])) {
                $inUse[$label] = true;
            }
        }
        if ($inUse) {
            throw new ApiException(409, $unit['name'] . ' still has ' . implode(', ', array_keys($inUse)) . '. Move or remove those first, or set its status to Inactive instead.');
        }
        Db::tx(function () use ($id, $unit, $r) {
            Db::exec('DELETE FROM org_units WHERE id = ?', [$id]);
            Audit::log($r->user, 'org.unit_deleted', 'org_unit', $id, ['name' => $unit['name'], 'code' => $unit['code'], 'path' => $unit['path']], null);
        });
        Policy::flush();
        return $this->ok(['deleted' => true]);
    }

    public function info(Request $r): Response
    {
        return $this->ok(Db::all('SELECT page_key, title, body, updated_at FROM org_info ORDER BY rowid'));
    }

    public function updateInfo(Request $r): Response
    {
        $key = (string) ($r->params['key'] ?? '');
        $page = Db::one('SELECT * FROM org_info WHERE page_key = ?', [$key]);
        if (!$page) {
            throw new ApiException(404, 'Page not found.');
        }
        $v = Validator::validate($r->body, ['title' => 'sometimes|string|max:120', 'body' => 'sometimes|string|max:20000']);
        Db::exec('UPDATE org_info SET title = COALESCE(?, title), body = COALESCE(?, body), updated_by = ?, updated_at = ? WHERE page_key = ?',
            [$v['title'] ?? null, $v['body'] ?? null, $r->user['id'], Db::now(), $key]);
        Audit::log($r->user, 'info.updated', 'org_info', null, ['page' => $key], ['page' => $key]);
        return $this->ok(Db::one('SELECT page_key, title, body, updated_at FROM org_info WHERE page_key = ?', [$key]));
    }

    /** Leadership structure derived from role assignments: names, roles and units only. */
    public function leadership(Request $r): Response
    {
        return $this->ok(Db::all(
            "SELECT u.full_name AS name, ro.name AS role, o.name AS unit, t.level_rank
               FROM role_assignments ra JOIN users u ON u.id = ra.user_id AND u.is_active = 1
               JOIN roles ro ON ro.id = ra.role_id AND ro.slug NOT IN ('member', 'super_admin')
               JOIN org_units o ON o.id = ra.org_unit_id JOIN org_unit_types t ON t.id = o.type_id
              ORDER BY t.level_rank, o.name, ro.id"
        ));
    }
}
