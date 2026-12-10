<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{Config, Db, Request, Response};

final class CardController extends BaseController
{
    public static function cardFor(array $m): array
    {
        $card = Db::one('SELECT verify_token, issued_at FROM membership_cards WHERE member_id = ? AND revoked_at IS NULL', [$m['id']]);
        $base = rtrim(Config::get('APP_URL', 'http://localhost:8080'), '/');
        return [
            'name' => $m['first_name'] . ' ' . $m['last_name'],
            'membership_number' => $m['membership_number'],
            'unit_name' => $m['unit_name'],
            'status' => $m['status'],
            'photo_attachment_id' => $m['photo_attachment_id'],
            'issued_at' => $card['issued_at'] ?? null,
            'verify_url' => $card ? $base . '/verify/#' . $card['verify_token'] : null,
        ];
    }

    public function mine(Request $r): Response
    {
        $m = Db::one('SELECT m.*, o.name AS unit_name FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [$r->user['id']]);
        if (!$m) {
            return $this->ok(null);
        }
        return $this->ok(self::cardFor($m));
    }

    /** Public endpoint: returns only what a verifier needs. No contact details, dates of birth or finance. */
    public function verify(Request $r): Response
    {
        $token = (string) ($r->params['token'] ?? '');
        $row = preg_match('/^[a-f0-9]{32}$/', $token) ? Db::one(
            'SELECT m.first_name, m.last_name, m.membership_number, m.status, o.name AS unit_name, c.revoked_at
               FROM membership_cards c JOIN members m ON m.id = c.member_id JOIN org_units o ON o.id = m.org_unit_id
              WHERE c.verify_token = ?', [$token]) : null;
        if (!$row || $row['revoked_at']) {
            return $this->ok(['valid' => false]);
        }
        $last = mb_substr($row['last_name'], 0, 1) . '.';
        return $this->ok([
            'valid' => $row['status'] === 'active', 'status' => $row['status'],
            'name' => $row['first_name'] . ' ' . $last, 'membership_number' => $row['membership_number'], 'unit_name' => $row['unit_name'],
        ]);
    }
}
