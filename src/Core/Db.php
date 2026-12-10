<?php
declare(strict_types=1);

namespace App\Core;

use PDO;
use PDOStatement;

final class Db
{
    private static ?PDO $pdo = null;
    private static array $columns = [];

    public static function pdo(): PDO
    {
        if (self::$pdo === null) {
            $path = Config::get('APP_DB', APP_ROOT . '/storage/app.sqlite');
            if (!is_dir(dirname($path))) {
                mkdir(dirname($path), 0750, true);
            }
            $pdo = new PDO('sqlite:' . $path);
            $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            $pdo->exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
            self::$pdo = $pdo;
        }
        return self::$pdo;
    }

    public static function reset(): void
    {
        self::$pdo = null;
        self::$depth = 0;
        self::$columns = [];
    }

    public static function now(): string
    {
        return date('Y-m-d H:i:s');
    }

    public static function run(string $sql, array $params = []): PDOStatement
    {
        $st = self::pdo()->prepare($sql);
        $st->execute(array_values($params));
        return $st;
    }

    public static function all(string $sql, array $params = []): array
    {
        return self::run($sql, $params)->fetchAll();
    }

    public static function one(string $sql, array $params = []): ?array
    {
        $row = self::run($sql, $params)->fetch();
        return $row === false ? null : $row;
    }

    public static function val(string $sql, array $params = []): mixed
    {
        $row = self::run($sql, $params)->fetch(PDO::FETCH_NUM);
        return $row === false ? null : $row[0];
    }

    public static function exec(string $sql, array $params = []): int
    {
        return self::run($sql, $params)->rowCount();
    }

    private static function hasColumn(string $table, string $col): bool
    {
        if (!isset(self::$columns[$table])) {
            self::$columns[$table] = array_column(self::all("PRAGMA table_info($table)"), 'name');
        }
        return in_array($col, self::$columns[$table], true);
    }

    public static function insert(string $table, array $data): int
    {
        $now = self::now();
        foreach (['created_at', 'updated_at'] as $c) {
            if (!array_key_exists($c, $data) && self::hasColumn($table, $c)) {
                $data[$c] = $now;
            }
        }
        $cols = array_keys($data);
        $sql = sprintf(
            'INSERT INTO %s (%s) VALUES (%s)',
            $table,
            implode(',', $cols),
            implode(',', array_fill(0, count($cols), '?'))
        );
        self::run($sql, $data);
        return (int) self::pdo()->lastInsertId();
    }

    public static function update(string $table, int $id, array $data): void
    {
        if (!$data) {
            return;
        }
        if (!array_key_exists('updated_at', $data) && self::hasColumn($table, 'updated_at')) {
            $data['updated_at'] = self::now();
        }
        $set = implode(',', array_map(fn($c) => "$c = ?", array_keys($data)));
        self::run("UPDATE $table SET $set WHERE id = ?", [...array_values($data), $id]);
    }

    public static function tx(callable $fn): mixed
    {
        $pdo = self::pdo();
        $depth = self::$depth;
        $sp = 'sp_' . $depth;
        $pdo->exec($depth === 0 ? 'BEGIN IMMEDIATE' : "SAVEPOINT $sp");
        self::$depth++;
        try {
            $result = $fn();
            self::$depth--;
            $pdo->exec($depth === 0 ? 'COMMIT' : "RELEASE $sp");
            return $result;
        } catch (\Throwable $e) {
            self::$depth--;
            try {
                $pdo->exec($depth === 0 ? 'ROLLBACK' : "ROLLBACK TO $sp; RELEASE $sp");
            } catch (\Throwable) {
                // connection already rolled back
            }
            throw $e;
        }
    }

    private static int $depth = 0;

    /** Paginate a SELECT. Returns ['data' => rows, 'meta' => [...]] */
    public static function paginate(string $sql, array $params, int $page, int $perPage): array
    {
        $perPage = max(1, min(200, $perPage));
        $page = max(1, $page);
        $total = (int) self::val("SELECT COUNT(*) FROM ($sql)", $params);
        $rows = self::all("$sql LIMIT ? OFFSET ?", [...$params, $perPage, ($page - 1) * $perPage]);
        return [
            'data' => $rows,
            'meta' => [
                'page' => $page,
                'per_page' => $perPage,
                'total' => $total,
                'last_page' => max(1, (int) ceil($total / $perPage)),
            ],
        ];
    }

    public static function likeEscape(string $s): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $s);
    }
}
