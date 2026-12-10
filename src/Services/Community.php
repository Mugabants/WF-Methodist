<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Db};

/** Shared rules for member-to-member features (directory, prayer wall). */
final class Community
{
    /** The signed-in user's member record with unit path; optionally require an active membership. */
    public static function member(int $userId, bool $requireActive = true): array
    {
        $m = Db::one(
            'SELECT m.*, o.path AS unit_path, o.name AS unit_name, o.parent_id AS unit_parent_id
               FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?',
            [$userId]
        );
        if (!$m) {
            throw new ApiException(403, 'This account is not linked to a membership.');
        }
        if ($requireActive && $m['status'] !== 'active') {
            throw new ApiException(403, 'This is available once your membership is active.');
        }
        return $m;
    }

    /** Path prefix for a directory scope: 'branch' = own unit, 'district' = parent unit (if it is not the root). */
    public static function directoryBase(array $member, string $scope): string
    {
        if ($scope === 'district' && $member['unit_parent_id']) {
            $parent = Db::one('SELECT path, parent_id FROM org_units WHERE id = ?', [$member['unit_parent_id']]);
            if ($parent && $parent['parent_id'] !== null) {
                return (string) $parent['path'];
            }
        }
        return (string) $member['unit_path'];
    }

    /** Can $viewerUserId see $memberId in the directory (used for photo access)? */
    public static function directoryVisible(int $viewerUserId, int $memberId): bool
    {
        $target = Db::one("SELECT m.directory_opt_in, m.status, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?", [$memberId]);
        if (!$target || !(int) $target['directory_opt_in'] || $target['status'] !== 'active') {
            return false;
        }
        try {
            $viewer = self::member($viewerUserId);
        } catch (ApiException) {
            return false;
        }
        return str_starts_with((string) $target['path'], self::directoryBase($viewer, 'district'));
    }
}
