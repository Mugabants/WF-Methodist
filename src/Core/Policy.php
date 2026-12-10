<?php
declare(strict_types=1);

namespace App\Core;

/**
 * Backend authorisation. Permissions are granted through role assignments that are scoped
 * to an organisational unit; scope covers that unit and all of its descendants (path prefix).
 */
final class Policy
{
    /** @var array<int, array<string, string[]>> userId => permission => unit paths */
    private static array $cache = [];

    public static function flush(): void
    {
        self::$cache = [];
    }

    private static function grants(int $userId): array
    {
        if (!isset(self::$cache[$userId])) {
            $map = [];
            $rows = Db::all(
                'SELECT p.name AS perm, u.path AS path
                   FROM role_assignments ra
                   JOIN permission_role pr ON pr.role_id = ra.role_id
                   JOIN permissions p ON p.id = pr.permission_id
                   JOIN org_units u ON u.id = ra.org_unit_id
                  WHERE ra.user_id = ?',
                [$userId]
            );
            foreach ($rows as $r) {
                $map[$r['perm']][] = $r['path'];
            }
            self::$cache[$userId] = $map;
        }
        return self::$cache[$userId];
    }

    public static function permissions(array $user): array
    {
        return array_keys(self::grants((int) $user['id']));
    }

    public static function can(array $user, string $perm): bool
    {
        return !empty(self::grants((int) $user['id'])[$perm]);
    }

    public static function paths(array $user, string $perm): array
    {
        return self::grants((int) $user['id'])[$perm] ?? [];
    }

    public static function canIn(array $user, string $perm, int $unitId): bool
    {
        $path = Db::val('SELECT path FROM org_units WHERE id = ?', [$unitId]);
        return $path !== null && self::canInPath($user, $perm, (string) $path);
    }

    public static function canInPath(array $user, string $perm, string $path): bool
    {
        foreach (self::paths($user, $perm) as $p) {
            if (str_starts_with($path, $p)) {
                return true;
            }
        }
        return false;
    }

    /** SQL fragment restricting $column (an org_units.path) to the user's scope. */
    public static function scopeWhere(array $user, string $perm, string $column): array
    {
        $paths = self::paths($user, $perm);
        if (!$paths) {
            return ['1 = 0', []];
        }
        $parts = [];
        $params = [];
        foreach (array_unique($paths) as $p) {
            $parts[] = "$column LIKE ?";
            $params[] = $p . '%';
        }
        return ['(' . implode(' OR ', $parts) . ')', $params];
    }

    public static function require(array $user, string $perm, ?int $unitId = null): void
    {
        $ok = $unitId === null ? self::can($user, $perm) : self::canIn($user, $perm, $unitId);
        if (!$ok) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
    }
}
