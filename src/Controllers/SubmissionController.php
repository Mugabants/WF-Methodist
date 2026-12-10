<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Push, Request, Response, Validator};
use App\Services\{Announcements, Files};

/**
 * News, events and documents submitted by any signed-in user. Nothing is visible to others until a user with
 * content.approve for the submitter's unit approves it; approval then creates the real announcement, event or
 * document for that unit. Submissions from someone who can approve at their own unit are published straight away.
 */
final class SubmissionController extends BaseController
{
    private const MAX_PENDING = 10;

    /* ---------------- submitter ---------------- */

    public function create(Request $r): Response
    {
        $unit = $this->homeUnit($r->user);
        $kind = (string) ($r->body['kind'] ?? '');
        $rules = ['kind' => 'required|in:news,event,document', 'title' => 'required|string|min:3|max:160'];
        $rules += match ($kind) {
            'news' => ['body' => 'required|string|max:10000', 'category' => 'sometimes|in:' . implode(',', Announcements::CATEGORIES)],
            'event' => ['body' => 'sometimes|nullable|string|max:10000', 'location' => 'sometimes|nullable|string|max:200',
                'starts_at' => 'required|datetime', 'ends_at' => 'required|datetime', 'capacity' => 'sometimes|nullable|int|min:1'],
            'document' => ['body' => 'sometimes|nullable|string|max:500', 'category_id' => 'required|int'],
            default => [],
        };
        $v = Validator::validate($r->body, $rules);
        if ($kind === 'event') {
            if ($v['ends_at'] < $v['starts_at']) {
                throw new ApiException(422, 'Validation failed', ['ends_at' => ['The end must not be before the start.']]);
            }
            if (strtotime($v['starts_at']) < time()) {
                throw new ApiException(422, 'Validation failed', ['starts_at' => ['Choose a date and time in the future.']]);
            }
        }
        if ($kind === 'document' && !Db::val('SELECT 1 FROM document_categories WHERE id = ?', [$v['category_id']])) {
            throw new ApiException(422, 'Validation failed', ['category_id' => ['Unknown category.']]);
        }
        $file = $kind === 'document' ? Files::pick($r->files, 'file') : null;
        $pending = (int) Db::val("SELECT COUNT(*) FROM content_submissions WHERE submitted_by = ? AND status = 'pending'", [$r->user['id']]);
        if ($pending >= self::MAX_PENDING) {
            throw new ApiException(429, 'You have ' . self::MAX_PENDING . ' items waiting for approval. Please wait until they have been reviewed.');
        }
        $autoApprove = Policy::canInPath($r->user, 'content.approve', $unit['path']);
        $id = Db::tx(function () use ($v, $kind, $unit, $file, $r) {
            $id = Db::insert('content_submissions', [
                'kind' => $kind, 'submitted_by' => $r->user['id'], 'org_unit_id' => $unit['id'], 'title' => $v['title'],
                'body' => $v['body'] ?? null, 'category' => $kind === 'news' ? ($v['category'] ?? 'general') : null,
                'location' => $v['location'] ?? null, 'starts_at' => $v['starts_at'] ?? null, 'ends_at' => $v['ends_at'] ?? null,
                'capacity' => $v['capacity'] ?? null, 'document_category_id' => $v['category_id'] ?? null,
            ]);
            if ($file) {
                $aid = Files::store($file, Files::DOCS, 15 * 1048576, 'submission', $id, (int) $r->user['id']);
                Db::update('content_submissions', $id, ['attachment_id' => $aid]);
            }
            Audit::log($r->user, 'submission.created', 'submission', $id, null, ['kind' => $kind, 'title' => $v['title']]);
            return $id;
        });
        if ($autoApprove) {
            $this->approve($this->find($id), $r->user, null);
        }
        return $this->ok(['id' => $id, 'status' => $autoApprove ? 'approved' : 'pending'], 201);
    }

    public function mine(Request $r): Response
    {
        $res = Db::paginate(
            "SELECT s.id, s.kind, s.title, s.status, s.review_note, s.reviewed_at, s.created_at, s.starts_at, s.published_id, o.name AS unit_name
               FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id
              WHERE s.submitted_by = ? ORDER BY s.id DESC",
            [$r->user['id']], ...$r->page()
        );
        return $this->paged($res);
    }

    public function withdraw(Request $r): Response
    {
        $s = Db::one('SELECT * FROM content_submissions WHERE id = ? AND submitted_by = ?', [$this->id($r), $r->user['id']]);
        if (!$s) {
            throw new ApiException(404, 'Submission not found.');
        }
        if ($s['status'] !== 'pending') {
            throw new ApiException(409, 'Only items waiting for approval can be withdrawn.');
        }
        $att = $s['attachment_id'] ? Db::one('SELECT * FROM attachments WHERE id = ?', [$s['attachment_id']]) : null;
        Db::tx(function () use ($s, $r) {
            Db::exec('DELETE FROM content_submissions WHERE id = ?', [$s['id']]);
            if ($s['attachment_id']) {
                Db::exec('DELETE FROM attachments WHERE id = ?', [$s['attachment_id']]);
            }
            Audit::log($r->user, 'submission.withdrawn', 'submission', (int) $s['id'], ['title' => $s['title']], null);
        });
        if ($att) {
            @unlink(Files::path($att));
        }
        return $this->ok(['id' => (int) $s['id']]);
    }

    /* ---------------- approvers ---------------- */

    public function adminList(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'content.approve', 'o.path');
        $sql = "SELECT s.id, s.kind, s.title, s.body, s.category, s.location, s.starts_at, s.ends_at, s.capacity, s.status, s.review_note,
                       s.reviewed_at, s.created_at, s.attachment_id, s.published_id, o.name AS unit_name, u.full_name AS submitted_by_name,
                       u.email AS submitted_by_email, rv.full_name AS reviewed_by_name, dc.name AS document_category,
                       a.original_name, a.size
                  FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id JOIN users u ON u.id = s.submitted_by
                  LEFT JOIN users rv ON rv.id = s.reviewed_by LEFT JOIN document_categories dc ON dc.id = s.document_category_id
                  LEFT JOIN attachments a ON a.id = s.attachment_id
                 WHERE $scope";
        if (in_array($st = $r->q('status'), ['pending', 'approved', 'rejected'], true)) {
            $sql .= ' AND s.status = ?';
            $p[] = $st;
        }
        if (in_array($k = $r->q('kind'), ['news', 'event', 'document'], true)) {
            $sql .= ' AND s.kind = ?';
            $p[] = $k;
        }
        return $this->paged(Db::paginate($sql . " ORDER BY (s.status = 'pending') DESC, s.id DESC", $p, ...$r->page()));
    }

    public function pendingCount(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'content.approve', 'o.path');
        return $this->ok(['count' => (int) Db::val("SELECT COUNT(*) FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.status = 'pending' AND $scope", $p)]);
    }

    public function review(Request $r): Response
    {
        $s = $this->find($this->id($r));
        if (!Policy::canInPath($r->user, 'content.approve', $s['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $v = Validator::validate($r->body, ['decision' => 'required|in:approved,rejected', 'note' => 'sometimes|nullable|string|max:500', 'is_public' => 'sometimes|bool']);
        if ($s['status'] !== 'pending') {
            throw new ApiException(409, 'This item has already been reviewed.');
        }
        if ($v['decision'] === 'rejected' && empty($v['note'])) {
            throw new ApiException(422, 'Validation failed', ['note' => ['Tell the person why, so they can fix it and resubmit.']]);
        }
        if ($v['decision'] === 'approved') {
            $publishedId = $this->approve($s, $r->user, $v['note'] ?? null, (bool) ($v['is_public'] ?? false));
            return $this->ok(['id' => (int) $s['id'], 'status' => 'approved', 'published_id' => $publishedId]);
        }
        Db::tx(function () use ($s, $v, $r) {
            Db::update('content_submissions', (int) $s['id'], ['status' => 'rejected', 'reviewed_by' => $r->user['id'], 'reviewed_at' => Db::now(), 'review_note' => $v['note']]);
            Audit::log($r->user, 'submission.rejected', 'submission', (int) $s['id'], ['status' => 'pending'], ['status' => 'rejected', 'note' => $v['note']]);
            self::notify($s, 'Not published: ' . $s['title'], $v['note']);
        });
        return $this->ok(['id' => (int) $s['id'], 'status' => 'rejected']);
    }

    /* ---------------- helpers ---------------- */

    /** Unit a user submits for: their member branch (must be active), otherwise the unit of their first role. */
    private function homeUnit(array $user): array
    {
        $m = Db::one('SELECT m.status, o.id, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [$user['id']]);
        if ($m) {
            if ($m['status'] !== 'active') {
                throw new ApiException(403, 'You can share news, events and documents once your membership is active.');
            }
            return $m;
        }
        $u = Db::one('SELECT o.id, o.path FROM role_assignments ra JOIN org_units o ON o.id = ra.org_unit_id WHERE ra.user_id = ? ORDER BY ra.id LIMIT 1', [$user['id']]);
        if (!$u) {
            throw new ApiException(403, 'Your account is not linked to a branch.');
        }
        return $u;
    }

    private function find(int $id): array
    {
        $s = Db::one('SELECT s.*, o.path FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [$id]);
        if (!$s) {
            throw new ApiException(404, 'Submission not found.');
        }
        return $s;
    }

    /** Create the real item for the submitter's unit, mark the submission approved, notify. Returns the new item's id. */
    private function approve(array $s, array $approver, ?string $note, bool $public = false): int
    {
        $announcementId = null;
        $eventId = null;
        $publishedId = Db::tx(function () use ($s, $approver, $note, $public, &$announcementId, &$eventId) {
            $unit = (int) $s['org_unit_id'];
            $pub = (int) $public;
            switch ($s['kind']) {
                case 'news':
                    $id = Db::insert('announcements', ['title' => $s['title'], 'body' => (string) $s['body'], 'category' => $s['category'] ?: 'general',
                        'priority' => 'normal', 'is_public' => $pub, 'status' => 'draft', 'author_id' => $s['submitted_by'], 'owner_unit_id' => $unit]);
                    Db::exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [$id, $unit]);
                    $announcementId = $id;
                    break;
                case 'event':
                    $id = Db::insert('events', ['title' => $s['title'], 'description' => $s['body'], 'location' => $s['location'], 'starts_at' => $s['starts_at'],
                        'ends_at' => $s['ends_at'], 'capacity' => $s['capacity'], 'status' => 'published', 'is_public' => $pub, 'owner_unit_id' => $unit, 'created_by' => $s['submitted_by']]);
                    Db::exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [$id, $unit]);
                    $eventId = $id;
                    break;
                default:
                    $id = Db::insert('documents', ['title' => $s['title'], 'description' => $s['body'], 'category_id' => $s['document_category_id'],
                        'org_unit_id' => $unit, 'attachment_id' => $s['attachment_id'], 'uploaded_by' => $s['submitted_by'], 'is_public' => $pub]);
                    Db::exec("UPDATE attachments SET owner_type = 'document', owner_id = ? WHERE id = ?", [$id, $s['attachment_id']]);
            }
            Db::update('content_submissions', (int) $s['id'], ['status' => 'approved', 'reviewed_by' => $approver['id'], 'reviewed_at' => Db::now(), 'review_note' => $note, 'published_id' => $id]);
            Audit::log($approver, 'submission.approved', 'submission', (int) $s['id'], ['status' => 'pending'], ['status' => 'approved', 'kind' => $s['kind'], 'published_id' => $id]);
            if ((int) $s['submitted_by'] !== (int) $approver['id']) {
                self::notify($s, 'Published: ' . $s['title'], $note ?? 'Your ' . ($s['kind'] === 'news' ? 'news item' : $s['kind']) . ' is now visible to your branch.');
            }
            return $id;
        });
        if ($announcementId) {
            Announcements::publish($announcementId, $approver);
        }
        if ($eventId) {
            EventController::notifyAudience($eventId, 'New event: ' . $s['title'], 'event_new');
        }
        return $publishedId;
    }

    private static function notify(array $s, string $title, ?string $body): void
    {
        Db::insert('notifications', ['user_id' => $s['submitted_by'], 'type' => 'submission_reviewed', 'title' => $title, 'body' => $body,
            'data_json' => json_encode(['submission_id' => (int) $s['id']]), 'created_at' => Db::now()]);
        Push::send([(int) $s['submitted_by']], $title, (string) $body, ['submission_id' => (int) $s['id']]);
    }
}
