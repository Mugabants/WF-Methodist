<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{Db, Request, Response, Validator};
use App\Services\{Community, Members};

/** Opt-in member directory. Only active members who chose to be listed appear, with only the details they chose to share. */
final class DirectoryController extends BaseController
{
    public function index(Request $r): Response
    {
        $me = Community::member((int) $r->user['id']);
        $scope = $r->q('scope') === 'district' ? 'district' : 'branch';
        $base = Community::directoryBase($me, $scope);
        $sql = "SELECT m.id, m.first_name, m.last_name, o.name AS unit_name,
                       CASE WHEN m.directory_show_phone = 1 THEN m.phone END AS phone,
                       CASE WHEN m.directory_show_email = 1 THEN m.email END AS email,
                       m.photo_attachment_id, (m.user_id = ?) AS is_me
                  FROM members m JOIN org_units o ON o.id = m.org_unit_id
                 WHERE m.directory_opt_in = 1 AND m.status = 'active' AND o.path LIKE ? ESCAPE '\\'";
        $p = [$r->user['id'], Db::likeEscape($base) . '%'];
        if ($q = $r->q('q')) {
            $sql .= " AND (m.first_name || ' ' || m.last_name) LIKE ? ESCAPE '\\'";
            $p[] = '%' . Db::likeEscape((string) $q) . '%';
        }
        $res = Db::paginate($sql . ' ORDER BY m.last_name, m.first_name', $p, ...$r->page());
        $res['data'] = array_map(fn($row) => ['is_me' => (bool) $row['is_me']] + $row, $res['data']);
        $res['meta']['scope'] = $scope;
        $res['meta']['listed'] = (bool) $me['directory_opt_in'];
        return $this->paged($res);
    }

    public function settings(Request $r): Response
    {
        $me = Community::member((int) $r->user['id'], false);
        return $this->ok(self::prefs($me));
    }

    public function updateSettings(Request $r): Response
    {
        $me = Community::member((int) $r->user['id'], false);
        $v = Validator::validate($r->body, ['opt_in' => 'required|bool', 'show_phone' => 'sometimes|bool', 'show_email' => 'sometimes|bool']);
        $up = [
            'directory_opt_in' => (int) $v['opt_in'],
            'directory_show_phone' => (int) ($v['opt_in'] && ($v['show_phone'] ?? false)),
            'directory_show_email' => (int) ($v['opt_in'] && ($v['show_email'] ?? false)),
        ];
        Db::update('members', (int) $me['id'], $up);
        Members::audit($r->user, 'member.directory_settings', (int) $me['id'], self::prefs($me), self::prefs($up));
        return $this->ok(self::prefs($up));
    }

    private static function prefs(array $m): array
    {
        return [
            'opt_in' => (bool) $m['directory_opt_in'],
            'show_phone' => (bool) $m['directory_show_phone'],
            'show_email' => (bool) $m['directory_show_email'],
        ];
    }
}
