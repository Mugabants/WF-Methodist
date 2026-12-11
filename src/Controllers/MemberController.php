<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Request, Response, Validator};
use App\Services\{Files, Members};

final class MemberController extends BaseController
{
    private function scoped(Request $r, string $perm, int $id): array
    {
        $m = Members::find($id);
        if (!Policy::canInPath($r->user, $perm, $m['unit_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $m;
    }

    private function listQuery(Request $r, string $perm, array &$params): string
    {
        [$scope, $params] = Policy::scopeWhere($r->user, $perm, 'o.path');
        $sql = "SELECT m.id, m.membership_number, m.first_name, m.last_name, m.email, m.phone, m.status, m.joined_on, m.org_unit_id,
                       o.name AS unit_name, o.code AS unit_code, m.photo_attachment_id, (m.user_id IS NOT NULL) AS has_login
                  FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $scope AND m.deleted_at IS NULL";
        if ($q = $r->q('q')) {
            $like = '%' . Db::likeEscape((string) $q) . '%';
            $sql .= " AND (m.first_name LIKE ? ESCAPE '\\' OR m.last_name LIKE ? ESCAPE '\\' OR m.membership_number LIKE ? ESCAPE '\\' OR m.email LIKE ? ESCAPE '\\' OR m.phone LIKE ? ESCAPE '\\')";
            array_push($params, $like, $like, $like, $like, $like);
        }
        if (($s = $r->q('status')) && in_array($s, Members::STATUSES, true)) {
            $sql .= ' AND m.status = ?';
            $params[] = $s;
        }
        if ($u = $r->q('unit_id')) {
            $unit = Db::val('SELECT path FROM org_units WHERE id = ?', [(int) $u]);
            if ($unit) {
                $sql .= ' AND o.path LIKE ?';
                $params[] = $unit . '%';
            }
        }
        return $sql . ' ORDER BY m.last_name, m.first_name, m.id';
    }

    public function index(Request $r): Response
    {
        $params = [];
        $sql = $this->listQuery($r, 'members.view', $params);
        return $this->paged(Db::paginate($sql, $params, ...$r->page()));
    }

    public function show(Request $r): Response
    {
        $m = $this->scoped($r, 'members.view', $this->id($r));
        return $this->ok(Members::present($m));
    }

    public function create(Request $r): Response
    {
        $v = Validator::validate($r->body, [
            'first_name' => 'required|string|max:80', 'last_name' => 'required|string|max:80', 'org_unit_id' => 'required|int',
            'email' => 'sometimes|nullable|email', 'phone' => 'sometimes|nullable|string|max:40', 'address' => 'sometimes|nullable|string|max:300',
            'dob' => 'sometimes|nullable|date', 'status' => 'sometimes|in:pending,active,inactive,suspended,deceased', 'joined_on' => 'sometimes|nullable|date',
        ]);
        $this->requireUnitIn($r->user, 'members.manage', $v['org_unit_id']);
        $id = Members::createRecord($v);
        Members::audit($r->user, 'member.created', $id, null, $v);
        return $this->ok(Members::present(Members::find($id)), 201);
    }

    public function update(Request $r): Response
    {
        $id = $this->id($r);
        $m = $this->scoped($r, 'members.manage', $id);
        $v = Validator::validate($r->body, [
            'first_name' => 'sometimes|string|max:80', 'last_name' => 'sometimes|string|max:80', 'org_unit_id' => 'sometimes|int',
            'email' => 'sometimes|nullable|email', 'phone' => 'sometimes|nullable|string|max:40', 'address' => 'sometimes|nullable|string|max:300',
            'dob' => 'sometimes|nullable|date', 'status' => 'sometimes|in:pending,active,inactive,suspended,deceased',
        ]);
        if (isset($v['org_unit_id']) && $v['org_unit_id'] !== (int) $m['org_unit_id']) {
            $this->requireUnitIn($r->user, 'members.manage', $v['org_unit_id']);
        }
        Db::update('members', $id, $v);
        if ($m['user_id'] && isset($v['org_unit_id']) && $v['org_unit_id'] !== (int) $m['org_unit_id']) {
            // Keep the member role at the member's own section, so their news, events and directory follow the move.
            Db::exec("UPDATE role_assignments SET org_unit_id = ? WHERE user_id = ? AND org_unit_id = ? AND role_id = (SELECT id FROM roles WHERE slug = 'member')",
                [$v['org_unit_id'], (int) $m['user_id'], (int) $m['org_unit_id']]);
        }
        if ($m['user_id'] && (isset($v['first_name']) || isset($v['last_name']))) {
            Db::update('users', (int) $m['user_id'], ['full_name' => ($v['first_name'] ?? $m['first_name']) . ' ' . ($v['last_name'] ?? $m['last_name'])]);
        }
        Members::audit($r->user, 'member.updated', $id, array_intersect_key($m, $v), $v);
        return $this->ok(Members::present(Members::find($id)));
    }

    public function photo(Request $r): Response
    {
        $id = $this->id($r);
        $this->scoped($r, 'members.manage', $id);
        $aid = Files::storePhoto(Files::pick($r->files, 'photo'), 'member_photo', $id, (int) $r->user['id']);
        Db::update('members', $id, ['photo_attachment_id' => $aid]);
        Members::audit($r->user, 'member.photo_changed', $id, null, ['attachment_id' => $aid]);
        return $this->ok(Members::present(Members::find($id)));
    }

    public function export(Request $r): Response
    {
        $params = [];
        $rows = Db::all($this->listQuery($r, 'members.export', $params), $params);
        $out = fopen('php://temp', 'w+');
        fputcsv($out, ['Membership number', 'First name', 'Last name', 'Email', 'Phone', 'Status', 'Section', 'Joined'], escape: "");
        foreach ($rows as $row) {
            fputcsv($out, array_map([Members::class, 'csvSafe'], [$row['membership_number'], $row['first_name'], $row['last_name'], $row['email'], $row['phone'], $row['status'], $row['unit_name'], $row['joined_on']]), escape: "");
        }
        rewind($out);
        Audit::log($r->user, 'member.exported', 'member', null, null, ['rows' => count($rows)]);
        return Response::raw((string) stream_get_contents($out), 'text/csv; charset=utf-8', 'members-' . date('Ymd') . '.csv');
    }

    /** CSV columns: first_name,last_name,email,phone,unit_code[,status]. All-or-nothing per file after validation. */
    public function import(Request $r): Response
    {
        $f = Files::pick($r->files, 'file');
        if (($f['error'] ?? 1) !== UPLOAD_ERR_OK || ($f['size'] ?? 0) > 2 * 1048576) {
            throw new ApiException(422, 'Upload a CSV file smaller than 2 MB.');
        }
        $h = fopen($f['tmp_name'], 'r');
        $head = array_map(fn($c) => strtolower(trim((string) $c, " \t\n\r\0\x0B\xEF\xBB\xBF")), (array) fgetcsv($h, escape: ""));
        foreach (['first_name', 'last_name', 'unit_code'] as $req) {
            if (!in_array($req, $head, true)) {
                throw new ApiException(422, "The CSV must have a '$req' column.");
            }
        }
        $errors = [];
        $valid = [];
        $line = 1;
        while (($cols = fgetcsv($h, escape: "")) !== false && $line < 2001) {
            $line++;
            if (count($cols) === 1 && trim((string) $cols[0]) === '') {
                continue;
            }
            $row = array_combine($head, array_pad(array_slice($cols, 0, count($head)), count($head), ''));
            try {
                $v = Validator::validate($row, [
                    'first_name' => 'required|string|max:80', 'last_name' => 'required|string|max:80',
                    'email' => 'sometimes|nullable|email', 'phone' => 'sometimes|nullable|string|max:40',
                    'unit_code' => 'required|string|max:12', 'status' => 'sometimes|nullable|in:pending,active,inactive,suspended',
                ]);
                $unit = Db::one('SELECT id, path FROM org_units WHERE code = ?', [strtoupper($v['unit_code'])]);
                if (!$unit || !Policy::canInPath($r->user, 'members.import', $unit['path'])) {
                    throw new ApiException(422, 'x', ['unit_code' => ['Unknown unit or outside your scope.']]);
                }
                $valid[] = ['first_name' => $v['first_name'], 'last_name' => $v['last_name'], 'email' => $v['email'] ?? null, 'phone' => $v['phone'] ?? null,
                    'org_unit_id' => (int) $unit['id'], 'status' => $v['status'] ?? 'active'];
            } catch (ApiException $e) {
                $errors[] = ['line' => $line, 'errors' => $e->errors];
            }
        }
        fclose($h);
        if ($errors) {
            throw new ApiException(422, 'The file has errors; nothing was imported.', ['rows' => array_slice($errors, 0, 50)]);
        }
        Db::tx(function () use ($valid) {
            foreach ($valid as $d) {
                Members::createRecord($d);
            }
        });
        Audit::log($r->user, 'member.imported', 'member', null, null, ['rows' => count($valid)]);
        return $this->ok(['imported' => count($valid)], 201);
    }

    public function stats(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'members.view', 'o.path');
        $by = Db::all("SELECT m.status, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $scope AND m.deleted_at IS NULL GROUP BY m.status", $p);
        $byUnit = Db::all("SELECT o.id, o.name, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $scope AND m.deleted_at IS NULL AND m.status = 'active' GROUP BY o.id ORDER BY n DESC LIMIT 20", $p);
        $total = array_sum(array_column($by, 'n'));
        return $this->ok(['total' => $total, 'by_status' => $by, 'by_unit' => $byUnit]);
    }

    public function destroy(Request $r): Response
    {
        $id = $this->id($r);
        $this->scoped($r, 'members.manage', $id);
        return $this->ok(['id' => $id, 'result' => Members::erase($r->user, $id)]);
    }

    public function reissueCard(Request $r): Response
    {
        $id = $this->id($r);
        $this->scoped($r, 'members.manage', $id);
        Members::issueCard($id);
        Members::audit($r->user, 'member.card_reissued', $id, null, null);
        return $this->ok(['message' => 'A new card was issued. The previous QR code no longer verifies.']);
    }

    /** Own digital card. */
    public function myCard(Request $r): Response
    {
        $m = Db::one(
            "SELECT m.id, m.first_name, m.last_name, m.membership_number, m.status, m.photo_attachment_id, o.name AS unit_name, c.verify_token
               FROM members m JOIN org_units o ON o.id = m.org_unit_id
               JOIN membership_cards c ON c.member_id = m.id AND c.revoked_at IS NULL WHERE m.user_id = ?",
            [$r->user['id']]
        );
        if (!$m) {
            throw new ApiException(404, 'No membership card found.');
        }
        $m['verify_url'] = rtrim((string) \App\Core\Config::get('APP_URL', ''), '/') . '/app/#/verify/' . $m['verify_token'];
        return $this->ok($m);
    }

    /** Public verification: reveals only first name, initial, status and branch. */
    public function verify(Request $r): Response
    {
        $t = (string) ($r->params['token'] ?? '');
        $row = preg_match('/^[a-f0-9]{32}$/', $t) ? Db::one(
            'SELECT m.first_name, m.last_name, m.status, m.membership_number, o.name AS unit_name
               FROM membership_cards c JOIN members m ON m.id = c.member_id JOIN org_units o ON o.id = m.org_unit_id
              WHERE c.verify_token = ? AND c.revoked_at IS NULL',
            [$t]
        ) : null;
        if (!$row) {
            return $this->ok(['valid' => false]);
        }
        return $this->ok(['valid' => $row['status'] === 'active', 'status' => $row['status'], 'name' => $row['first_name'] . ' ' . mb_substr($row['last_name'], 0, 1) . '.', 'unit' => $row['unit_name'], 'membership_number' => $row['membership_number']]);
    }
}
