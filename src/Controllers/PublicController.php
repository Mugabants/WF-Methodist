<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Db, Request, Response, Validator};
use App\Services\Files;

/**
 * Read-only access without signing in, limited to items a leader marked "Show without sign-in" (is_public = 1),
 * plus event sign-up by name and email or phone. An optional unit_id narrows everything to what that branch would
 * see: items addressed to the branch or to any unit above it.
 */
final class PublicController extends BaseController
{
    /** [sql fragment, params] restricting a target path column to the chosen unit and its ancestors. */
    private function unitFilter(Request $r, string $targetPathCol): array
    {
        $uid = $r->q('unit_id');
        if ($uid === null || $uid === '') {
            return ['', []];
        }
        $path = Db::val("SELECT path FROM org_units WHERE id = ? AND status = 'active'", [(int) $uid]);
        if (!$path) {
            throw new ApiException(404, 'Section not found.');
        }
        return [" AND ? LIKE $targetPathCol || '%'", [$path]];
    }

    /* ---------------- news ---------------- */

    public function news(Request $r): Response
    {
        [$f, $p] = $this->unitFilter($r, 'tu.path');
        $sql = "SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at,
                       (SELECT " . Db::concatAgg('o.name') . " FROM announcement_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.announcement_id = a.id) AS audience
                  FROM announcements a
                 WHERE a.status = 'published' AND a.is_public = 1
                   AND EXISTS (SELECT 1 FROM announcement_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.announcement_id = a.id$f)";
        return $this->paged(Db::paginate($sql . ' ORDER BY a.published_at DESC, a.id DESC', $p, ...$r->page()));
    }

    public function newsShow(Request $r): Response
    {
        $a = Db::one("SELECT id, title, body, category, priority, published_at FROM announcements WHERE id = ? AND status = 'published' AND is_public = 1", [$this->id($r)]);
        if (!$a) {
            throw new ApiException(404, 'Not found.');
        }
        $a['attachments'] = Db::all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [$a['id']]);
        return $this->ok($a);
    }

    /* ---------------- events ---------------- */

    private static function eventCols(): string
    {
        return "e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.capacity, e.status,
                (SELECT " . Db::concatAgg('o.name') . " FROM event_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.event_id = e.id) AS audience";
    }

    private static function withPlaces(array $e): array
    {
        $taken = EventController::taken((int) $e['id']);
        $e['places_left'] = $e['capacity'] === null ? null : max(0, (int) $e['capacity'] - $taken);
        return $e;
    }

    public function events(Request $r): Response
    {
        [$f, $p] = $this->unitFilter($r, 'tu.path');
        $rows = Db::all(
            'SELECT ' . self::eventCols() . " FROM events e
              WHERE e.is_public = 1 AND e.status IN ('published','cancelled') AND e.ends_at >= ?
                AND EXISTS (SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = e.id$f)
              ORDER BY e.starts_at LIMIT 100", [Db::now(), ...$p]);
        return $this->ok(array_map([self::class, 'withPlaces'], $rows));
    }

    private function publicEvent(int $id): array
    {
        $e = Db::one('SELECT ' . self::eventCols() . " FROM events e WHERE e.id = ? AND e.is_public = 1 AND e.status IN ('published','cancelled')", [$id]);
        if (!$e) {
            throw new ApiException(404, 'Event not found.');
        }
        return $e;
    }

    public function eventShow(Request $r): Response
    {
        return $this->ok(self::withPlaces($this->publicEvent($this->id($r))));
    }

    public function register(Request $r): Response
    {
        $e = $this->publicEvent($this->id($r));
        $v = Validator::validate($r->body, [
            'full_name' => 'required|string|min:2|max:120', 'email' => 'sometimes|nullable|email', 'phone' => 'sometimes|nullable|string|max:40',
        ]);
        $email = isset($v['email']) && $v['email'] !== '' ? strtolower(trim((string) $v['email'])) : null;
        $phone = isset($v['phone']) ? self::normPhone((string) $v['phone']) : null;
        if (!$email && !$phone) {
            throw new ApiException(422, 'Validation failed', ['email' => ['Give an email address or a phone number so the organisers can reach you.']]);
        }
        if ($phone !== null && strlen(ltrim($phone, '+')) < 7) {
            throw new ApiException(422, 'Validation failed', ['phone' => ['Enter a full phone number.']]);
        }
        if ($e['status'] === 'cancelled') {
            throw new ApiException(409, 'This event has been cancelled.');
        }
        if ($e['ends_at'] < Db::now()) {
            throw new ApiException(409, 'This event has already finished.');
        }
        $token = bin2hex(random_bytes(16));
        Db::tx(function () use ($e, $v, $email, $phone, $token) {
            $dupe = Db::val(
                "SELECT 1 FROM event_guests WHERE event_id = ? AND status = 'registered' AND ((? IS NOT NULL AND email = ?) OR (? IS NOT NULL AND phone = ?))",
                [$e['id'], $email, $email, $phone, $phone]
            );
            if ($dupe) {
                throw new ApiException(409, 'Someone has already signed up for this event with that email or phone number.');
            }
            if ($e['capacity'] !== null && EventController::taken((int) $e['id']) >= (int) $e['capacity']) {
                throw new ApiException(409, 'This event is full.');
            }
            Db::insert('event_guests', [
                'event_id' => $e['id'], 'member_id' => self::matchMember($email, $phone), 'full_name' => trim((string) $v['full_name']),
                'email' => $email, 'phone' => $phone, 'cancel_token_hash' => hash('sha256', $token),
            ]);
        });
        return $this->ok(['registered' => true, 'cancel_token' => $token,
            'note' => 'Keep this link if you may need to cancel. It is shown only once.'], 201);
    }

    public function cancel(Request $r): Response
    {
        $token = (string) ($r->params['token'] ?? '');
        $g = preg_match('/^[a-f0-9]{32}$/', $token) ? Db::one(
            'SELECT g.id, g.status, e.title, e.starts_at FROM event_guests g JOIN events e ON e.id = g.event_id WHERE g.cancel_token_hash = ?',
            [hash('sha256', $token)]
        ) : null;
        if (!$g) {
            throw new ApiException(404, 'This cancellation link is not valid.');
        }
        if ($r->method === 'DELETE' && $g['status'] === 'registered') {
            Db::exec("UPDATE event_guests SET status = 'cancelled' WHERE id = ?", [$g['id']]);
            $g['status'] = 'cancelled';
        }
        return $this->ok(['title' => $g['title'], 'starts_at' => $g['starts_at'], 'status' => $g['status']]);
    }

    private static function normPhone(string $p): ?string
    {
        $p = trim($p);
        if ($p === '') {
            return null;
        }
        return (str_starts_with($p, '+') ? '+' : '') . preg_replace('/\D+/', '', $p);
    }

    /** Link to a member record when the email or phone matches exactly one member. */
    private static function matchMember(?string $email, ?string $phone): ?int
    {
        $ids = [];
        if ($email) {
            $ids = array_column(Db::all('SELECT id FROM members WHERE lower(email) = ?', [$email]), 'id');
        }
        if (!$ids && $phone) {
            $digits = ltrim($phone, '+');
            foreach (Db::all("SELECT id, phone FROM members WHERE phone IS NOT NULL AND phone <> ''") as $m) {
                $d = preg_replace('/\D+/', '', (string) $m['phone']);
                if ($d !== '' && (str_ends_with($digits, $d) || str_ends_with($d, $digits))) {
                    $ids[] = $m['id'];
                }
            }
        }
        return count($ids) === 1 ? (int) $ids[0] : null;
    }

    /* ---------------- documents ---------------- */

    public function documents(Request $r): Response
    {
        [$f, $p] = $this->unitFilter($r, 'o.path');
        $sql = "SELECT d.id, d.title, d.description, c.name AS category, d.category_id, d.created_at, o.name AS unit_name, a.original_name, a.mime, a.size
                  FROM documents d JOIN document_categories c ON c.id = d.category_id JOIN org_units o ON o.id = d.org_unit_id JOIN attachments a ON a.id = d.attachment_id
                 WHERE d.is_public = 1$f";
        if ($c = $r->q('category_id')) {
            $sql .= ' AND d.category_id = ?';
            $p[] = (int) $c;
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY d.created_at DESC', $p, ...$r->page()));
    }

    public function documentFile(Request $r): Response
    {
        $att = Db::one('SELECT a.* FROM documents d JOIN attachments a ON a.id = d.attachment_id WHERE d.id = ? AND d.is_public = 1', [$this->id($r)]);
        return $this->sendAttachment($att);
    }

    /** Attachments of a public news item. */
    public function newsFile(Request $r): Response
    {
        $att = Db::one(
            "SELECT x.* FROM attachments x JOIN announcements a ON a.id = x.owner_id
              WHERE x.id = ? AND x.owner_type = 'announcement' AND a.is_public = 1 AND a.status = 'published'",
            [(int) ($r->params['file'] ?? 0)]
        );
        return $this->sendAttachment($att);
    }

    private function sendAttachment(?array $att): Response
    {
        $path = $att ? Files::localPath($att) : null;
        if ($path === null) {
            throw new ApiException(404, 'File not found.');
        }
        $inline = str_starts_with($att['mime'], 'image/') && $att['mime'] !== 'image/svg+xml';
        return Response::file($path, $att['mime'], $att['original_name'], $inline);
    }
}
