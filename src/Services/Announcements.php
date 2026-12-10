<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{Audit, Db, Push};

final class Announcements
{
    public const CATEGORIES = ['general', 'spiritual', 'events', 'finance', 'training', 'news'];

    public static function visibleToUser(int $announcementId, int $userId): bool
    {
        return (bool) Db::val(
            "SELECT 1 FROM announcement_targets t
               JOIN org_units tu ON tu.id = t.org_unit_id
               JOIN members m ON m.user_id = ? AND m.status = 'active'
               JOIN org_units mu ON mu.id = m.org_unit_id
              WHERE t.announcement_id = ? AND mu.path LIKE tu.path || '%' LIMIT 1",
            [$userId, $announcementId]
        );
    }

    /** Publish now: freeze status, record recipients (delivery tracking), create in-app notifications and push. */
    public static function publish(int $id, ?array $actor): array
    {
        return Db::tx(function () use ($id, $actor) {
            $a = Db::one('SELECT * FROM announcements WHERE id = ?', [$id]);
            if (!$a || $a['status'] === 'published') {
                return ['recipients' => 0];
            }
            $now = Db::now();
            Db::update('announcements', $id, ['status' => 'published', 'published_at' => $now]);
            Db::exec(
                "INSERT INTO announcement_recipients(announcement_id, user_id, delivered_at)
                 SELECT DISTINCT ?, m.user_id, ?
                   FROM announcement_targets t
                   JOIN org_units tu ON tu.id = t.org_unit_id
                   JOIN org_units mu ON mu.path LIKE tu.path || '%'
                   JOIN members m ON m.org_unit_id = mu.id AND m.status = 'active' AND m.user_id IS NOT NULL
                   JOIN users u ON u.id = m.user_id AND u.is_active = 1
                  WHERE t.announcement_id = ? ON CONFLICT DO NOTHING",
                [$id, $now, $id]
            );
            $uids = array_column(Db::all('SELECT user_id FROM announcement_recipients WHERE announcement_id = ?', [$id]), 'user_id');
            Db::exec(
                "INSERT INTO notifications(user_id, type, title, body, data_json, created_at)
                 SELECT user_id, 'announcement', ?, ?, ?, ? FROM announcement_recipients WHERE announcement_id = ?",
                [$a['title'], mb_substr($a['body'], 0, 140), json_encode(['announcement_id' => $id]), $now, $id]
            );
            Push::send(array_map('intval', $uids), $a['title'], mb_substr($a['body'], 0, 100), ['announcement_id' => $id]);
            Audit::log($actor ?? ['id' => $a['author_id']], 'announcement.published', 'announcement', $id, null, ['recipients' => count($uids)]);
            return ['recipients' => count($uids)];
        });
    }

    public static function publishDue(): int
    {
        $due = Db::all("SELECT id FROM announcements WHERE status = 'scheduled' AND publish_at <= ?", [Db::now()]);
        foreach ($due as $d) {
            self::publish((int) $d['id'], null);
        }
        return count($due);
    }

    public static function targets(int $id): array
    {
        return Db::all(
            'SELECT o.id, o.name, o.code FROM announcement_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.announcement_id = ? ORDER BY o.name',
            [$id]
        );
    }
}
