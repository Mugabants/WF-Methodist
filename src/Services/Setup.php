<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Config, Db, Policy};

final class Setup
{
    public const PERMISSIONS = [
        'members.view' => 'View members in scope',
        'members.manage' => 'Create, edit and change status of members',
        'members.import' => 'Import members from CSV',
        'members.export' => 'Export members to CSV',
        'users.manage' => 'Manage login accounts and role assignments',
        'roles.manage' => 'Edit which permissions each role has',
        'org.manage' => 'Manage organisational units and levels',
        'announcements.manage' => 'Create and publish announcements',
        'events.manage' => 'Create and manage events',
        'events.checkin' => 'Record event attendance',
        'finance.view' => 'View financial records in scope',
        'finance.record' => 'Record financial transactions',
        'finance.approve' => 'Approve or reject financial transactions',
        'finance.correct' => 'Raise corrections (reversals) on financial records',
        'finance.publish' => 'Publish financial summaries to members',
        'finance.export' => 'Export financial reports',
        'documents.manage' => 'Upload and manage documents',
        'info.manage' => 'Edit organisation information pages',
        'reports.view' => 'View analytics dashboard',
        'audit.view' => 'View audit logs',
        'prayers.moderate' => 'Moderate prayer requests in scope',
        'content.approve' => 'Approve news, events and documents submitted by members',
    ];

    /** What an elected President (or her Vice-President) can do in her unit: everything except recording money. */
    private const PRESIDENT = [
        'members.view', 'members.manage', 'members.import', 'members.export', 'users.manage', 'org.manage', 'announcements.manage',
        'events.manage', 'events.checkin', 'finance.view', 'finance.approve', 'finance.publish', 'finance.export',
        'documents.manage', 'reports.view', 'prayers.moderate', 'content.approve',
    ];

    private const SECRETARY = [
        'members.view', 'members.manage', 'members.import', 'members.export', 'announcements.manage', 'events.manage',
        'events.checkin', 'documents.manage', 'reports.view',
    ];

    /** Plain-language summary of each built-in role, shown to administrators when they hover over a role. */
    public const ROLE_DESCRIPTIONS = [
        'super_admin' => 'Technical account with full control, including changing what each role is allowed to do. For setup and emergencies.',
        'national_admin' => 'Leads the whole Unit: approves members, money and member submissions, runs news, events and documents, gives out roles and keeps the list of districts, circuits and societies. Does not record money.',
        'provincial_admin' => 'Leads one province and everything in it, with the same rights as a District President. Only needed if your Unit uses provinces.',
        'district_admin' => 'Leads one district and its circuits and societies: approves members, money and member submissions, runs news and events, and gives out roles. Does not record money.',
        'branch_admin' => 'Leads one society: approves members, money and member submissions, runs news and events, and gives out roles. Does not record money.',
        'vice_president' => 'Deputy to the President at her level, with the same rights, so approvals do not wait when the President is away. Does not record money.',
        'secretary' => 'Keeps the register and notices: adds, edits, imports and exports members, and runs news, events, check-in and documents. No access to money or accounts.',
        'treasurer' => 'Records and corrects payments and other finance entries, exports finance reports and can look up members. Cannot approve finance entries.',
        'coordinator' => 'Runs meetings, seminars and projects: events, check-in, news and documents. No access to members, money or accounts.',
        'auditor' => 'Checks the books for a Finance Committee: reads and exports finance records and sees reports. Cannot change anything.',
        'content_approver' => 'Reviews the news, events and documents members submit, and publishes or rejects them. No access to members or finance.',
        'member' => 'Uses the member app: reads news, signs up for events, carries a membership card and submits items for approval.',
    ];

    public static function roles(): array
    {
        $all = array_keys(self::PERMISSIONS);
        return [
            'super_admin' => ['Super Administrator', $all],
            'national_admin' => ['Connexional President', array_values(array_diff($all, ['roles.manage', 'finance.record', 'finance.correct']))],
            'provincial_admin' => ['Provincial President', self::PRESIDENT],
            'district_admin' => ['District President', self::PRESIDENT],
            'branch_admin' => ['Society President', self::PRESIDENT],
            'vice_president' => ['Vice-President', self::PRESIDENT],
            'secretary' => ['Secretary', self::SECRETARY],
            'treasurer' => ['Treasurer', ['members.view', 'finance.view', 'finance.record', 'finance.correct', 'finance.export', 'reports.view']],
            'coordinator' => ['Programme Coordinator', ['events.manage', 'events.checkin', 'announcements.manage', 'documents.manage']],
            'auditor' => ['Auditor', ['finance.view', 'finance.export', 'reports.view']],
            'content_approver' => ['Content approver', ['content.approve']],
            'member' => ['Member', []],
        ];
    }

    public static function migrate(): array
    {
        $pdo = Db::pdo();
        $pdo->exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        $applied = [];
        // Same file names in both folders, so the migrations table means the same thing on either database.
        $dir = Db::isPg() ? APP_ROOT . '/database/pgsql' : APP_ROOT . '/database';
        foreach (glob($dir . '/*.sql') ?: [] as $file) {
            $name = basename($file);
            if (Db::one('SELECT 1 FROM migrations WHERE name = ?', [$name])) {
                continue;
            }
            $pdo->exec((string) file_get_contents($file));
            Db::exec('INSERT INTO migrations(name, applied_at) VALUES (?,?)', [$name, Db::now()]);
            $applied[] = $name;
        }
        return $applied;
    }

    /** System data required for the app to function (idempotent). */
    public static function seedSystem(): void
    {
        Db::tx(function () {
            foreach ([['National', 1], ['Province', 2], ['District', 3], ['Section', 4]] as [$n, $rank]) {
                Db::exec('INSERT INTO org_unit_types(name, level_rank) VALUES (?,?) ON CONFLICT DO NOTHING', [$n, $rank]);
            }
            $added = [];
            foreach (self::PERMISSIONS as $name => $desc) {
                if (Db::exec('INSERT INTO permissions(name, description) VALUES (?,?) ON CONFLICT DO NOTHING', [$name, $desc])) {
                    $added[$name] = true;
                }
            }
            foreach (self::roles() as $slug => [$name, $perms]) {
                Db::exec('INSERT INTO roles(slug, name) VALUES (?,?) ON CONFLICT DO NOTHING', [$slug, $name]);
                Db::exec('UPDATE roles SET description = ? WHERE slug = ?', [self::ROLE_DESCRIPTIONS[$slug] ?? null, $slug]);
                $rid = (int) Db::val('SELECT id FROM roles WHERE slug = ?', [$slug]);
                // New roles get their defaults. Existing roles keep any customisation, but permissions
                // introduced by an upgrade are granted to the roles that have them by default.
                $fresh = !Db::val('SELECT COUNT(*) FROM permission_role WHERE role_id = ?', [$rid]);
                foreach ($perms as $p) {
                    if ($fresh || isset($added[$p])) {
                        Db::exec('INSERT INTO permission_role(role_id, permission_id) SELECT ?, id FROM permissions WHERE name = ? ON CONFLICT DO NOTHING', [$rid, $p]);
                    }
                }
            }
            foreach (['Membership subscription', 'Donation', 'Contribution', 'Fundraising', 'Other income'] as $c) {
                Db::exec("INSERT INTO financial_categories(name, direction) VALUES (?, 'income') ON CONFLICT DO NOTHING", [$c]);
            }
            foreach (['Event costs', 'Administration', 'Travel', 'Outreach and charity', 'Printing and communication', 'Other expense'] as $c) {
                Db::exec("INSERT INTO financial_categories(name, direction) VALUES (?, 'expense') ON CONFLICT DO NOTHING", [$c]);
            }
            foreach (['Constitution', 'Policies', 'Newsletters', 'Publications', 'Forms', 'Other'] as $i => $c) {
                Db::exec('INSERT INTO document_categories(name, sort_order) VALUES (?,?) ON CONFLICT DO NOTHING', [$c, $i]);
            }
            $pages = ['history' => 'Our history', 'vision' => 'Vision', 'mission' => 'Mission', 'objectives' => 'Objectives', 'contact' => 'Contact information'];
            foreach ($pages as $k => $t) {
                Db::exec('INSERT INTO org_info(page_key, title, body, updated_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
                    [$k, $t, 'Content to be supplied by the organisation.', Db::now()]);
            }
            if (!Db::val('SELECT COUNT(*) FROM org_units')) {
                $typeId = (int) Db::val("SELECT id FROM org_unit_types WHERE name = 'National'");
                self::createUnit($typeId, null, 'National Office', 'NAT');
            }
        });
    }

    public static function createUnit(int $typeId, ?int $parentId, string $name, string $code, array $extra = []): int
    {
        $id = Db::insert('org_units', ['type_id' => $typeId, 'parent_id' => $parentId, 'name' => $name, 'code' => strtoupper($code)] + $extra + ['path' => '']);
        $parentPath = $parentId ? (string) Db::val('SELECT path FROM org_units WHERE id = ?', [$parentId]) : '/';
        Db::exec('UPDATE org_units SET path = ? WHERE id = ?', [$parentPath . $id . '/', $id]);
        return $id;
    }

    public static function rootUnitId(): int
    {
        return (int) Db::val('SELECT id FROM org_units WHERE parent_id IS NULL ORDER BY id LIMIT 1');
    }

    public static function createAdmin(string $email, string $name, string $password): int
    {
        $v = \App\Core\Validator::validate(['email' => $email, 'password' => $password, 'name' => $name],
            ['email' => 'required|email', 'password' => 'required|password', 'name' => 'required|string|max:120']);
        if (Db::one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [$v['email']])) {
            throw new ApiException(422, 'A user with that email already exists.');
        }
        return Db::tx(function () use ($v) {
            $uid = Db::insert('users', ['email' => $v['email'], 'full_name' => $v['name'], 'password_hash' => Auth::hash($v['password'])]);
            $role = (int) Db::val("SELECT id FROM roles WHERE slug = 'super_admin'");
            Db::insert('role_assignments', ['user_id' => $uid, 'role_id' => $role, 'org_unit_id' => self::rootUnitId()]);
            $parts = explode(' ', $v['name'], 2);
            Members::createRecord([
                'first_name' => $parts[0], 'last_name' => $parts[1] ?? '-', 'email' => $v['email'],
                'org_unit_id' => self::rootUnitId(), 'status' => 'active',
            ], $uid);
            \App\Core\Audit::log(['id' => $uid], 'setup.admin_created', 'user', $uid);
            return $uid;
        });
    }

    /** Clearly identified DEVELOPMENT data. Refuses to run in production. */
    public static function seedDev(string $password = 'DevPass2026'): array
    {
        if (Config::get('APP_ENV') === 'production') {
            throw new \RuntimeException('Refusing to seed development data in production.');
        }
        $type = fn(string $n) => (int) Db::val('SELECT id FROM org_unit_types WHERE name = ?', [$n]);
        $nat = self::rootUnitId();
        $units = [];
        Db::tx(function () use (&$units, $type, $nat) {
            $tree = [
                ['DEV Province North', 'DVPN', [['DEV District Alpha', 'DVDA', [['DEV Section Grace', 'DVBG'], ['DEV Section Hope', 'DVBH']]], ['DEV District Beta', 'DVDB', [['DEV Section Faith', 'DVBF']]]]],
                ['DEV Province South', 'DVPS', [['DEV District Gamma', 'DVDG', [['DEV Section Joy', 'DVBJ']]]]],
            ];
            $walk = function (array $nodes, int $parent, int $depth) use (&$walk, &$units, $type) {
                foreach ($nodes as $n) {
                    $t = $type(['Province', 'District', 'Section'][$depth]);
                    $id = Db::val('SELECT id FROM org_units WHERE code = ?', [$n[1]]) ?: self::createUnit($t, $parent, $n[0], $n[1]);
                    $units[$n[1]] = (int) $id;
                    if (!empty($n[2])) {
                        $walk($n[2], (int) $id, $depth + 1);
                    }
                }
            };
            $walk($tree, $nat, 0);
        });
        $make = function (string $email, string $first, string $last, string $unitCode, ?string $role, string $status = 'active') use ($units, $password) {
            if (Db::one('SELECT id FROM users WHERE lower(email) = lower(?)', [$email])) {
                return;
            }
            $uid = Db::insert('users', ['email' => $email, 'full_name' => "$first $last", 'password_hash' => Auth::hash($password)]);
            Members::createRecord(['first_name' => $first, 'last_name' => $last, 'email' => $email, 'org_unit_id' => $units[$unitCode], 'status' => $status, 'joined_on' => date('Y-m-d', strtotime('-' . random_int(30, 900) . ' days'))], $uid);
            foreach ([$role, 'member'] as $slug) {
                if ($slug) {
                    Db::insert('role_assignments', ['user_id' => $uid, 'role_id' => Db::val('SELECT id FROM roles WHERE slug = ?', [$slug]), 'org_unit_id' => $units[$unitCode]]);
                }
            }
        };
        $make('dev.national@example.test', 'Nomsa', 'Dube', 'DVPN', null);
        Db::exec('DELETE FROM role_assignments WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower(?))', ['dev.national@example.test']);
        Db::insert('role_assignments', ['user_id' => Db::val("SELECT id FROM users WHERE email = 'dev.national@example.test'"), 'role_id' => Db::val("SELECT id FROM roles WHERE slug = 'national_admin'"), 'org_unit_id' => $nat]);
        $make('dev.provincial@example.test', 'Tendai', 'Moyo', 'DVPN', 'provincial_admin');
        $make('dev.district@example.test', 'Ruth', 'Ncube', 'DVDA', 'district_admin');
        $make('dev.branch@example.test', 'Grace', 'Chikwanha', 'DVBG', 'branch_admin');
        $make('dev.treasurer@example.test', 'Esther', 'Sibanda', 'DVBG', 'treasurer');
        $first = ['Mary', 'Ruth', 'Sarah', 'Naomi', 'Lydia', 'Priscilla', 'Rachel', 'Hannah', 'Dorcas', 'Tabitha', 'Joyce', 'Patience', 'Chipo', 'Rudo', 'Tsitsi'];
        $last = ['Moyo', 'Ncube', 'Dube', 'Sibanda', 'Mutasa', 'Chuma', 'Banda', 'Phiri', 'Gumbo', 'Zulu', 'Mhlanga', 'Ndlovu'];
        mt_srand(2026);
        $codes = ['DVBG', 'DVBH', 'DVBF', 'DVBJ'];
        for ($i = 1; $i <= 28; $i++) {
            $make("dev.member$i@example.test", $first[mt_rand(0, 14)], $last[mt_rand(0, 11)], $codes[$i % 4], null, $i % 9 === 0 ? 'inactive' : ($i % 13 === 0 ? 'pending' : 'active'));
        }
        return ['units' => $units, 'password' => $password];
    }
}
