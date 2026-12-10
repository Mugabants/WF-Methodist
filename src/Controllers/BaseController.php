<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Db, Policy, Request, Response};

abstract class BaseController
{
    protected function ok(mixed $data, int $status = 200, array $extra = []): Response
    {
        return Response::json(['data' => $data] + $extra, $status);
    }

    protected function paged(array $result): Response
    {
        return Response::json($result);
    }

    protected function id(Request $r, string $name = 'id'): int
    {
        $v = $r->params[$name] ?? '';
        if (!ctype_digit((string) $v)) {
            throw new ApiException(404, 'Not found.');
        }
        return (int) $v;
    }

    protected function unit(int $id): array
    {
        $u = Db::one('SELECT o.*, t.name AS type_name, t.level_rank FROM org_units o JOIN org_unit_types t ON t.id = o.type_id WHERE o.id = ?', [$id]);
        if (!$u) {
            throw new ApiException(404, 'Organisational unit not found.');
        }
        return $u;
    }

    /** Paths covered by any of the user's permissions (used for unit pickers). */
    protected function anyPaths(array $user, ?array $perms = null): array
    {
        $paths = [];
        foreach ($perms ?? Policy::permissions($user) as $p) {
            foreach (Policy::paths($user, $p) as $path) {
                $paths[$path] = true;
            }
        }
        return array_keys($paths);
    }

    protected function requireUnitIn(array $user, string $perm, int $unitId): array
    {
        $unit = $this->unit($unitId);
        if (!Policy::canInPath($user, $perm, $unit['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $unit;
    }

    /** Validate a list of unit ids and require $perm on each. */
    protected function targetUnits(array $user, string $perm, mixed $ids): array
    {
        if (!is_array($ids) || !$ids) {
            throw new ApiException(422, 'Validation failed', ['targets' => ['Choose at least one audience.']]);
        }
        $out = [];
        foreach (array_unique(array_map('intval', $ids)) as $id) {
            $out[] = $this->requireUnitIn($user, $perm, $id)['id'];
        }
        return array_map('intval', $out);
    }
}
