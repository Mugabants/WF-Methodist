<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Request, Response, Validator};
use App\Services\{Announcements, Files};

final class CommsController extends BaseController
{
    private function ann(Request $r, int $id): array
    {
        $a = Db::one('SELECT a.*, o.path AS owner_path FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id WHERE a.id = ?', [$id]);
        if (!$a) {
            throw new ApiException(404, 'Announcement not found.');
        }
        return $a;
    }

    private function annAdmin(Request $r, int $id): array
    {
        $a = $this->ann($r, $id);
        if (!Policy::canInPath($r->user, 'announcements.manage', $a['owner_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $a;
    }

    /* ---------- admin ---------- */
    public function adminList(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'announcements.manage', 'o.path');
        $sql = "SELECT a.id, a.title, a.category, a.priority, a.status, a.is_public, a.publish_at, a.published_at, a.created_at, u.full_name AS author,
                       (SELECT COUNT(*) FROM announcement_recipients x WHERE x.announcement_id = a.id) AS delivered,
                       (SELECT COUNT(*) FROM announcement_recipients x WHERE x.announcement_id = a.id AND x.read_at IS NOT NULL) AS read_count
                  FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id JOIN users u ON u.id = a.author_id WHERE $scope";
        if (($s = $r->q('status')) && in_array($s, ['draft', 'scheduled', 'published', 'archived'], true)) {
            $sql .= ' AND a.status = ?';
            $p[] = $s;
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY a.id DESC', $p, ...$r->page()));
    }

    public function adminShow(Request $r): Response
    {
        $a = $this->annAdmin($r, $this->id($r));
        unset($a['owner_path']);
        $a['targets'] = Announcements::targets((int) $a['id']);
        $a['attachments'] = Db::all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [$a['id']]);
        $a['delivered'] = (int) Db::val('SELECT COUNT(*) FROM announcement_recipients WHERE announcement_id = ?', [$a['id']]);
        $a['read_count'] = (int) Db::val('SELECT COUNT(*) FROM announcement_recipients WHERE announcement_id = ? AND read_at IS NOT NULL', [$a['id']]);
        return $this->ok($a);
    }

    private function rules(bool $create): array
    {
        $req = $create ? 'required|' : 'sometimes|';
        return [
            'title' => $req . 'string|max:160', 'body' => $req . 'string|max:10000',
            'category' => 'sometimes|in:' . implode(',', Announcements::CATEGORIES), 'priority' => 'sometimes|in:normal,urgent',
            'publish_at' => 'sometimes|nullable|datetime', 'targets' => ($create ? 'required' : 'sometimes') . '|array',
            'action' => 'sometimes|in:draft,publish,schedule', 'is_public' => 'sometimes|bool',
        ];
    }

    public function create(Request $r): Response
    {
        $v = Validator::validate($r->body, $this->rules(true));
        $targets = $this->targetUnits($r->user, 'announcements.manage', $v['targets']);
        $action = $v['action'] ?? 'draft';
        if ($action === 'schedule' && (empty($v['publish_at']) || strtotime($v['publish_at']) <= time())) {
            throw new ApiException(422, 'Validation failed', ['publish_at' => ['Choose a future date and time.']]);
        }
        $id = Db::tx(function () use ($v, $targets, $r, $action) {
            $id = Db::insert('announcements', [
                'title' => $v['title'], 'body' => $v['body'], 'category' => $v['category'] ?? 'general', 'priority' => $v['priority'] ?? 'normal', 'is_public' => (int) ($v['is_public'] ?? false),
                'status' => $action === 'schedule' ? 'scheduled' : 'draft', 'author_id' => $r->user['id'], 'owner_unit_id' => $targets[0],
                'publish_at' => $action === 'schedule' ? $v['publish_at'] : null,
            ]);
            foreach ($targets as $t) {
                Db::exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [$id, $t]);
            }
            Audit::log($r->user, 'announcement.created', 'announcement', $id, null, ['title' => $v['title']]);
            return $id;
        });
        if ($action === 'publish') {
            Announcements::publish($id, $r->user);
        }
        return $this->ok(['id' => $id], 201);
    }

    public function update(Request $r): Response
    {
        $id = $this->id($r);
        $a = $this->annAdmin($r, $id);
        $v = Validator::validate($r->body, $this->rules(false));
        $onlyVisibility = array_keys($v) === ['is_public'];
        if (($a['status'] === 'published' || $a['status'] === 'archived') && !$onlyVisibility) {
            throw new ApiException(409, 'Published announcements cannot be edited. Archive it and post a new one.');
        }
        $up = array_intersect_key($v, array_flip(['title', 'body', 'category', 'priority', 'publish_at', 'is_public']));
        if (isset($up['is_public'])) {
            $up['is_public'] = (int) $up['is_public'];
        }
        Db::tx(function () use ($id, $v, $up, $r) {
            if (isset($v['targets'])) {
                $targets = $this->targetUnits($r->user, 'announcements.manage', $v['targets']);
                Db::exec('DELETE FROM announcement_targets WHERE announcement_id = ?', [$id]);
                foreach ($targets as $t) {
                    Db::exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [$id, $t]);
                }
            }
            if (($v['action'] ?? null) === 'schedule') {
                if (empty($v['publish_at']) || strtotime($v['publish_at']) <= time()) {
                    throw new ApiException(422, 'Validation failed', ['publish_at' => ['Choose a future date and time.']]);
                }
                $up['status'] = 'scheduled';
            }
            Db::update('announcements', $id, $up);
            Audit::log($r->user, 'announcement.updated', 'announcement', $id, null, $up);
        });
        if (($v['action'] ?? null) === 'publish') {
            Announcements::publish($id, $r->user);
        }
        return $this->ok(['id' => $id]);
    }

    public function publish(Request $r): Response
    {
        $id = $this->id($r);
        $a = $this->annAdmin($r, $id);
        if ($a['status'] === 'published') {
            throw new ApiException(409, 'Already published.');
        }
        if ($a['status'] === 'archived') {
            throw new ApiException(409, 'Archived announcements cannot be published.');
        }
        return $this->ok(Announcements::publish($id, $r->user));
    }

    public function archive(Request $r): Response
    {
        $id = $this->id($r);
        $this->annAdmin($r, $id);
        Db::update('announcements', $id, ['status' => 'archived']);
        Audit::log($r->user, 'announcement.archived', 'announcement', $id);
        return $this->ok(['id' => $id]);
    }

    public function attach(Request $r): Response
    {
        $id = $this->id($r);
        $a = $this->annAdmin($r, $id);
        if ($a['status'] === 'published' || $a['status'] === 'archived') {
            throw new ApiException(409, 'Attachments cannot be added after publishing.');
        }
        $aid = Files::store(Files::pick($r->files, 'file'), Files::DOCS, 8 * 1048576, 'announcement', $id, (int) $r->user['id']);
        Audit::log($r->user, 'announcement.attachment_added', 'announcement', $id, null, ['attachment_id' => $aid]);
        return $this->ok(['id' => $aid], 201);
    }

    /* ---------- member feed ---------- */
    public function feed(Request $r): Response
    {
        $sql = "SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at, ar.read_at,
                       (SELECT COUNT(*) FROM attachments x WHERE x.owner_type = 'announcement' AND x.owner_id = a.id) AS attachment_count
                  FROM announcement_recipients ar JOIN announcements a ON a.id = ar.announcement_id
                 WHERE ar.user_id = ? AND a.status = 'published'";
        $p = [$r->user['id']];
        if (($c = $r->q('category')) && in_array($c, Announcements::CATEGORIES, true)) {
            $sql .= ' AND a.category = ?';
            $p[] = $c;
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY a.published_at DESC, a.id DESC', $p, ...$r->page()));
    }

    public function feedShow(Request $r): Response
    {
        $id = $this->id($r);
        $a = Db::one(
            "SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at, ar.read_at FROM announcement_recipients ar
               JOIN announcements a ON a.id = ar.announcement_id WHERE ar.user_id = ? AND a.id = ? AND a.status = 'published'",
            [$r->user['id'], $id]
        );
        if (!$a) {
            throw new ApiException(404, 'Announcement not found.');
        }
        if (!$a['read_at']) {
            Db::exec('UPDATE announcement_recipients SET read_at = ? WHERE announcement_id = ? AND user_id = ?', [Db::now(), $id, $r->user['id']]);
            Db::exec("UPDATE notifications SET read_at = ? WHERE user_id = ? AND type = 'announcement' AND read_at IS NULL AND data_json = ?", [Db::now(), $r->user['id'], json_encode(['announcement_id' => $id])]);
        }
        $a['attachments'] = Db::all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [$id]);
        return $this->ok($a);
    }

    /* ---------- notifications ---------- */
    public function notifications(Request $r): Response
    {
        $res = Db::paginate('SELECT id, type, title, body, data_json, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC', [$r->user['id']], ...$r->page());
        $res['meta']['unread'] = (int) Db::val('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', [$r->user['id']]);
        return $this->paged($res);
    }

    public function readNotification(Request $r): Response
    {
        Db::exec('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?', [Db::now(), $this->id($r), $r->user['id']]);
        return $this->ok(['ok' => true]);
    }

    public function readAllNotifications(Request $r): Response
    {
        Db::exec('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [Db::now(), $r->user['id']]);
        return $this->ok(['ok' => true]);
    }

    /* ---------- attachments download ---------- */
    public function download(Request $r): Response
    {
        $att = Db::one('SELECT * FROM attachments WHERE id = ?', [$this->id($r)]);
        $path = $att && Files::canView($r->user, $att) ? Files::localPath($att) : null;
        if ($path === null) {
            throw new ApiException(404, 'File not found.');
        }
        $inline = str_starts_with($att['mime'], 'image/') && $att['mime'] !== 'image/svg+xml';
        return Response::file($path, $att['mime'], $att['original_name'], $inline);
    }
}
