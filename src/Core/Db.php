<?php
declare(strict_types=1);

namespace App\Core;

use PDO;
use PDOStatement;

final class Db
{
    private static ?PDO $pdo = null;
    private static array $columns = [];
    private static ?string $driver = null;

    /** 'pgsql' when DATABASE_URL is set (Supabase or any Postgres), otherwise 'sqlite' (APP_DB file). */
    public static function driver(): string
    {
        return self::$driver ??= (trim((string) Config::get('DATABASE_URL', '')) !== '' ? 'pgsql' : 'sqlite');
    }

    public static function isPg(): bool
    {
        return self::driver() === 'pgsql';
    }

    public static function pdo(): PDO
    {
        if (self::$pdo === null) {
            if (self::isPg()) {
                [$dsn, $user, $pass] = self::pgDsn((string) Config::get('DATABASE_URL'));
                $pdo = new PDO($dsn, $user, $pass, [
                    // Supabase's pooler (port 6543, transaction mode) does not support server-side prepared statements.
                    PDO::ATTR_EMULATE_PREPARES => true,
                    PDO::ATTR_TIMEOUT => 10,
                ]);
            } else {
                $path = Config::get('APP_DB', APP_ROOT . '/storage/app.sqlite');
                if (!is_dir(dirname($path))) {
                    mkdir(dirname($path), 0750, true);
                }
                $pdo = new PDO('sqlite:' . $path);
            }
            $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            $pdo->setAttribute(PDO::ATTR_STRINGIFY_FETCHES, false);
            if (!self::isPg()) {
                $pdo->exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
            }
            self::$pdo = $pdo;
        }
        return self::$pdo;
    }

    /** postgres://user:pass@host:port/db?sslmode=require  ->  [dsn, user, pass] */
    public static function pgDsn(string $url): array
    {
        $u = parse_url($url);
        if (!$u || empty($u['host'])) {
            throw new \RuntimeException('DATABASE_URL is not a valid postgres:// URL.');
        }
        parse_str($u['query'] ?? '', $q);
        $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s;sslmode=%s', $u['host'], $u['port'] ?? 5432, ltrim($u['path'] ?? '/postgres', '/') ?: 'postgres', $q['sslmode'] ?? 'prefer');
        return [$dsn, isset($u['user']) ? urldecode($u['user']) : null, isset($u['pass']) ? urldecode($u['pass']) : null];
    }

    /** Aggregate strings: GROUP_CONCAT on SQLite, string_agg on Postgres. */
    public static function concatAgg(string $expr, string $sep = ', '): string
    {
        $sep = str_replace("'", "''", $sep);
        return self::isPg() ? "string_agg($expr, '$sep')" : "GROUP_CONCAT($expr, '$sep')";
    }

    public static function reset(): void
    {
        self::$pdo = null;
        self::$depth = 0;
        self::$columns = [];
        self::$driver = null;
    }

    public static function now(): string
    {
        return date('Y-m-d H:i:s');
    }

    public static function run(string $sql, array $params = []): PDOStatement
    {
        $st = self::pdo()->prepare($sql);
        $i = 0;
        foreach (array_values($params) as $v) {
            $i++;
            if (is_bool($v)) {
                $v = (int) $v;
            }
            $st->bindValue($i, $v, match (true) {
                $v === null => PDO::PARAM_NULL,
                is_int($v) => PDO::PARAM_INT,
                default => PDO::PARAM_STR,
            });
        }
        $st->execute();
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
            self::$columns[$table] = self::isPg()
                ? array_column(self::all('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?', [$table]), 'name')
                : array_column(self::all("PRAGMA table_info($table)"), 'name');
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
        if (self::hasColumn($table, 'id')) {
            return (int) self::run($sql . ' RETURNING id', $data)->fetchColumn();
        }
        self::run($sql, $data);
        return 0;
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
        $pdo->exec($depth === 0 ? (self::isPg() ? 'BEGIN' : 'BEGIN IMMEDIATE') : "SAVEPOINT $sp");
        self::$depth++;
        try {
            $result = $fn();
            self::$depth--;
            $pdo->exec($depth === 0 ? 'COMMIT' : "RELEASE $sp");
            return $result;
        } catch (\Throwable $e) {
            self::$depth--;
            try {
                if ($depth === 0) {
                    $pdo->exec('ROLLBACK');
                } else {
                    $pdo->exec("ROLLBACK TO SAVEPOINT $sp");
                    $pdo->exec("RELEASE SAVEPOINT $sp");
                }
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
        $total = (int) self::val("SELECT COUNT(*) FROM ($sql) AS page_src", $params);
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
