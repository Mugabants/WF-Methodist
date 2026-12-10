<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Audit, Db};

final class Members
{
    public const STATUSES = ['pending', 'active', 'inactive', 'suspended', 'deceased'];

    public static function nextNumber(int $unitId): string
    {
        $code = (string) Db::val('SELECT code FROM org_units WHERE id = ?', [$unitId]);
        $year = date('Y');
        $key = "member:$unitId:$year";
        Db::exec('INSERT INTO sequences(name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', [$key]);
        $n = (int) Db::val('SELECT value FROM sequences WHERE name = ?', [$key]);
        return sprintf('%s-%s-%04d', $code, $year, $n);
    }

    /** Inserts a member plus an active membership card. Must be called inside a transaction when combined with other writes. */
    public static function createRecord(array $d, ?int $userId = null): int
    {
        return (int) Db::tx(function () use ($d, $userId) {
            $id = Db::insert('members', [
                'user_id' => $userId,
                'org_unit_id' => $d['org_unit_id'],
                'membership_number' => self::nextNumber((int) $d['org_unit_id']),
                'first_name' => $d['first_name'],
                'last_name' => $d['last_name'],
                'dob' => $d['dob'] ?? null,
                'email' => $d['email'] ?? null,
                'phone' => $d['phone'] ?? null,
                'address' => $d['address'] ?? null,
                'status' => $d['status'] ?? 'pending',
                'joined_on' => $d['joined_on'] ?? date('Y-m-d'),
            ]);
            self::issueCard($id);
            return $id;
        });
    }

    public static function issueCard(int $memberId): string
    {
        Db::exec('UPDATE membership_cards SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', [Db::now(), $memberId]);
        $token = bin2hex(random_bytes(16));
        Db::insert('membership_cards', ['member_id' => $memberId, 'verify_token' => $token, 'issued_at' => Db::now()]);
        return $token;
    }

    public static function find(int $id): array
    {
        $m = Db::one(
            'SELECT m.*, o.name AS unit_name, o.code AS unit_code, o.path AS unit_path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?',
            [$id]
        );
        if (!$m) {
            throw new ApiException(404, 'Member not found.');
        }
        return $m;
    }

    public static function csvSafe(mixed $v): string
    {
        $s = (string) ($v ?? '');
        return $s !== '' && strpbrk($s[0], "=+-@\t\r") !== false ? "'" . $s : $s;
    }

    public static function present(array $m): array
    {
        unset($m['unit_path']);
        return $m;
    }

    public static function audit(?array $user, string $action, int $id, mixed $before, mixed $after): void
    {
        Audit::log($user, $action, 'member', $id, $before, $after);
    }
}
