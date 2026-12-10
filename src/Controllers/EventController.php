<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Push, Request, Response, Validator};

final class EventController extends BaseController
{
    private static function ev(int $id): array
    {
        $e = Db::one('SELECT e.*, o.path AS owner_path FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE e.id = ?', [$id]);
        if (!$e) {
            throw new ApiException(404, 'Event not found.');
        }
        return $e;
    }

    private function evAdmin(Request $r, int $id): array
    {
        $e = $this->ev($id);
        if (!Policy::canInPath($r->user, 'events.manage', $e['owner_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $e;
    }

    private function memberOf(Request $r): array
    {
        $m = Db::one("SELECT m.id, m.status, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?", [$r->user['id']]);
        if (!$m) {
            throw new ApiException(404, 'No member profile.');
        }
        return $m;
    }

    private function visibleToMember(int $eventId, string $memberPath): bool
    {
        return (bool) Db::val(
            'SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = ? AND ? LIKE tu.path || \'%\' LIMIT 1',
            [$eventId, $memberPath]
        );
    }

    private function counts(): string
    {
        return "((SELECT COUNT(*) FROM event_registrations x WHERE x.event_id = e.id AND x.status = 'registered')
                 + (SELECT COUNT(*) FROM event_guests g WHERE g.event_id = e.id AND g.status = 'registered')) AS registered,
                ((SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = e.id)
                 + (SELECT COUNT(*) FROM event_guests g WHERE g.event_id = e.id AND g.checked_in_at IS NOT NULL AND g.status = 'registered')) AS attended";
    }

    /** Places taken: member registrations plus people who signed up without an account. */
    public static function taken(int $eventId): int
    {
        return (int) Db::val("SELECT (SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'registered')
                                   + (SELECT COUNT(*) FROM event_guests WHERE event_id = ? AND status = 'registered')", [$eventId, $eventId]);
    }

    /* ---------- admin ---------- */
    public function adminList(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'events.manage', 'o.path');
        $sql = "SELECT e.id, e.title, e.location, e.starts_at, e.ends_at, e.capacity, e.status, {$this->counts()}
                  FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE $scope";
        if ($r->q('when') === 'upcoming') {
            $sql .= ' AND e.ends_at >= ?';
            $p[] = Db::now();
        } elseif ($r->q('when') === 'past') {
            $sql .= ' AND e.ends_at < ?';
            $p[] = Db::now();
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY e.starts_at DESC', $p, ...$r->page()));
    }

    public function adminShow(Request $r): Response
    {
        $e = $this->evAdmin($r, $this->id($r));
        unset($e['owner_path']);
        $e['targets'] = Db::all('SELECT o.id, o.name FROM event_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.event_id = ?', [$e['id']]);
        $e['registered'] = self::taken((int) $e['id']);
        $e['attended'] = (int) Db::val('SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = ?', [$e['id']])
            + (int) Db::val("SELECT COUNT(*) FROM event_guests WHERE event_id = ? AND status = 'registered' AND checked_in_at IS NOT NULL", [$e['id']]);
        return $this->ok($e);
    }

    private function rules(bool $create): array
    {
        $req = $create ? 'required|' : 'sometimes|';
        return [
            'title' => $req . 'string|max:160', 'description' => 'sometimes|nullable|string|max:10000', 'location' => 'sometimes|nullable|string|max:200',
            'starts_at' => $req . 'datetime', 'ends_at' => $req . 'datetime', 'capacity' => 'sometimes|nullable|int|min:1',
            'status' => 'sometimes|in:draft,published,cancelled', 'is_public' => 'sometimes|bool', 'targets' => ($create ? 'required' : 'sometimes') . '|array',
        ];
    }

    public function create(Request $r): Response
    {
        $v = Validator::validate($r->body, $this->rules(true));
        if ($v['ends_at'] < $v['starts_at']) {
            throw new ApiException(422, 'Validation failed', ['ends_at' => ['The end must not be before the start.']]);
        }
        $targets = $this->targetUnits($r->user, 'events.manage', $v['targets']);
        $id = Db::tx(function () use ($v, $targets, $r) {
            $id = Db::insert('events', [
                'title' => $v['title'], 'description' => $v['description'] ?? null, 'location' => $v['location'] ?? null,
                'starts_at' => $v['starts_at'], 'ends_at' => $v['ends_at'], 'capacity' => $v['capacity'] ?? null,
                'status' => $v['status'] ?? 'published', 'is_public' => (int) ($v['is_public'] ?? false), 'owner_unit_id' => $targets[0], 'created_by' => $r->user['id'],
            ]);
            foreach ($targets as $t) {
                Db::exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [$id, $t]);
            }
            Audit::log($r->user, 'event.created', 'event', $id, null, ['title' => $v['title']]);
            return $id;
        });
        if (($v['status'] ?? 'published') === 'published') {
            $this->notifyAudience($id, 'New event: ' . $v['title'], 'event_new');
        }
        return $this->ok(['id' => $id], 201);
    }

    public static function notifyAudience(int $eventId, string $title, string $type): void
    {
        $e = self::ev($eventId);
        $uids = array_column(Db::all(
            "SELECT DISTINCT m.user_id FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id
               JOIN org_units mu ON mu.path LIKE tu.path || '%' JOIN members m ON m.org_unit_id = mu.id AND m.status = 'active' AND m.user_id IS NOT NULL
              WHERE t.event_id = ?", [$eventId]), 'user_id');
        $body = date('D j M Y, H:i', strtotime($e['starts_at'])) . ($e['location'] ? ' · ' . $e['location'] : '');
        foreach ($uids as $uid) {
            Db::insert('notifications', ['user_id' => $uid, 'type' => $type, 'title' => $title, 'body' => $body, 'data_json' => json_encode(['event_id' => $eventId]), 'created_at' => Db::now()]);
        }
        Push::send(array_map('intval', $uids), $title, $body, ['event_id' => $eventId]);
    }

    public function update(Request $r): Response
    {
        $id = $this->id($r);
        $e = $this->evAdmin($r, $id);
        $v = Validator::validate($r->body, $this->rules(false));
        $start = $v['starts_at'] ?? $e['starts_at'];
        $end = $v['ends_at'] ?? $e['ends_at'];
        if ($end < $start) {
            throw new ApiException(422, 'Validation failed', ['ends_at' => ['The end must not be before the start.']]);
        }
        if (isset($v['capacity']) && $v['capacity'] < self::taken($id)) {
            throw new ApiException(422, 'Validation failed', ['capacity' => ['Capacity is lower than the number already registered.']]);
        }
        $up = array_intersect_key($v, array_flip(['title', 'description', 'location', 'starts_at', 'ends_at', 'capacity', 'status', 'is_public']));
        if (isset($up['is_public'])) {
            $up['is_public'] = (int) $up['is_public'];
        }
        Db::tx(function () use ($id, $v, $up, $r) {
            if (isset($v['targets'])) {
                $targets = $this->targetUnits($r->user, 'events.manage', $v['targets']);
                Db::exec('DELETE FROM event_targets WHERE event_id = ?', [$id]);
                foreach ($targets as $t) {
                    Db::exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [$id, $t]);
                }
            }
            Db::update('events', $id, $up);
            Audit::log($r->user, 'event.updated', 'event', $id, null, $up);
        });
        if (($v['status'] ?? null) === 'cancelled' && $e['status'] !== 'cancelled') {
            $this->notifyAudience($id, 'Event cancelled: ' . $e['title'], 'event_cancelled');
        }
        return $this->ok(['id' => $id]);
    }

    public function registrations(Request $r): Response
    {
        $id = $this->id($r);
        $this->evAdmin($r, $id);
        $members = Db::all(
            "SELECT x.id AS registration_id, NULL AS guest_id, m.id AS member_id, m.membership_number, m.first_name, m.last_name, o.name AS unit_name, x.status, x.created_at, a.checked_in_at,
                    'app' AS source, NULL AS email, NULL AS phone
               FROM event_registrations x JOIN members m ON m.id = x.member_id JOIN org_units o ON o.id = m.org_unit_id
               LEFT JOIN attendance a ON a.registration_id = x.id WHERE x.event_id = ?", [$id]);
        $guests = Db::all(
            "SELECT NULL AS registration_id, g.id AS guest_id, g.member_id, m.membership_number, g.full_name, o.name AS unit_name, g.status, g.created_at, g.checked_in_at,
                    'guest' AS source, g.email, g.phone
               FROM event_guests g LEFT JOIN members m ON m.id = g.member_id LEFT JOIN org_units o ON o.id = m.org_unit_id WHERE g.event_id = ?", [$id]);
        foreach ($guests as &$g) {
            $parts = explode(' ', (string) $g['full_name'], 2);
            $g['first_name'] = $parts[0];
            $g['last_name'] = $parts[1] ?? '';
            unset($g['full_name']);
        }
        unset($g);
        $all = array_merge($members, $guests);
        usort($all, fn ($a, $b) => strcasecmp($a['last_name'] . ' ' . $a['first_name'], $b['last_name'] . ' ' . $b['first_name']));
        return $this->ok($all);
    }

    public function checkin(Request $r): Response
    {
        $id = $this->id($r);
        $e = $this->ev($id);
        if (!Policy::canInPath($r->user, 'events.checkin', $e['owner_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $v = Validator::validate($r->body, ['registration_id' => 'sometimes|int', 'guest_id' => 'sometimes|int', 'present' => 'sometimes|bool']);
        if (isset($v['guest_id'])) {
            $g = Db::one("SELECT id FROM event_guests WHERE id = ? AND event_id = ? AND status = 'registered'", [$v['guest_id'], $id]);
            if (!$g) {
                throw new ApiException(404, 'Registration not found.');
            }
            $present = $v['present'] ?? true;
            Db::exec('UPDATE event_guests SET checked_in_at = ?, checked_in_by = ? WHERE id = ?', [$present ? Db::now() : null, $present ? $r->user['id'] : null, $g['id']]);
            Audit::log($r->user, 'event.attendance', 'event', $id, null, ['guest_id' => $g['id'], 'present' => $present]);
            return $this->ok(['ok' => true]);
        }
        if (!isset($v['registration_id'])) {
            throw new ApiException(422, 'Validation failed', ['registration_id' => ['This field is required.']]);
        }
        $reg = Db::one("SELECT * FROM event_registrations WHERE id = ? AND event_id = ? AND status = 'registered'", [$v['registration_id'], $id]);
        if (!$reg) {
            throw new ApiException(404, 'Registration not found.');
        }
        if (($v['present'] ?? true) === false) {
            Db::exec('DELETE FROM attendance WHERE registration_id = ?', [$reg['id']]);
        } else {
            Db::exec('INSERT INTO attendance(registration_id, checked_in_at, checked_in_by) VALUES (?,?,?) ON CONFLICT DO NOTHING', [$reg['id'], Db::now(), $r->user['id']]);
        }
        Audit::log($r->user, 'event.attendance', 'event', $id, null, ['registration_id' => $reg['id'], 'present' => $v['present'] ?? true]);
        return $this->ok(['ok' => true]);
    }

    public function report(Request $r): Response
    {
        $id = $this->id($r);
        $e = $this->evAdmin($r, $id);
        $by = Db::all(
            "SELECT o.name AS unit, COUNT(*) AS registered, SUM(CASE WHEN a.registration_id IS NOT NULL THEN 1 ELSE 0 END) AS attended
               FROM event_registrations x JOIN members m ON m.id = x.member_id JOIN org_units o ON o.id = m.org_unit_id
               LEFT JOIN attendance a ON a.registration_id = x.id WHERE x.event_id = ? AND x.status = 'registered' GROUP BY o.id ORDER BY o.name", [$id]);
        $gs = Db::one("SELECT COUNT(*) AS registered, SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS attended FROM event_guests WHERE event_id = ? AND status = 'registered'", [$id]);
        if ((int) $gs['registered'] > 0) {
            $by[] = ['unit' => 'Signed up without an account', 'registered' => (int) $gs['registered'], 'attended' => (int) $gs['attended']];
        }
        $reg = array_sum(array_column($by, 'registered'));
        $att = array_sum(array_column($by, 'attended'));
        return $this->ok(['event' => ['id' => $id, 'title' => $e['title'], 'starts_at' => $e['starts_at']], 'registered' => $reg, 'attended' => $att,
            'attendance_rate' => $reg ? round($att / $reg * 100, 1) : 0, 'by_unit' => $by]);
    }

    /* ---------- member side ---------- */
    public function memberList(Request $r): Response
    {
        $m = $this->memberOf($r);
        $from = $r->q('from') ?: date('Y-m-01');
        $to = $r->q('to') ?: date('Y-m-t 23:59:59', strtotime('+2 months'));
        $rows = Db::all(
            "SELECT e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.capacity, e.status, {$this->counts()},
                    (SELECT status FROM event_registrations x WHERE x.event_id = e.id AND x.member_id = ?) AS my_status
               FROM events e WHERE e.status <> 'draft' AND e.ends_at >= ? AND e.starts_at <= ?
                AND EXISTS (SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = e.id AND ? LIKE tu.path || '%')
              ORDER BY e.starts_at", [$m['id'], $from, $to, $m['path']]);
        return $this->ok($rows);
    }

    public function memberHistory(Request $r): Response
    {
        $m = $this->memberOf($r);
        return $this->ok(Db::all(
            "SELECT e.id, e.title, e.location, e.starts_at, x.status, (a.registration_id IS NOT NULL) AS attended
               FROM event_registrations x JOIN events e ON e.id = x.event_id LEFT JOIN attendance a ON a.registration_id = x.id
              WHERE x.member_id = ? ORDER BY e.starts_at DESC LIMIT 100", [$m['id']]));
    }

    public function register(Request $r): Response
    {
        $m = $this->memberOf($r);
        if ($m['status'] !== 'active') {
            throw new ApiException(403, 'Only active members can register for events.');
        }
        $id = $this->id($r);
        $e = $this->ev($id);
        if ($e['status'] !== 'published' || !$this->visibleToMember($id, $m['path'])) {
            throw new ApiException(404, 'Event not found.');
        }
        if ($e['ends_at'] < Db::now()) {
            throw new ApiException(409, 'This event has already finished.');
        }
        Db::tx(function () use ($e, $m, $id) {
            $existing = Db::one('SELECT id, status FROM event_registrations WHERE event_id = ? AND member_id = ?', [$id, $m['id']]);
            if ($existing && $existing['status'] === 'registered') {
                throw new ApiException(409, 'You are already registered.');
            }
            if ($e['capacity'] !== null && self::taken($id) >= (int) $e['capacity']) {
                throw new ApiException(409, 'This event is full.');
            }
            if ($existing) {
                Db::exec("UPDATE event_registrations SET status = 'registered', reminded_at = NULL WHERE id = ?", [$existing['id']]);
            } else {
                Db::insert('event_registrations', ['event_id' => $id, 'member_id' => $m['id'], 'status' => 'registered']);
            }
        });
        return $this->ok(['registered' => true], 201);
    }

    public function unregister(Request $r): Response
    {
        $m = $this->memberOf($r);
        Db::exec("UPDATE event_registrations SET status = 'cancelled' WHERE event_id = ? AND member_id = ?", [$this->id($r), $m['id']]);
        return $this->ok(['registered' => false]);
    }

    /** Sends in-app reminders for events starting within 24h to registered members who have not been reminded. */
    public static function sendReminders(): int
    {
        $rows = Db::all(
            "SELECT x.id, m.user_id, e.id AS event_id, e.title, e.starts_at, e.location FROM event_registrations x
               JOIN events e ON e.id = x.event_id AND e.status = 'published' JOIN members m ON m.id = x.member_id
              WHERE x.status = 'registered' AND x.reminded_at IS NULL AND m.user_id IS NOT NULL AND e.starts_at BETWEEN ? AND ?",
            [Db::now(), date('Y-m-d H:i:s', time() + 86400)]);
        foreach ($rows as $row) {
            Db::tx(function () use ($row) {
                Db::insert('notifications', ['user_id' => $row['user_id'], 'type' => 'event_reminder', 'title' => 'Reminder: ' . $row['title'],
                    'body' => date('D j M, H:i', strtotime($row['starts_at'])) . ($row['location'] ? ' · ' . $row['location'] : ''), 'data_json' => json_encode(['event_id' => $row['event_id']]), 'created_at' => Db::now()]);
                Db::exec('UPDATE event_registrations SET reminded_at = ? WHERE id = ?', [Db::now(), $row['id']]);
            });
            Push::send([(int) $row['user_id']], 'Reminder: ' . $row['title'], date('D j M, H:i', strtotime($row['starts_at'])));
        }
        return count($rows);
    }
}
