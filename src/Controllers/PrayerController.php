<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Push, Request, Response, Validator};
use App\Services\Community;

/**
 * Prayer requests. Members post to their branch wall (after moderation) or privately to their leaders.
 * Anonymous requests hide the author from other members; moderators always see who posted.
 */
final class PrayerController extends BaseController
{
    private const MEMBER_COLS = "p.id, p.body, p.visibility, p.status, p.answered_at, p.created_at, p.is_anonymous,
        CASE WHEN p.is_anonymous = 1 AND m.user_id <> ? THEN NULL ELSE m.first_name || ' ' || substr(m.last_name, 1, 1) || '.' END AS author,
        (m.user_id = ?) AS is_mine,
        (SELECT COUNT(*) FROM prayer_support s WHERE s.prayer_id = p.id) AS prayed_count,
        EXISTS (SELECT 1 FROM prayer_support s WHERE s.prayer_id = p.id AND s.user_id = ?) AS i_prayed";

    /* ---------------- member ---------------- */

    public function index(Request $r): Response
    {
        $uid = (int) $r->user['id'];
        $tab = $r->q('tab') === 'mine' ? 'mine' : 'wall';
        $me = Community::member($uid, $tab === 'wall');
        $sql = 'SELECT ' . self::MEMBER_COLS . ' FROM prayer_requests p JOIN members m ON m.id = p.member_id WHERE ';
        $p = [$uid, $uid, $uid];
        if ($tab === 'mine') {
            $sql .= 'p.member_id = ?';
            $p[] = $me['id'];
        } else {
            $sql .= "p.org_unit_id = ? AND p.visibility = 'branch' AND p.status = 'approved'";
            $p[] = $me['org_unit_id'];
        }
        $res = Db::paginate($sql . ' ORDER BY (p.answered_at IS NOT NULL), p.created_at DESC', $p, ...$r->page());
        $res['data'] = array_map([self::class, 'shape'], $res['data']);
        return $this->paged($res);
    }

    public function create(Request $r): Response
    {
        $me = Community::member((int) $r->user['id']);
        $v = Validator::validate($r->body, [
            'body' => 'required|string|min:5|max:1000',
            'is_anonymous' => 'sometimes|bool',
            'visibility' => 'sometimes|in:branch,leaders',
        ]);
        $open = (int) Db::val("SELECT COUNT(*) FROM prayer_requests WHERE member_id = ? AND status = 'pending'", [$me['id']]);
        if ($open >= 5) {
            throw new ApiException(429, 'You have 5 requests waiting for review. Please wait until your leaders have seen them.');
        }
        $id = Db::insert('prayer_requests', [
            'member_id' => $me['id'],
            'org_unit_id' => $me['org_unit_id'],
            'body' => $v['body'],
            'is_anonymous' => (int) ($v['is_anonymous'] ?? false),
            'visibility' => $v['visibility'] ?? 'branch',
        ]);
        Audit::log($r->user, 'prayer.created', 'prayer', $id, null, ['visibility' => $v['visibility'] ?? 'branch']);
        return $this->ok(['id' => $id, 'status' => 'pending'], 201);
    }

    public function pray(Request $r): Response
    {
        $p = $this->wallItem($r);
        Db::exec('INSERT INTO prayer_support(prayer_id, user_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING', [$p['id'], $r->user['id'], Db::now()]);
        return $this->ok($this->counts((int) $p['id'], (int) $r->user['id']));
    }

    public function unpray(Request $r): Response
    {
        $p = $this->wallItem($r);
        Db::exec('DELETE FROM prayer_support WHERE prayer_id = ? AND user_id = ?', [$p['id'], $r->user['id']]);
        return $this->ok($this->counts((int) $p['id'], (int) $r->user['id']));
    }

    public function answered(Request $r): Response
    {
        $p = $this->mine($r);
        $v = Validator::validate($r->body, ['answered' => 'sometimes|bool']);
        $answered = $v['answered'] ?? true;
        Db::update('prayer_requests', (int) $p['id'], ['answered_at' => $answered ? Db::now() : null]);
        Audit::log($r->user, $answered ? 'prayer.answered' : 'prayer.unanswered', 'prayer', (int) $p['id']);
        return $this->ok(['id' => (int) $p['id'], 'answered' => $answered]);
    }

    public function destroy(Request $r): Response
    {
        $p = $this->mine($r);
        Db::exec('DELETE FROM prayer_requests WHERE id = ?', [$p['id']]);
        Audit::log($r->user, 'prayer.withdrawn', 'prayer', (int) $p['id']);
        return $this->ok(['id' => (int) $p['id']]);
    }

    /* ---------------- moderation ---------------- */

    public function adminList(Request $r): Response
    {
        [$scope, $sp] = Policy::scopeWhere($r->user, 'prayers.moderate', 'o.path');
        $sql = "SELECT p.id, p.body, p.visibility, p.status, p.is_anonymous, p.answered_at, p.created_at, p.moderated_at, p.moderation_note,
                       m.first_name || ' ' || m.last_name AS member_name, m.membership_number, o.name AS unit_name, mu.full_name AS moderated_by_name,
                       (SELECT COUNT(*) FROM prayer_support s WHERE s.prayer_id = p.id) AS prayed_count
                  FROM prayer_requests p JOIN members m ON m.id = p.member_id JOIN org_units o ON o.id = p.org_unit_id
                  LEFT JOIN users mu ON mu.id = p.moderated_by
                 WHERE $scope";
        if (in_array($st = $r->q('status'), ['pending', 'approved', 'hidden'], true)) {
            $sql .= ' AND p.status = ?';
            $sp[] = $st;
        }
        if (in_array($vis = $r->q('visibility'), ['branch', 'leaders'], true)) {
            $sql .= ' AND p.visibility = ?';
            $sp[] = $vis;
        }
        $res = Db::paginate($sql . " ORDER BY (p.status = 'pending') DESC, p.created_at DESC", $sp, ...$r->page());
        $res['data'] = array_map(fn($x) => ['is_anonymous' => (bool) $x['is_anonymous'], 'prayed_count' => (int) $x['prayed_count']] + $x, $res['data']);
        return $this->paged($res);
    }

    public function pendingCount(Request $r): Response
    {
        [$scope, $sp] = Policy::scopeWhere($r->user, 'prayers.moderate', 'o.path');
        return $this->ok(['count' => (int) Db::val("SELECT COUNT(*) FROM prayer_requests p JOIN org_units o ON o.id = p.org_unit_id WHERE p.status = 'pending' AND $scope", $sp)]);
    }

    public function moderate(Request $r): Response
    {
        $p = Db::one('SELECT p.*, o.path, m.user_id AS author_user_id FROM prayer_requests p JOIN org_units o ON o.id = p.org_unit_id JOIN members m ON m.id = p.member_id WHERE p.id = ?', [$this->id($r)]);
        if (!$p) {
            throw new ApiException(404, 'Prayer request not found.');
        }
        if (!Policy::canInPath($r->user, 'prayers.moderate', $p['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $v = Validator::validate($r->body, ['decision' => 'required|in:approved,hidden', 'note' => 'sometimes|nullable|string|max:300']);
        Db::tx(function () use ($p, $v, $r) {
            Db::update('prayer_requests', (int) $p['id'], ['status' => $v['decision'], 'moderated_by' => $r->user['id'], 'moderated_at' => Db::now(), 'moderation_note' => $v['note'] ?? null]);
            Audit::log($r->user, 'prayer.' . $v['decision'], 'prayer', (int) $p['id'], ['status' => $p['status']], ['status' => $v['decision']]);
            if ($p['author_user_id'] && $p['status'] !== $v['decision']) {
                [$title, $body] = $p['visibility'] === 'leaders'
                    ? ['Your leaders have read your prayer request', 'They are praying with you.']
                    : ($v['decision'] === 'approved'
                        ? ['Your prayer request is on the section wall', 'Members of your section can now pray with you.']
                        : ['Your prayer request was not shared', $v['note'] ?? 'A leader reviewed it and kept it off the section wall.']);
                Db::insert('notifications', ['user_id' => $p['author_user_id'], 'type' => 'prayer_moderated', 'title' => $title, 'body' => $body,
                    'data_json' => json_encode(['prayer_id' => (int) $p['id']]), 'created_at' => Db::now()]);
                Push::send([(int) $p['author_user_id']], $title, $body, ['prayer_id' => (int) $p['id']]);
            }
        });
        return $this->ok(['id' => (int) $p['id'], 'status' => $v['decision']]);
    }

    /* ---------------- helpers ---------------- */

    private static function shape(array $x): array
    {
        return ['is_mine' => (bool) $x['is_mine'], 'i_prayed' => (bool) $x['i_prayed'], 'is_anonymous' => (bool) $x['is_anonymous'], 'prayed_count' => (int) $x['prayed_count']] + $x;
    }

    /** An approved branch-wall request in the caller's own branch. */
    private function wallItem(Request $r): array
    {
        $me = Community::member((int) $r->user['id']);
        $p = Db::one("SELECT * FROM prayer_requests WHERE id = ? AND org_unit_id = ? AND visibility = 'branch' AND status = 'approved'", [$this->id($r), $me['org_unit_id']]);
        if (!$p) {
            throw new ApiException(404, 'Prayer request not found.');
        }
        return $p;
    }

    private function mine(Request $r): array
    {
        $me = Community::member((int) $r->user['id'], false);
        $p = Db::one('SELECT * FROM prayer_requests WHERE id = ? AND member_id = ?', [$this->id($r), $me['id']]);
        if (!$p) {
            throw new ApiException(404, 'Prayer request not found.');
        }
        return $p;
    }

    private function counts(int $id, int $uid): array
    {
        return [
            'id' => $id,
            'prayed_count' => (int) Db::val('SELECT COUNT(*) FROM prayer_support WHERE prayer_id = ?', [$id]),
            'i_prayed' => (bool) Db::val('SELECT 1 FROM prayer_support WHERE prayer_id = ? AND user_id = ?', [$id, $uid]),
        ];
    }
}
