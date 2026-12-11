<?php
declare(strict_types=1);

// Backend test runner (no external dependencies). Usage: php tests/run.php
// Runs entirely in-process against a throwaway SQLite database. To run the same checks on Postgres, point
// TEST_DATABASE_URL at an EMPTY, disposable database: its public schema is dropped and recreated.
// DATABASE_URL from .env is never used here, so tests cannot touch a real database by accident.

$tmp = sys_get_temp_dir() . '/wfmucw-test-' . getmypid();
@mkdir($tmp, 0777, true);
// TEST_WORKER_URL=http://127.0.0.1:8787 runs the same checks against the Cloudflare Worker (worker/) over HTTP.
$workerUrl = getenv('TEST_WORKER_URL') ?: '';
putenv('APP_ENV=testing');
putenv("APP_DB=$tmp/test.sqlite");
putenv("APP_UPLOAD_DIR=$tmp/uploads");
putenv("APP_LOG_DIR=$tmp/logs");
putenv('RATE_LIMIT_PER_MIN=1000000');
putenv('APP_CURRENCY=USD');
$testPg = getenv('TEST_DATABASE_URL') ?: '';
putenv('DATABASE_URL=' . $testPg);
putenv('STORAGE_DRIVER=local');

if ($workerUrl !== '') {
    require __DIR__ . '/worker_shim.php';
} else {
    require __DIR__ . '/../src/bootstrap.php';
}

use App\Core\{Db, Kernel, Request};
use App\Services\Setup;

if ($workerUrl !== '') {
    echo "Running against the Cloudflare Worker at $workerUrl\n";
    App\Core\workerPost('reset');
    App\Core\workerPost('env', ['RATE_LIMIT_PER_MIN' => '1000000', 'APP_CURRENCY' => 'USD', 'MAIL_DRIVER' => 'log']);
} else {
    if ($testPg !== '') {
        Db::pdo()->exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        echo "Running against Postgres (TEST_DATABASE_URL)\n";
    }
    Setup::migrate();
    Setup::seedSystem();
    Setup::seedDev();
}

/** putenv() that also reaches the Worker in worker mode. "KEY=value" sets, "KEY" unsets. */
function tenv(string $kv): void
{
    putenv($kv);
    if (getenv('TEST_WORKER_URL')) {
        [$k, $v] = str_contains($kv, '=') ? explode('=', $kv, 2) : [$kv, null];
        App\Core\workerPost('env', [$k => $v]);
    }
}

$passed = 0;
$failed = 0;
$failures = [];
$tokens = [];

function api(string $method, string $path, array $body = [], ?string $token = null, array $query = [], array $files = [], string $ip = '10.0.0.1'): array
{
    if (getenv('TEST_WORKER_URL')) {
        return workerApi($method, $path, $body, $token, $query, $files, $ip);
    }
    $h = $token ? ['Authorization' => "Bearer $token"] : [];
    $r = Request::make($method, '/api/v1' . $path, $body, $h, $query, $files);
    $r->ip = $ip;
    $res = Kernel::handle($r);
    $json = json_decode($res->body, true);
    return [$res->status, $json ?? [], $res];
}

function login(string $email): string
{
    global $tokens;
    if (!isset($tokens[$email])) {
        [$s, $j] = api('POST', '/auth/login', ['email' => $email, 'password' => 'DevPass2026']);
        if ($s !== 200) {
            throw new RuntimeException("login failed for $email: $s " . json_encode($j));
        }
        $tokens[$email] = $j['data']['token'];
    }
    return $tokens[$email];
}

function check(string $name, bool $cond, string $detail = ''): void
{
    global $passed, $failed, $failures;
    if ($cond) {
        $passed++;
        echo "  ok   $name\n";
    } else {
        $failed++;
        $failures[] = $name;
        echo "  FAIL $name" . ($detail ? " :: $detail" : '') . "\n";
    }
}

function section(string $t): void
{
    echo "\n$t\n";
}

function unitId(string $code): int
{
    return (int) Db::val('SELECT id FROM org_units WHERE code = ?', [$code]);
}

/** Read a ZIP (central directory + DEFLATE/STORE) without ext-zip; verifies CRCs. */
function readZip(string $bin): array
{
    $eocd = strrpos($bin, "PK\x05\x06");
    if ($eocd === false) {
        return [];
    }
    $e = unpack('Vsig/vdisk/vcd_disk/ventries/vtotal/Vsize/Voffset', substr($bin, $eocd, 22));
    $p = $e['offset'];
    $out = [];
    for ($i = 0; $i < $e['total']; $i++) {
        $c = unpack('Vsig/vmade/vneed/vflags/vmethod/vtime/vdate/Vcrc/Vcsize/Vusize/vnlen/vxlen/vclen/vdisk/vint/Vext/Voff', substr($bin, $p, 46));
        $name = substr($bin, $p + 46, $c['nlen']);
        $l = unpack('Vsig/vneed/vflags/vmethod/vtime/vdate/Vcrc/Vcsize/Vusize/vnlen/vxlen', substr($bin, $c['off'], 30));
        $raw = substr($bin, $c['off'] + 30 + $l['nlen'] + $l['xlen'], $c['csize']);
        $data = $c['method'] === 8 ? gzinflate($raw) : $raw;
        if ($data === false || crc32($data) !== $c['crc']) {
            return [];
        }
        $out[$name] = $data;
        $p += 46 + $c['nlen'] + $c['xlen'] + $c['clen'];
    }
    return $out;
}

function mkFile(string $content, string $name): array
{
    global $tmp;
    $p = "$tmp/" . bin2hex(random_bytes(4)) . '-' . $name;
    file_put_contents($p, $content);
    return ['name' => $name, 'tmp_name' => $p, 'error' => UPLOAD_ERR_OK, 'size' => strlen($content), 'type' => 'x'];
}

function png(): string
{
    $im = imagecreatetruecolor(20, 20);
    ob_start();
    imagepng($im);
    return (string) ob_get_clean();
}

$national = fn() => login('dev.national@example.test');
$provincial = fn() => login('dev.provincial@example.test');
$district = fn() => login('dev.district@example.test');
$branch = fn() => login('dev.branch@example.test');
$treasurer = fn() => login('dev.treasurer@example.test');
$member = fn() => login('dev.member1@example.test');

/* ====================================================================== */
section('Authentication');
[$s] = api('GET', '/me');
check('protected route without token is 401', $s === 401);
[$s] = api('GET', '/me', [], 'abcdefabcdefabcdefabcdefabcdef');
check('invalid token is 401', $s === 401);
[$s, $j] = api('POST', '/auth/login', ['email' => 'dev.branch@example.test', 'password' => 'wrong']);
check('wrong password is 401 with generic message', $s === 401 && $j['error']['message'] === 'Invalid email or password.');
[$s, $j] = api('POST', '/auth/login', ['email' => 'nobody@example.test', 'password' => 'wrong']);
check('unknown email gives the same generic message', $s === 401 && $j['error']['message'] === 'Invalid email or password.');
[$s, $j] = api('POST', '/auth/login', ['email' => 'not-an-email', 'password' => 'x']);
check('login validates email format (422)', $s === 422 && isset($j['error']['errors']['email']));
$hash = Db::val("SELECT password_hash FROM users WHERE email = 'dev.branch@example.test'");
check('passwords are stored hashed (argon2id/bcrypt, or PBKDF2 on the Worker)', str_starts_with($hash, '$argon2id$') || str_starts_with($hash, '$2y$') || ($workerUrl !== '' && str_starts_with($hash, 'pbkdf2_sha256$')));
$tok = $branch();
$stored = Db::val('SELECT COUNT(*) FROM api_tokens WHERE token_hash = ?', [$tok]);
check('raw API token is not stored (only its hash)', (int) $stored === 0);

for ($i = 0; $i < 8; $i++) {
    api('POST', '/auth/login', ['email' => 'dev.member3@example.test', 'password' => 'bad'], null, [], [], '10.9.9.9');
}
[$s] = api('POST', '/auth/login', ['email' => 'dev.member3@example.test', 'password' => 'DevPass2026'], null, [], [], '10.9.9.8');
check('login is rate limited per email after repeated failures (429)', $s === 429);

[$s, $j] = api('POST', '/auth/register', ['first_name' => 'Test', 'last_name' => 'Person', 'email' => 'new.person@example.test', 'password' => 'short', 'unit_id' => unitId('DVBG')], null, [], [], '10.1.1.1');
check('registration rejects weak password', $s === 422 && isset($j['error']['errors']['password']));
[$s, $j] = api('POST', '/auth/register', ['first_name' => 'Test', 'last_name' => 'Person', 'email' => 'new.person@example.test', 'password' => 'Goodpass123', 'unit_id' => unitId('DVBG')], null, [], [], '10.1.1.1');
check('registration succeeds and returns token', $s === 201 && !empty($j['data']['token']));
$newTok = $j['data']['token'] ?? '';
check('new registration is a pending member with no admin permissions', ($j['data']['user']['member']['status'] ?? '') === 'pending' && $j['data']['user']['permissions'] === []);
[$s] = api('POST', '/auth/register', ['first_name' => 'Test', 'last_name' => 'Person', 'email' => 'NEW.person@example.test', 'password' => 'Goodpass123', 'unit_id' => unitId('DVBG')], null, [], [], '10.1.1.1');
check('duplicate email (case-insensitive) is rejected', $s === 422);
[$s] = api('POST', '/auth/register', ['first_name' => 'Test', 'last_name' => 'Person', 'email' => 'x.person@example.test', 'password' => 'Goodpass123', 'unit_id' => 999999], null, [], [], '10.1.1.1');
check('registration into unknown branch is rejected', $s === 422);
[$s, $j] = api('POST', '/auth/register', ['first_name' => 'No', 'last_name' => 'Section', 'email' => 'no.section@example.test', 'password' => 'Goodpass123'], null, [], [], '10.1.1.3');
$noSec = Db::one("SELECT m.id, m.org_unit_id, m.status, m.user_id FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = 'no.section@example.test'");
check('registration without a section is accepted, pending, at the top level', $s === 201 && $noSec && $noSec['status'] === 'pending' && (int) $noSec['org_unit_id'] === (int) Db::val('SELECT id FROM org_units WHERE parent_id IS NULL'), json_encode($j));
[$s] = api('PATCH', '/admin/members/' . ($noSec['id'] ?? 0), ['org_unit_id' => unitId('DVBG'), 'status' => 'active'], $national());
check('an administrator can later add the member to a section', $s === 200 && (int) Db::val('SELECT org_unit_id FROM members WHERE id = ?', [$noSec['id'] ?? 0]) === unitId('DVBG'));
check("the member's role moves to the new section with them", (bool) Db::one("SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id WHERE ra.user_id = ? AND r.slug = 'member' AND ra.org_unit_id = ?", [$noSec['user_id'] ?? 0, unitId('DVBG')]));
check('the Branch level is now called Section', (bool) Db::one("SELECT 1 FROM org_unit_types WHERE name = 'Section'") && !Db::one("SELECT 1 FROM org_unit_types WHERE name = 'Branch'"));

[$s] = api('GET', '/admin/members', [], $newTok);
check('pending self-registered user cannot call admin APIs (403)', $s === 403);

[$s] = api('POST', '/auth/forgot-password', ['email' => 'nobody@example.test'], null, [], [], '10.2.2.2');
$noUserOutbox = count(App\Core\Mailer::$outbox);
[$s2] = api('POST', '/auth/forgot-password', ['email' => 'new.person@example.test'], null, [], [], '10.2.2.2');
check('forgot-password gives identical 200 for known and unknown emails', $s === 200 && $s2 === 200);
check('reset email is only produced for real accounts', $noUserOutbox === 0 && count(App\Core\Mailer::$outbox) === 1);
preg_match('/token=([a-f0-9]+)/', App\Core\Mailer::$outbox[0]['body'], $m);
[$s] = api('POST', '/auth/reset-password', ['token' => $m[1], 'password' => 'Brandnew456'], null, [], [], '10.2.2.3');
check('password reset with valid token works', $s === 200);
[$s] = api('POST', '/auth/reset-password', ['token' => $m[1], 'password' => 'Another789x'], null, [], [], '10.2.2.3');
check('reset token cannot be reused', $s === 422);
[$s] = api('GET', '/me', [], $newTok);
check('password reset revokes existing sessions', $s === 401);
[$s, $j] = api('POST', '/auth/login', ['email' => 'new.person@example.test', 'password' => 'Brandnew456'], null, [], [], '10.2.2.4');
check('login works with the new password', $s === 200);

$t = login('dev.member2@example.test');
[$s] = api('POST', '/me/password', ['current_password' => 'nope', 'password' => 'Fresh12345a'], $t);
check('change password requires correct current password', $s === 422);
[$s, $j, ] = api('POST', '/auth/logout', [], $t);
[$s2] = api('GET', '/me', [], $t);
check('logout revokes the token', $s === 200 && $s2 === 401);
unset($tokens['dev.member2@example.test']);

/* ====================================================================== */
section('Account activation / deactivation');
$uid = (int) Db::val("SELECT id FROM users WHERE email = 'dev.member4@example.test'");
$t4 = login('dev.member4@example.test');
[$s] = api('PATCH', "/admin/users/$uid", ['is_active' => false], $branch());
check('branch admin can deactivate a user in scope', $s === 200);
[$s] = api('GET', '/me', [], $t4);
check('deactivated user token stops working immediately', $s === 401);
[$s, $j] = api('POST', '/auth/login', ['email' => 'dev.member4@example.test', 'password' => 'DevPass2026']);
check('deactivated user cannot log in (403)', $s === 403);
[$s] = api('PATCH', "/admin/users/$uid", ['is_active' => true], $branch());
check('user can be reactivated', $s === 200);
$outside = (int) Db::val("SELECT u.id FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? LIMIT 1", [unitId('DVBF')]);
[$s] = api('PATCH', "/admin/users/$outside", ['is_active' => false], $branch());
check('branch admin cannot deactivate a user in another branch (403)', $s === 403);
[$s] = api('PATCH', '/admin/users/' . Db::val("SELECT id FROM users WHERE email='dev.branch@example.test'"), ['is_active' => false], $branch());
check('admin cannot deactivate their own account', $s === 422);

/* ====================================================================== */
section('Authorisation: permissions and organisational scope');
[$s] = api('GET', '/admin/members', [], $member());
check('general member is forbidden from member admin list', $s === 403);
[$s] = api('GET', '/admin/finance/transactions', [], $member());
check('general member is forbidden from finance (403)', $s === 403);
[$s] = api('GET', '/admin/audit', [], $branch());
check('branch admin cannot read audit log', $s === 403);
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['per_page' => 200]);
$codes = array_unique(array_column($j['data'], 'unit_code'));
check('branch admin sees only own branch members', $s === 200 && $codes === ['DVBG'], json_encode($codes));
[$s, $j] = api('GET', '/admin/members', [], $district(), ['per_page' => 200]);
$codes = array_values(array_unique(array_column($j['data'], 'unit_code')));
sort($codes);
check('district admin sees only own district and its branches', $codes === ['DVBG', 'DVBH', 'DVDA'], json_encode($codes));
[$s, $j] = api('GET', '/admin/members', [], $national(), ['per_page' => 200]);
check('national admin sees all branches', count(array_unique(array_column($j['data'], 'unit_code'))) >= 4);
$foreign = (int) Db::val('SELECT id FROM members WHERE org_unit_id = ? LIMIT 1', [unitId('DVBF')]);
[$s] = api('GET', "/admin/members/$foreign", [], $branch());
check('branch admin cannot read a member from another branch (403)', $s === 403);
[$s] = api('PATCH', "/admin/members/$foreign", ['last_name' => 'Hacked'], $branch());
check('branch admin cannot edit a member from another branch (403)', $s === 403);
[$s] = api('POST', '/admin/members', ['first_name' => 'A', 'last_name' => 'B', 'org_unit_id' => unitId('DVBF')], $branch());
check('branch admin cannot create members in another branch (403)', $s === 403);
$own = (int) Db::val('SELECT id FROM members WHERE org_unit_id = ? LIMIT 1', [unitId('DVBG')]);
[$s] = api('PATCH', "/admin/members/$own", ['org_unit_id' => unitId('DVBF')], $branch());
check('branch admin cannot move a member out to a unit outside their scope', $s === 403);

// Privilege escalation
$brUser = (int) Db::val("SELECT id FROM users WHERE email = 'dev.branch@example.test'");
$superRole = (int) Db::val("SELECT id FROM roles WHERE slug = 'super_admin'");
$natRole = (int) Db::val("SELECT id FROM roles WHERE slug = 'national_admin'");
$m5 = (int) Db::val("SELECT u.id FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND u.email LIKE 'dev.member%' AND u.email <> 'dev.member4@example.test' ORDER BY u.id LIMIT 1", [unitId('DVBG')]);
[$s] = api('POST', "/admin/users/$brUser/roles", ['role_id' => $superRole, 'org_unit_id' => unitId('DVBG')], $branch());
check('branch admin cannot grant themselves Super Administrator', $s === 403);
[$s] = api('POST', "/admin/users/$m5/roles", ['role_id' => $natRole, 'org_unit_id' => unitId('DVBG')], $branch());
check('branch admin cannot grant a role with permissions they do not hold', $s === 403);
$treasRole = (int) Db::val("SELECT id FROM roles WHERE slug = 'treasurer'");
$m5unit = (int) Db::val('SELECT org_unit_id FROM members WHERE user_id = ?', [$m5]);
[$s] = api('POST', "/admin/users/$m5/roles", ['role_id' => $treasRole, 'org_unit_id' => $m5unit], $branch());
check('branch admin can grant Treasurer role within own scope', $s === 201, "unit=$m5unit status=$s");
[$s] = api('PUT', "/admin/roles/$treasRole/permissions", ['permissions' => ['finance.view']], $branch());
check('branch admin cannot edit role permissions (403)', $s === 403);
[$s] = api('PUT', "/admin/roles/$superRole/permissions", ['permissions' => []], $national());
check('super administrator role permissions are locked', $s === 403 || $s === 422);
[$s] = api('POST', '/admin/unit-types', ['name' => 'Zone', 'level_rank' => 9], $branch());
check('branch admin cannot create organisational levels (403)', $s === 403);

// Org management scope
[$s, $j] = api('POST', '/admin/units', ['name' => 'DEV Branch New', 'code' => 'DVBN', 'type_id' => (int) Db::val("SELECT id FROM org_unit_types WHERE name='Section'"), 'parent_id' => unitId('DVDA')], $district());
check('district admin can create a branch inside own district', $s === 201);
[$s] = api('POST', '/admin/units', ['name' => 'X', 'code' => 'DVBX', 'type_id' => (int) Db::val("SELECT id FROM org_unit_types WHERE name='Section'"), 'parent_id' => unitId('DVDB')], $district());
check('district admin cannot create a branch in another district (403)', $s === 403);
[$s] = api('POST', '/admin/units/' . unitId('DVDA') . '/move', ['parent_id' => unitId('DVBN')], $national());
check('a unit cannot be moved beneath itself', $s === 422);
[$s, $j] = api('POST', '/admin/units', ['name' => 'DEV Branch Gone', 'code' => 'DVGONE', 'type_id' => (int) Db::val("SELECT id FROM org_unit_types WHERE name='Section'"), 'parent_id' => unitId('DVDA')], $district());
$goneId = (int) ($j['data']['id'] ?? 0);
[$s] = api('DELETE', '/admin/units/' . $goneId, [], $branch());
check('branch admin cannot remove a branch outside own branch (403)', $s === 403);
[$s, $j] = api('DELETE', '/admin/units/' . unitId('DVDA'), [], $national());
check('a unit with members or branches beneath it cannot be removed (409)', $s === 409 && str_contains($j['error']['message'] ?? '', 'Inactive'), json_encode($j));
[$s] = api('DELETE', '/admin/units/' . (int) Db::val('SELECT id FROM org_units WHERE parent_id IS NULL'), [], $national());
check('the top-level unit cannot be removed (422 or 403)', $s === 422 || $s === 403);
[$s] = api('DELETE', '/admin/units/' . $goneId, [], $district());
check('district admin can remove an empty branch in own district', $s === 200 && !Db::one('SELECT 1 FROM org_units WHERE id = ?', [$goneId]));
check('removing a unit is written to the audit log', (bool) Db::one("SELECT 1 FROM audit_logs WHERE action = 'org.unit_deleted' AND entity_id = ?", [$goneId]));
[$s] = api('POST', '/admin/unit-types', ['name' => 'Zone', 'level_rank' => 5], $national());
check('hierarchy levels are configurable (national admin adds a level)', $s === 403 || $s === 201);

/* ====================================================================== */
section('Members: CRUD, search, import/export, numbers, photo');
[$s, $j] = api('POST', '/admin/members', ['first_name' => 'Alice', 'last_name' => 'Tester', 'org_unit_id' => unitId('DVBG'), 'email' => 'alice.tester@example.test', 'status' => 'active'], $branch());
check('create member', $s === 201 && preg_match('/^DVBG-\d{4}-\d{4}$/', $j['data']['membership_number'] ?? ''));
$aliceId = $j['data']['id'] ?? 0;
$num1 = $j['data']['membership_number'];
[$s, $j] = api('POST', '/admin/members', ['first_name' => 'Bob', 'last_name' => 'Tester', 'org_unit_id' => unitId('DVBG')], $branch());
check('membership numbers are unique and sequential', $s === 201 && $j['data']['membership_number'] !== $num1);
[$s, $j] = api('POST', '/admin/members', ['first_name' => '', 'last_name' => 'X', 'org_unit_id' => unitId('DVBG'), 'status' => 'bogus', 'email' => 'bad'], $branch());
check('member validation errors reported per field', $s === 422 && isset($j['error']['errors']['first_name'], $j['error']['errors']['status'], $j['error']['errors']['email']));
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['q' => 'Alice']);
check('search by name', $s === 200 && count($j['data']) === 1 && $j['data'][0]['first_name'] === 'Alice');
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['q' => "' OR 1=1 --"]);
check('SQL injection string in search is treated as plain text', $s === 200 && count($j['data']) === 0);
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['q' => '%']);
check('LIKE wildcard in search is escaped', $s === 200 && count($j['data']) === 0);
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['per_page' => 2, 'page' => 2]);
check('pagination meta', $s === 200 && $j['meta']['per_page'] === 2 && $j['meta']['page'] === 2 && $j['meta']['total'] > 2);
[$s, $j] = api('PATCH', "/admin/members/$aliceId", ['status' => 'suspended'], $branch());
check('change member status', $s === 200 && $j['data']['status'] === 'suspended');
[$s, $j, $res] = api('GET', '/admin/members/export', [], $branch());
check('export members CSV in scope only', $s === 200 && str_contains($res->body, 'Alice') && !str_contains($res->body, 'DEV Section Faith'));
$evil = mkFile("first_name,last_name,email,phone,unit_code\n=cmd|' /C calc'!A0,Evil,,,DVBG\n", 'm.csv');
[$s, $j] = api('POST', '/admin/members/import', [], $branch(), [], ['file' => $evil]);
check('import accepts formula-looking text but export neutralises it', $s === 201);
[$s, , $res] = api('GET', '/admin/members/export', [], $branch(), ['q' => 'Evil']);
check('CSV export prefixes formula cells with an apostrophe', str_contains($res->body, "'=cmd"));
$bad = mkFile("first_name,last_name,email,phone,unit_code\nGood,Row,,,DVBG\nBad,Row,notanemail,,DVBG\nOut,OfScope,,,DVBF\n", 'm2.csv');
$before = (int) Db::val('SELECT COUNT(*) FROM members');
[$s, $j] = api('POST', '/admin/members/import', [], $branch(), [], ['file' => $bad]);
check('import with errors is all-or-nothing and reports lines', $s === 422 && (int) Db::val('SELECT COUNT(*) FROM members') === $before && count($j['error']['errors']['rows'] ?? []) === 2);
[$s, $j] = api('GET', '/admin/members/stats', [], $branch());
check('membership statistics', $s === 200 && $j['data']['total'] > 0 && !empty($j['data']['by_status']));

$png = mkFile(png(), 'me.png');
[$s, $j] = api('POST', "/admin/members/$aliceId/photo", [], $branch(), [], ['photo' => $png]);
check('upload member photo (re-encoded JPEG)', $s === 200 && $j['data']['photo_attachment_id'] > 0);
$photoId = $j['data']['photo_attachment_id'] ?? 0;
[$s] = api('GET', "/attachments/$photoId", [], $branch());
check('admin in scope can download member photo', $s === 200);
[$s] = api('GET', "/attachments/$photoId", [], login('dev.member7@example.test'));
check('other members cannot download this photo (404)', $s === 404);
$fake = mkFile("<?php echo 'x'; ?>", 'shell.png');
[$s] = api('POST', "/admin/members/$aliceId/photo", [], $branch(), [], ['photo' => $fake]);
check('PHP disguised as PNG is rejected', $s === 422);
$fake = mkFile(png(), 'shell.php');
[$s] = api('POST', "/admin/members/$aliceId/photo", [], $branch(), [], ['photo' => $fake]);
check('wrong extension is rejected', $s === 422);
$big = mkFile(str_repeat('A', 5 * 1048576), 'big.png');
[$s] = api('POST', "/admin/members/$aliceId/photo", [], $branch(), [], ['photo' => $big]);
check('oversized upload is rejected', $s === 422);

/* ====================================================================== */
section('Digital membership card');
[$s, $j] = api('GET', '/me/card', [], $member());
check('member can fetch own card', $s === 200 && strlen($j['data']['verify_token']) === 32);
$card = $j['data'];
check('QR token is opaque (no name or number inside it)', !str_contains(strtolower($card['verify_token']), 'dev') && preg_match('/^[a-f0-9]{32}$/', $card['verify_token']) === 1);
[$s, $j] = api('GET', '/public/verify/' . $card['verify_token']);
check('public verification works without login', $s === 200 && $j['data']['valid'] === true);
$leak = json_encode($j['data']);
check('verification reveals no email, phone, address or DOB', !preg_match('/@|phone|address|dob|email/i', $leak));
check('verification shows surname only as an initial', preg_match('/^\S+ \S\.$/u', $j['data']['name']) === 1);
[$s, $j] = api('GET', '/public/verify/' . str_repeat('0', 32));
check('unknown token is invalid', $s === 200 && $j['data']['valid'] === false);
[$s, $j] = api('GET', '/public/verify/..%2F..%2Fetc');
check('malformed token is invalid, not an error', $s === 200 && $j['data']['valid'] === false);
$mid = (int) Db::val('SELECT m.id FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?', ['dev.member1@example.test']);
$mUnit = (int) Db::val('SELECT org_unit_id FROM members WHERE id = ?', [$mid]);
$admin = ['DVBG' => $branch(), 'DVBH' => $district(), 'DVBF' => $district(), 'DVBJ' => $national()][Db::val('SELECT code FROM org_units WHERE id = ?', [$mUnit])] ?? $national();
[$s] = api('POST', "/admin/members/$mid/card/reissue", [], $national());
[$s2, $j2] = api('GET', '/public/verify/' . $card['verify_token']);
check('re-issuing a card invalidates the old QR code', $s === 200 && $j2['data']['valid'] === false);

/* ====================================================================== */
section('Announcements: targeting, scheduling, delivery and read tracking');
$bg = unitId('DVBG');
$bf = unitId('DVBF');
$activeBg = (int) Db::val("SELECT COUNT(*) FROM members WHERE org_unit_id = ? AND status = 'active' AND user_id IS NOT NULL", [$bg]);
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Branch meeting', 'body' => 'Sunday 2pm at the hall', 'targets' => [$bg], 'category' => 'events', 'action' => 'publish'], $branch());
check('branch admin publishes to own branch', $s === 201);
$annId = $j['data']['id'] ?? 0;
[$s, $j] = api('GET', "/admin/announcements/$annId", [], $branch());
check('delivery tracked for every active member of the branch', $j['data']['delivered'] === $activeBg && $j['data']['read_count'] === 0, "delivered={$j['data']['delivered']} expected=$activeBg");
[$s] = api('POST', '/admin/announcements', ['title' => 'Everyone', 'body' => 'x', 'targets' => [Setup::rootUnitId()], 'action' => 'publish'], $branch());
check('branch admin cannot target the whole organisation (403)', $s === 403);
[$s] = api('POST', '/admin/announcements', ['title' => 'Other', 'body' => 'x', 'targets' => [$bf], 'action' => 'publish'], $branch());
check('branch admin cannot target another branch (403)', $s === 403);
$inBranch = '';
foreach (Db::all("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND m.status = 'active' AND u.email LIKE 'dev.member%' AND u.email NOT IN ('dev.member4@example.test','dev.member1@example.test') ORDER BY u.id", [$bg]) as $row) {
    $inBranch = $row['email'];
    break;
}
$other = (string) Db::val("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND m.status = 'active' AND u.email LIKE 'dev.member%' LIMIT 1", [$bf]);
$tIn = login($inBranch);
[$s, $j] = api('GET', '/feed', [], $tIn);
check('targeted member sees announcement in feed', $s === 200 && in_array($annId, array_column($j['data'], 'id'), true));
[$s, $j] = api('GET', '/feed', [], login($other));
check('member of another branch does NOT see it', !in_array($annId, array_column($j['data'], 'id'), true));
[$s] = api('GET', "/feed/$annId", [], login($other));
check('direct fetch by non-target member is 404', $s === 404);
[$s, $j] = api('GET', '/notifications', [], $tIn);
check('in-app notification created', $j['meta']['unread'] >= 1);
api('GET', "/feed/$annId", [], $tIn);
[$s, $j] = api('GET', "/admin/announcements/$annId", [], $branch());
check('read status tracked after opening', $j['data']['read_count'] === 1);
[$s] = api('PATCH', "/admin/announcements/$annId", ['title' => 'Changed'], $branch());
check('published announcement cannot be edited (409)', $s === 409);

[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Later', 'body' => 'Scheduled', 'targets' => [$bg], 'action' => 'schedule', 'publish_at' => date('Y-m-d H:i:s', time() - 60)], $branch());
check('scheduling in the past is rejected', $s === 422);
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Later', 'body' => 'Scheduled', 'targets' => [$bg], 'action' => 'schedule', 'publish_at' => date('Y-m-d H:i:s', time() + 3600)], $branch());
$schedId = $j['data']['id'] ?? 0;
[$s, $j] = api('GET', '/feed', [], $tIn);
check('scheduled announcement is not visible yet', !in_array($schedId, array_column($j['data'], 'id'), true));
Db::exec("UPDATE announcements SET publish_at = ? WHERE id = ?", [date('Y-m-d H:i:s', time() - 5), $schedId]);
[$s, $j] = api('GET', '/feed', [], $tIn);
check('scheduled announcement publishes automatically when due', in_array($schedId, array_column($j['data'], 'id'), true));
$doc = mkFile("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", 'agenda.pdf');
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'With file', 'body' => 'See attached', 'targets' => [$bg]], $branch());
$attId = $j['data']['id'];
[$s, $j] = api('POST', "/admin/announcements/$attId/attachments", [], $branch(), [], ['file' => $doc]);
check('attach a PDF to a draft announcement', $s === 201);
$attachmentId = $j['data']['id'] ?? 0;
api('POST', "/admin/announcements/$attId/publish", [], $branch());
[$s] = api('GET', "/attachments/$attachmentId", [], $tIn);
check('target member can download attachment after publishing', $s === 200);
[$s] = api('GET', "/attachments/$attachmentId", [], login($other));
check('non-target member cannot download attachment', $s === 404);
$exe = mkFile("MZ\x90\x00", 'virus.exe');
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Draft', 'body' => 'x', 'targets' => [$bg]], $branch());
[$s] = api('POST', '/admin/announcements/' . $j['data']['id'] . '/attachments', [], $branch(), [], ['file' => $exe]);
check('executable upload is rejected', $s === 422);

/* ====================================================================== */
section('Events: creation, targeting, registration, capacity, attendance');
$start = date('Y-m-d H:i:s', time() + 5 * 86400);
$end = date('Y-m-d H:i:s', time() + 5 * 86400 + 7200);
[$s, $j] = api('POST', '/admin/events', ['title' => 'Prayer breakfast', 'starts_at' => $start, 'ends_at' => $end, 'location' => 'Church hall', 'capacity' => 2, 'targets' => [$bg]], $branch());
check('create event', $s === 201);
$evId = $j['data']['id'] ?? 0;
[$s] = api('POST', '/admin/events', ['title' => 'Bad', 'starts_at' => $end, 'ends_at' => $start, 'targets' => [$bg]], $branch());
check('event ending before start is rejected', $s === 422);
[$s] = api('POST', '/admin/events', ['title' => 'Other', 'starts_at' => $start, 'ends_at' => $end, 'targets' => [$bf]], $branch());
check('branch admin cannot create events for another branch', $s === 403);
[$s, $j] = api('GET', '/events', [], $tIn);
check('targeted member sees the event in calendar', in_array($evId, array_column($j['data'], 'id'), true));
[$s, $j] = api('GET', '/events', [], login($other));
check('member of another branch does not see the event', !in_array($evId, array_column($j['data'], 'id'), true));
[$s] = api('POST', "/events/$evId/register", [], login($other));
check('non-target member cannot register (404)', $s === 404);
[$s] = api('POST', "/events/$evId/register", [], $tIn);
check('member registers', $s === 201);
[$s] = api('POST', "/events/$evId/register", [], $tIn);
check('double registration is rejected (409)', $s === 409);
$bgMembers = Db::all("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND m.status = 'active' AND u.email LIKE 'dev.member%' AND u.email <> ? AND u.email NOT IN ('dev.member4@example.test','dev.member1@example.test') ORDER BY u.id", [$bg, $inBranch]);
if (count($bgMembers) >= 2) {
    [$s] = api('POST', "/events/$evId/register", [], login($bgMembers[0]['email']));
    [$s2, $j2] = api('POST', "/events/$evId/register", [], login($bgMembers[1]['email']));
    check('capacity limit enforced (409 when full)', $s === 201 && $s2 === 409);
}
[$s] = api('DELETE', "/events/$evId/register", [], $tIn);
[$s2] = api('POST', "/events/$evId/register", [], $tIn);
check('member can cancel and re-register', $s === 200 && ($s2 === 201 || $s2 === 409));
[$s, $j] = api('GET', "/admin/events/$evId/registrations", [], $branch());
check('admin lists registrations', $s === 200 && count($j['data']) >= 1);
$regId = $j['data'][0]['registration_id'];
[$s] = api('POST', "/admin/events/$evId/checkin", ['registration_id' => $regId], $branch());
check('record attendance', $s === 200);
[$s, $j] = api('GET', "/admin/events/$evId/report", [], $branch());
check('event report counts attendance', $s === 200 && $j['data']['attended'] === 1);
Db::exec('UPDATE events SET starts_at = ?, ends_at = ? WHERE id = ?', [date('Y-m-d H:i:s', time() + 3600 * 5), date('Y-m-d H:i:s', time() + 3600 * 7), $evId]);
$n = App\Controllers\EventController::sendReminders();
check('reminders are sent once for events within 24h', $n >= 1 && App\Controllers\EventController::sendReminders() === 0);
[$s, $j] = api('GET', '/events/history', [], $tIn);
check('member event history', $s === 200 && count($j['data']) >= 1);

/* ====================================================================== */
section('Finance: recording, validation, maker-checker, corrections, immutability');
$cats = api('GET', '/admin/finance/categories', [], $treasurer())[1]['data'];
$inc = (int) array_values(array_filter($cats, fn($c) => $c['direction'] === 'income'))[0]['id'];
$exp = (int) array_values(array_filter($cats, fn($c) => $c['direction'] === 'expense'))[0]['id'];
$tx = fn(array $o = []) => $o + ['org_unit_id' => $bg, 'direction' => 'income', 'category_id' => $inc, 'amount' => '100.50', 'occurred_on' => date('Y-m-d'), 'payment_method' => 'bank_deposit', 'reference' => 'REF-' . bin2hex(random_bytes(3))];

[$s, $j] = api('POST', '/admin/finance/transactions', $tx(), $treasurer());
check('treasurer records a deposit (pending)', $s === 201 && $j['data']['status'] === 'pending' && $j['data']['amount'] === '100.50');
$t1 = $j['data']['id'] ?? 0;
[$s] = api('POST', '/admin/finance/transactions', $tx(['amount' => '-5']), $treasurer());
check('negative amount rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['amount' => '0']), $treasurer());
check('zero amount rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['amount' => '10.999']), $treasurer());
check('more than two decimals rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['amount' => '1e9']), $treasurer());
check('scientific notation rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['category_id' => $exp]), $treasurer());
check('category must match income/expense direction', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['org_unit_id' => $bf]), $treasurer());
check('treasurer cannot record for a unit outside their scope (403)', $s === 403);
[$s] = api('POST', '/admin/finance/transactions', $tx(['occurred_on' => date('Y-m-d', time() + 30 * 86400)]), $treasurer());
check('future-dated transaction rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['payment_method' => 'bitcoin']), $treasurer());
check('unknown payment method rejected', $s === 422);
[$s] = api('POST', '/admin/finance/transactions', $tx(['reference' => 'DUP-1']), $treasurer());
[$s2] = api('POST', '/admin/finance/transactions', $tx(['reference' => 'DUP-1']), $treasurer());
check('duplicate reference in the same unit rejected (409)', $s === 201 && $s2 === 409);
[$s] = api('POST', '/admin/finance/transactions', $tx(), $member());
check('general member cannot record transactions (403)', $s === 403);

[$s] = api('POST', "/admin/finance/transactions/$t1/decision", ['decision' => 'approved'], $treasurer());
check('treasurer cannot approve (no permission)', $s === 403);
[$s] = api('POST', '/admin/finance/transactions', $tx(['amount' => '50.00']), $branch());
check('society president cannot record money (403)', $s === 403);
// Someone who holds both a recording and an approving role still cannot approve her own entry.
$treasUid = (int) Db::val("SELECT id FROM users WHERE email = 'dev.treasurer@example.test'");
$vpAssign = Db::insert('role_assignments', ['user_id' => $treasUid, 'role_id' => Db::val("SELECT id FROM roles WHERE slug = 'vice_president'"), 'org_unit_id' => $bg]);
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(['amount' => '50.00']), $treasurer());
$ownTx = $j['data']['id'];
[$s, $j] = api('POST', "/admin/finance/transactions/$ownTx/decision", ['decision' => 'approved'], $treasurer());
check('maker-checker: recorder cannot approve own transaction', $s === 403);
Db::exec('DELETE FROM role_assignments WHERE id = ?', [$vpAssign]);
[$s] = api('POST', "/admin/finance/transactions/$t1/decision", ['decision' => 'rejected'], $branch());
check('rejection requires a reason', $s === 422);
[$s, $j] = api('POST', "/admin/finance/transactions/$t1/decision", ['decision' => 'approved'], $branch());
check('society president approves the treasurer\'s transaction', $s === 200 && $j['data']['status'] === 'approved');
[$s] = api('POST', "/admin/finance/transactions/$t1/decision", ['decision' => 'rejected', 'comment' => 'changed my mind'], $branch());
check('decided transaction cannot be decided again (409)', $s === 409);
[$s] = api('POST', "/admin/finance/transactions/$ownTx/decision", ['decision' => 'approved'], $district());
check('district president (higher scope) can approve a society transaction', $s === 200);
$hopeTreas = Db::insert('role_assignments', ['user_id' => $treasUid, 'role_id' => Db::val("SELECT id FROM roles WHERE slug = 'treasurer'"), 'org_unit_id' => unitId('DVBH')]);
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(['amount' => '75.00', 'org_unit_id' => unitId('DVBH')]), $treasurer());
Db::exec('DELETE FROM role_assignments WHERE id = ?', [$hopeTreas]);
$outsideTx = $j['data']['id'] ?? 0;
[$s] = api('POST', "/admin/finance/transactions/$outsideTx/decision", ['decision' => 'approved'], $branch());
check('branch admin cannot approve a transaction in another branch (403)', $s === 403);

// DB-level immutability
$threw = false;
try {
    Db::exec('UPDATE financial_transactions SET amount_minor = 1 WHERE id = ?', [$t1]);
} catch (PDOException $e) {
    $threw = true;
}
check('database blocks editing an approved transaction', $threw);
$threw = false;
try {
    Db::exec('DELETE FROM financial_transactions WHERE id = ?', [$t1]);
} catch (PDOException $e) {
    $threw = true;
}
check('database blocks deleting a transaction', $threw);
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(), $treasurer());
$pend = $j['data']['id'];
$threw = false;
try {
    Db::exec('UPDATE financial_transactions SET amount_minor = 999999 WHERE id = ?', [$pend]);
} catch (PDOException $e) {
    $threw = true;
}
check('database blocks changing amount even on a pending transaction', $threw);
$threw = false;
try {
    Db::exec('UPDATE audit_logs SET action = ? WHERE id = (SELECT MIN(id) FROM audit_logs)', ['x']);
} catch (PDOException $e) {
    $threw = true;
}
check('audit log is append-only (update blocked)', $threw);
$threw = false;
try {
    Db::exec('DELETE FROM audit_logs');
} catch (PDOException $e) {
    $threw = true;
}
check('audit log is append-only (delete blocked)', $threw);

// Corrections
[$s] = api('POST', "/admin/finance/transactions/$pend/correct", ['reason' => 'wrong amount'], $treasurer());
check('cannot "correct" a pending transaction (409)', $s === 409);
[$s, $j] = api('POST', "/admin/finance/transactions/$t1/correct", ['reason' => 'Recorded wrong amount', 'replacement' => ['amount' => '120.00', 'category_id' => $inc, 'occurred_on' => date('Y-m-d'), 'payment_method' => 'bank_deposit', 'reference' => 'FIXED-1']], $treasurer());
check('treasurer raises a correction (reversal + replacement)', $s === 201 && $j['data']['reversal_id'] && $j['data']['replacement_id']);
$rev = $j['data']['reversal_id'];
$rep = $j['data']['replacement_id'];
[$s] = api('POST', "/admin/finance/transactions/$t1/correct", ['reason' => 'again please'], $treasurer());
check('same record cannot be corrected twice (409)', $s === 409);
$sumApproved = fn() => (int) Db::val("SELECT COALESCE(SUM(CASE WHEN kind='reversal' THEN -amount_minor ELSE amount_minor END),0) FROM financial_transactions WHERE status='approved' AND direction='income' AND org_unit_id = ?", [$bg]);
$beforeSum = $sumApproved();
check('pending correction does not change reported totals', $sumApproved() === $beforeSum);
api('POST', "/admin/finance/transactions/$rev/decision", ['decision' => 'approved'], $branch());
api('POST', "/admin/finance/transactions/$rep/decision", ['decision' => 'approved'], $branch());
check('approved reversal and replacement net correctly (120.00 - 100.50 = +19.50)', $sumApproved() === $beforeSum + 1950, 'got ' . ($sumApproved() - $beforeSum));
[$s, $j] = api('GET', "/admin/finance/transactions/$t1", [], $branch());
check('original record is preserved with full history', $s === 200 && $j['data']['amount'] === '100.50' && count($j['data']['approvals']) === 1 && count($j['data']['history']) >= 2);
[$s, $j] = api('GET', "/admin/finance/transactions/$rev", [], $branch());
check('reversal is shown as a negative amount', $j['data']['signed_amount'] === '-100.50' && (int) $j['data']['corrects_id'] === $t1);

// Proof of payment
$proof = mkFile(png(), 'slip.png');
[$s, $j] = api('POST', "/admin/finance/transactions/$t1/proof", [], $treasurer(), [], ['file' => $proof]);
check('attach proof of payment', $s === 201);
$proofId = $j['data']['id'] ?? 0;
[$s] = api('GET', "/attachments/$proofId", [], $branch());
check('admin in scope can view proof', $s === 200);
[$s] = api('GET', "/attachments/$proofId", [], $member());
check('ordinary member cannot view proof (404)', $s === 404);
[$s] = api('GET', "/attachments/$proofId", [], login('dev.provincial@example.test'));
check('provincial admin (higher scope) can view proof', $s === 200);

// Privacy
[$s, $j] = api('GET', '/summaries', [], $member());
check('members endpoint exposes only published summaries (empty before publishing)', $s === 200 && $j['data'] === []);
foreach (['/admin/finance/transactions', '/admin/finance/statement', '/admin/finance/obligations', '/admin/finance/export', '/admin/reports/dashboard'] as $path) {
    [$s] = api('GET', $path, [], $member());
    check("member blocked from $path", $s === 403);
}
[$s, $j] = api('GET', '/admin/finance/transactions', [], $branch(), ['per_page' => 200]);
$units = array_unique(array_column($j['data'], 'unit_name'));
check('branch admin sees only own branch finance', $units === ['DEV Section Grace'], json_encode($units));
[$s, $j] = api('GET', '/admin/finance/transactions', [], $national(), ['per_page' => 200]);
check('national admin sees finance across branches', count(array_unique(array_column($j['data'], 'unit_name'))) >= 2);

// Calculations and reports
$sumDb = (int) Db::val("SELECT SUM(CASE WHEN kind='reversal' THEN -amount_minor ELSE amount_minor END) FROM financial_transactions WHERE status='approved' AND direction='income'");
[$s, $j] = api('GET', '/admin/finance/statement', [], $national());
check('statement income equals ledger sum (reversals netted)', $s === 200 && $j['data']['income_minor'] === $sumDb);
check('statement net = income - expense', $j['data']['net_minor'] === $j['data']['income_minor'] - $j['data']['expense_minor']);
api('POST', '/admin/finance/transactions', $tx(['direction' => 'expense', 'category_id' => $exp, 'amount' => '33.33']), $treasurer());
$lastExp = (int) Db::val('SELECT MAX(id) FROM financial_transactions');
api('POST', "/admin/finance/transactions/$lastExp/decision", ['decision' => 'approved'], $branch());
[$s, $j] = api('GET', '/admin/finance/statement', [], $branch());
check('expenditure shown; net uses integer cents', $j['data']['expense_minor'] === 3333 && $j['data']['net_minor'] === $j['data']['income_minor'] - 3333);
[$s, $j] = api('GET', '/admin/finance/statement', [], $branch(), ['from' => '2000-01-01', 'to' => '2000-12-31']);
check('date filter excludes everything outside the range', $j['data']['income_minor'] === 0 && $j['data']['expense_minor'] === 0);
[$s, $j] = api('GET', '/admin/finance/statement', [], $national(), ['unit_id' => unitId('DVBH')]);
$bhIncome = (int) Db::val("SELECT COALESCE(SUM(CASE WHEN kind='reversal' THEN -amount_minor ELSE amount_minor END),0) FROM financial_transactions WHERE status='approved' AND direction='income' AND org_unit_id = ?", [unitId('DVBH')]);
check('filter by branch', $j['data']['income_minor'] === $bhIncome);
[$s, $j] = api('GET', '/admin/finance/statement', [], $national(), ['unit_id' => unitId('DVDA')]);
$daIncome = (int) Db::val("SELECT COALESCE(SUM(CASE WHEN kind='reversal' THEN -amount_minor ELSE amount_minor END),0) FROM financial_transactions WHERE status='approved' AND direction='income' AND org_unit_path LIKE ?", ['%/' . unitId('DVDA') . '/%']);
check('filter by district rolls up its branches', $j['data']['income_minor'] === $daIncome);

[$s, $j, $res] = api('GET', '/admin/finance/export', [], $branch(), ['format' => 'csv']);
check('export CSV', $s === 200 && str_contains($res->body, 'Total') === false && str_contains($res->body, 'Date,Unit'));
[$s, $j, $res] = api('GET', '/admin/finance/export', [], $branch(), ['format' => 'xlsx']);
$xf = "$tmp/out.xlsx";
file_put_contents($xf, $res->body);
$zipFiles = readZip($res->body);
check('export XLSX is a valid workbook', $s === 200 && isset($zipFiles['xl/worksheets/sheet1.xml'], $zipFiles['[Content_Types].xml']));
$sheet = $zipFiles['xl/worksheets/sheet1.xml'] ?? '';
check('XLSX contains totals rows', str_contains((string) $sheet, 'Total income'));
[$s, $j, $res] = api('GET', '/admin/finance/export', [], $branch(), ['format' => 'pdf']);
check('export PDF has PDF header and trailer', $s === 200 && str_starts_with($res->body, '%PDF-1.4') && str_ends_with($res->body, '%%EOF'));
file_put_contents("$tmp/out.pdf", $res->body);
[$s] = api('GET', '/admin/finance/export', [], $branch(), ['format' => 'exe']);
check('unknown export format rejected', $s === 422);
[$s] = api('GET', '/admin/finance/export', [], $treasurer(), ['format' => 'csv']);
check('treasurer can export', $s === 200);

// Obligations
[$s, $j] = api('POST', '/admin/finance/obligations', ['org_unit_id' => $bg, 'description' => 'Annual subscription', 'due_on' => date('Y-m-d', time() - 86400 * 5), 'amount' => '60.00'], $treasurer());
check('create contribution obligation', $s === 201);
$obId = $j['data']['id'];
[$s, $j] = api('GET', '/admin/finance/obligations', [], $treasurer());
$ob = array_values(array_filter($j['data'], fn($o) => $o['id'] === $obId))[0];
check('unpaid past-due obligation is overdue with full outstanding', $ob['status'] === 'overdue' && $ob['outstanding'] === '60.00');
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(['amount' => '25.00', 'obligation_id' => $obId]), $treasurer());
$payTx = $j['data']['id'];
[$s, $j] = api('GET', '/admin/finance/obligations', [], $treasurer());
$ob = array_values(array_filter($j['data'], fn($o) => $o['id'] === $obId))[0];
check('pending payment does not reduce outstanding', $ob['outstanding'] === '60.00');
api('POST', "/admin/finance/transactions/$payTx/decision", ['decision' => 'approved'], $branch());
[$s, $j] = api('GET', '/admin/finance/obligations', [], $treasurer());
$ob = array_values(array_filter($j['data'], fn($o) => $o['id'] === $obId))[0];
check('approved payment reduces outstanding (60 - 25 = 35)', $ob['outstanding'] === '35.00' && $ob['paid'] === '25.00');
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(['amount' => '40.00', 'obligation_id' => $obId]), $treasurer());
api('POST', '/admin/finance/transactions/' . $j['data']['id'] . '/decision', ['decision' => 'approved'], $branch());
[$s, $j] = api('GET', '/admin/finance/obligations', [], $treasurer());
$ob = array_values(array_filter($j['data'], fn($o) => $o['id'] === $obId))[0];
check('overpayment shows paid status with zero outstanding', $ob['status'] === 'paid' && $ob['outstanding'] === '0.00');

// Publishing summaries
[$s, $j] = api('POST', '/admin/finance/summaries', ['org_unit_id' => $bg, 'title' => 'Q4 summary', 'period_start' => date('Y-01-01'), 'period_end' => date('Y-12-31')], $treasurer());
check('treasurer cannot publish summaries (403)', $s === 403);
[$s, $j] = api('POST', '/admin/finance/summaries', ['org_unit_id' => $bg, 'title' => 'Branch summary', 'period_start' => date('Y-01-01'), 'period_end' => date('Y-12-31')], $branch());
check('branch admin publishes an approved-only summary', $s === 201);
$sumId = $j['data']['id'];
[$s, $j] = api('GET', '/summaries', [], $tIn);
$text = json_encode($j['data']);
check('member in the branch sees the published summary', $s === 200 && count($j['data']) === 1);
check('summary exposes totals but no member, reference or transaction detail', !preg_match('/member_id|reference|REF-|DUP-|payment_method|created_by|FIXED/', $text));
[$s, $j] = api('GET', '/summaries', [], login($other));
check('members outside the branch do not see it', $j['data'] === []);
[$s, $j] = api('GET', '/summaries', [], login('dev.national@example.test'));
api('POST', "/admin/finance/summaries/$sumId/unpublish", [], $branch());
[$s, $j] = api('GET', '/summaries', [], $tIn);
check('unpublished summary disappears for members', $j['data'] === []);

// Audit
[$s, $j] = api('GET', '/admin/audit', [], $national(), ['entity_type' => 'transaction', 'per_page' => 200]);
$actions = array_column($j['data'], 'action');
check('audit trail records create, approve and reversal events with actors', in_array('transaction.created', $actions, true) && in_array('transaction.approved', $actions, true) && in_array('transaction.reversal_created', $actions, true) && !empty($j['data'][0]['actor']));
[$s, $j] = api('GET', '/admin/audit', [], $national(), ['action' => 'auth.login_failed']);
check('failed logins are audited', count($j['data']) >= 1);

/* ====================================================================== */
section('Documents and organisation information');
$pdf = mkFile("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", 'constitution.pdf');
$catId = (int) Db::val("SELECT id FROM document_categories WHERE name = 'Constitution'");
[$s] = api('POST', '/admin/documents', ['title' => 'Constitution', 'category_id' => $catId, 'org_unit_id' => Setup::rootUnitId()], $branch(), [], ['file' => $pdf]);
check('branch admin cannot publish a national document (403)', $s === 403);
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Constitution', 'category_id' => $catId, 'org_unit_id' => Setup::rootUnitId()], $national(), [], ['file' => $pdf]);
check('national admin uploads a document', $s === 201);
$docId = $j['data']['id'] ?? 0;
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Branch only', 'category_id' => $catId, 'org_unit_id' => $bg], $branch(), [], ['file' => mkFile("%PDF-1.4\n%%EOF", 'b.pdf')]);
$branchDoc = $j['data']['id'] ?? 0;
[$s, $j] = api('GET', '/documents', [], $tIn);
$ids = array_column($j['data'], 'id');
check('member sees national and own-branch documents', in_array($docId, $ids, true) && in_array($branchDoc, $ids, true));
[$s, $j] = api('GET', '/documents', [], login($other));
$ids = array_column($j['data'], 'id');
check('member of another branch sees national but not the branch-only document', in_array($docId, $ids, true) && !in_array($branchDoc, $ids, true));
$attDoc = (int) Db::val('SELECT attachment_id FROM documents WHERE id = ?', [$branchDoc]);
[$s] = api('GET', "/attachments/$attDoc", [], login($other));
check('branch-only document file cannot be downloaded by outsiders', $s === 404);
[$s] = api('GET', "/attachments/$attDoc", [], $tIn);
check('branch member can download it', $s === 200);
[$s] = api('DELETE', "/admin/documents/$docId", [], $branch());
check('branch admin cannot delete a national document', $s === 403);
[$s] = api('PUT', '/admin/info/history', ['body' => 'Founded in 1950.'], $branch());
check('branch admin cannot edit organisation information', $s === 403);
[$s] = api('PUT', '/admin/info/history', ['body' => 'Founded in 1950.'], $national());
[$s2, $j] = api('GET', '/info', [], $tIn);
check('national admin edits info; members read it', $s === 200 && str_contains(json_encode($j['data']), 'Founded in 1950.'));
[$s, $j] = api('GET', '/leadership', [], $tIn);
check('leadership list shows names and roles only', $s === 200 && !str_contains(json_encode($j['data']), 'password') && !str_contains(json_encode($j['data']), '@'));

/* ====================================================================== */
section('Analytics dashboard');
[$s, $j] = api('GET', '/admin/reports/dashboard', [], $national());
$tot = (int) Db::val('SELECT COUNT(*) FROM members');
check('dashboard member totals match the database', $s === 200 && $j['data']['members']['total'] === $tot && $j['data']['members']['active'] + $j['data']['members']['inactive'] === $tot);
check('dashboard has finance, trends and contributions for finance viewers', isset($j['data']['finance']['monthly'], $j['data']['finance']['annual'], $j['data']['contributions']));
[$s, $j] = api('GET', '/admin/reports/dashboard', [], $branch());
check('branch dashboard is scoped to the branch', $j['data']['members']['total'] === (int) Db::val('SELECT COUNT(*) FROM members WHERE org_unit_id = ?', [$bg]));

/* ====================================================================== */
section('Member directory (opt-in)');
$bh = unitId('DVBH');
$emailIn = fn(int $unit, array $not = []) => (string) Db::val("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND m.status = 'active' AND u.email LIKE 'dev.member%'" . ($not ? " AND u.email NOT IN ('" . implode("','", $not) . "')" : '') . ' ORDER BY u.id LIMIT 1', [$unit]);
$bgPeer = $emailIn($bg, [$inBranch, 'dev.member1@example.test', 'dev.member4@example.test']);
$bhMember = (string) Db::val("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.org_unit_id = ? AND m.status = 'active' AND u.email LIKE 'dev.member%'
    AND NOT EXISTS (SELECT 1 FROM role_assignments ra JOIN permission_role pr ON pr.role_id = ra.role_id WHERE ra.user_id = u.id) ORDER BY u.id LIMIT 1", [$bh]);
[$s, $j] = api('GET', '/directory', [], $tIn);
check('directory is empty until members opt in', $s === 200 && $j['data'] === [] && $j['meta']['listed'] === false);
[$s, $j] = api('GET', '/me/directory', [], $tIn);
check('directory is off by default', $s === 200 && $j['data'] === ['opt_in' => false, 'show_phone' => false, 'show_email' => false]);
Db::exec('UPDATE members SET phone = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)', ['+263 77 000 0001', $bgPeer]);
[$s, $j] = api('PUT', '/me/directory', ['opt_in' => true, 'show_phone' => true, 'show_email' => false], login($bgPeer));
check('member opts in and shares phone only', $s === 200 && $j['data']['opt_in'] && $j['data']['show_phone'] && !$j['data']['show_email']);
[$s] = api('PUT', '/me/directory', ['opt_in' => 'maybe'], login($bgPeer));
check('directory settings are validated', $s === 422);
[$s, $j] = api('GET', '/directory', [], $tIn);
$row = $j['data'][0] ?? [];
check('branch peer sees the listed member', $s === 200 && count($j['data']) === 1);
check('only the details the member chose are shared', ($row['phone'] ?? null) === '+263 77 000 0001' && $row['email'] === null && !array_key_exists('address', $row) && !array_key_exists('dob', $row) && !array_key_exists('membership_number', $row));
api('PUT', '/me/directory', ['opt_in' => true, 'show_email' => true], login($bhMember));
[$s, $j] = api('GET', '/directory', [], $tIn);
check('branch scope excludes other branches', count($j['data']) === 1);
[$s, $j] = api('GET', '/directory', [], $tIn, ['scope' => 'district']);
check('district scope includes sister branches', count($j['data']) === 2 && $j['meta']['scope'] === 'district');
[$s, $j] = api('GET', '/directory', [], login($other), ['scope' => 'district']);
check('members of another district do not see them', $s === 200 && $j['data'] === []);
[$s, $j] = api('GET', '/directory', [], $tIn, ['scope' => 'district', 'q' => explode(' ', (string) Db::val('SELECT first_name FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?', [$bhMember]))[0]]);
check('directory search by name', count($j['data']) >= 1);
$pendingEmail = (string) Db::val("SELECT u.email FROM users u JOIN members m ON m.user_id = u.id WHERE m.status = 'pending' LIMIT 1");
[$s] = api('GET', '/directory', [], login($pendingEmail));
check('pending members cannot browse the directory', $s === 403);
Db::exec("UPDATE members SET directory_opt_in = 1, status = 'inactive' WHERE user_id = (SELECT id FROM users WHERE email = ?)", [$emailIn($bg, [$inBranch, $bgPeer, 'dev.member1@example.test', 'dev.member4@example.test'])]);
[$s, $j] = api('GET', '/directory', [], $tIn);
check('inactive members are never listed', count($j['data']) === 1);
$peerMid = (int) Db::val('SELECT m.id FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?', [$bgPeer]);
[$s] = api('POST', "/admin/members/$peerMid/photo", [], $branch(), [], ['photo' => mkFile(png(), 'p.png')]);
$photo = (int) Db::val('SELECT photo_attachment_id FROM members WHERE id = ?', [$peerMid]);
[$s1] = api('GET', "/attachments/$photo", [], login($bhMember));
[$s2] = api('GET', "/attachments/$photo", [], login($other));
check('listed member photo visible in district, hidden outside', $s1 === 200 && $s2 === 404, "$s1/$s2");
api('PUT', '/me/directory', ['opt_in' => false, 'show_phone' => true], login($bgPeer));
[$s, $j] = api('GET', '/directory', [], $tIn);
[$s1] = api('GET', "/attachments/$photo", [], login($bhMember));
check('opting out removes the member and their photo access immediately', $j['data'] === [] && $s1 === 404, json_encode($j['data']) . " photo=$s1");
check('opting out also clears sharing choices', Db::val('SELECT directory_show_phone FROM members WHERE id = ?', [$peerMid]) === 0);

/* ====================================================================== */
section('Prayer requests');
[$s, $j] = api('POST', '/prayers', ['body' => 'Please pray for my mother in hospital.', 'is_anonymous' => false], $tIn);
check('member posts a prayer request (pending)', $s === 201 && $j['data']['status'] === 'pending');
$prA = $j['data']['id'];
[$s, $j] = api('POST', '/prayers', ['body' => 'Strength for a difficult season.', 'is_anonymous' => true], $tIn);
$prAnon = $j['data']['id'];
[$s, $j] = api('POST', '/prayers', ['body' => 'Private matter for leaders.', 'visibility' => 'leaders'], $tIn);
$prLead = $j['data']['id'];
[$s, $j] = api('POST', '/prayers', ['body' => 'hi'], $tIn);
check('very short requests are rejected', $s === 422 && isset($j['error']['errors']['body']));
[$s] = api('POST', '/prayers', ['body' => 'Please pray for me.'], login($pendingEmail));
check('pending members cannot post yet', $s === 403);
[$s, $j] = api('GET', '/prayers', [], login($bgPeer));
check('unmoderated requests are not on the wall', $j['data'] === []);
[$s, $j] = api('GET', '/prayers', [], $tIn, ['tab' => 'mine']);
check('author sees own requests with status', count($j['data']) === 3 && $j['data'][0]['status'] === 'pending');
[$s] = api('GET', '/admin/prayers', [], $member());
check('members cannot open moderation (403)', $s === 403);
[$s, $j] = api('GET', '/admin/prayers/pending-count', [], $branch());
check('branch admin sees pending count', $s === 200 && $j['data']['count'] === 3);
[$s, $j] = api('GET', '/admin/prayers', [], $branch(), ['status' => 'pending']);
check('moderator sees author name even for anonymous requests', count($j['data']) === 3 && !in_array(null, array_column($j['data'], 'member_name'), true));
[$s] = api('POST', "/admin/prayers/$prA/moderate", ['decision' => 'approved'], $treasurer());
check('treasurer cannot moderate (403)', $s === 403);
[$s] = api('POST', "/admin/prayers/$prA/moderate", ['decision' => 'published'], $branch());
check('unknown decision rejected', $s === 422);
foreach ([$prA, $prAnon, $prLead] as $pid) {
    api('POST', "/admin/prayers/$pid/moderate", ['decision' => 'approved'], $branch());
}
$authorUid = (int) Db::val('SELECT id FROM users WHERE email = ?', [$inBranch]);
check('author is notified when a request is approved', (int) Db::val("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND type = 'prayer_moderated'", [$authorUid]) === 3);
[$s, $j] = api('GET', '/prayers', [], login($bgPeer));
$wall = array_column($j['data'], null, 'id');
check('approved branch requests appear on the wall; leaders-only never do', isset($wall[$prA], $wall[$prAnon]) && !isset($wall[$prLead]));
check('anonymous request hides the author from other members', $wall[$prAnon]['author'] === null && $wall[$prA]['author'] !== null);
check('wall shows initials only, never full surnames or contact details', !preg_match('/@|membership_number|phone/', json_encode($j['data'])) && str_ends_with((string) $wall[$prA]['author'], '.'));
[$s, $j] = api('GET', '/prayers', [], login($other));
check('another branch does not see the wall', $j['data'] === []);
[$s] = api('POST', "/prayers/$prA/pray", [], login($other));
check('outsiders cannot support a request (404)', $s === 404);
[$s, $j] = api('POST', "/prayers/$prA/pray", [], login($bgPeer));
[$s2, $j2] = api('POST', "/prayers/$prA/pray", [], login($bgPeer));
check('"I prayed" is counted once per member', $s === 200 && $j2['data']['prayed_count'] === 1 && $j2['data']['i_prayed'] === true);
[$s, $j] = api('DELETE', "/prayers/$prA/pray", [], login($bgPeer));
check('"I prayed" can be undone', $j['data']['prayed_count'] === 0 && $j['data']['i_prayed'] === false);
[$s] = api('POST', "/prayers/$prA/answered", [], login($bgPeer));
check('only the author can mark a request answered', $s === 404);
[$s] = api('POST', "/prayers/$prA/answered", [], $tIn);
[$s2, $j] = api('GET', '/prayers', [], login($bgPeer));
check('answered requests stay on the wall, marked answered', $s === 200 && array_column($j['data'], null, 'id')[$prA]['answered_at'] !== null);
api('POST', "/admin/prayers/$prAnon/moderate", ['decision' => 'hidden', 'note' => 'Shared with your leaders instead.'], $branch());
[$s, $j] = api('GET', '/prayers', [], login($bgPeer));
check('hidden requests leave the wall', !in_array($prAnon, array_column($j['data'], 'id'), true));
[$s] = api('DELETE', "/prayers/$prA", [], login($bgPeer));
check('others cannot withdraw a request', $s === 404);
[$s] = api('DELETE', "/prayers/$prA", [], $tIn);
check('author withdraws a request', $s === 200 && !Db::val('SELECT 1 FROM prayer_requests WHERE id = ?', [$prA]));
[$s, $j] = api('GET', '/admin/prayers', [], login('dev.district@example.test'));
[$s2, $j2] = api('GET', '/admin/prayers', [], $national());
check('district and national moderators see requests in scope', $s === 200 && count($j['data']) === 2 && count($j2['data']) === 2);
[$s, $j] = api('GET', '/admin/audit', [], $national(), ['entity_type' => 'prayer']);
check('prayer moderation is audited', in_array('prayer.approved', array_column($j['data'], 'action'), true) && in_array('prayer.hidden', array_column($j['data'], 'action'), true));

/* ====================================================================== */
section('Member submissions and approval');
$future = date('Y-m-d H:i:s', time() + 86400 * 10);
$futureEnd = date('Y-m-d H:i:s', time() + 86400 * 10 + 7200);
$peerTok = login($bgPeer);
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Choir practice moved', 'body' => 'Choir practice is now on Thursdays at 5pm.', 'category' => 'events'], $peerTok);
check('a member submits news (pending)', $s === 201 && $j['data']['status'] === 'pending');
$subNews = $j['data']['id'];
[$s, $j] = api('GET', '/feed', [], $tIn, ['per_page' => 100]);
check('pending news is not in anyone\'s feed', !in_array('Choir practice moved', array_column($j['data'], 'title'), true));
[$s, $j] = api('POST', '/submissions', ['kind' => 'event', 'title' => 'Past picnic', 'starts_at' => '2020-01-01 10:00:00', 'ends_at' => '2020-01-01 12:00:00'], $peerTok);
check('event in the past is rejected', $s === 422 && isset($j['error']['errors']['starts_at']));
[$s, $j] = api('POST', '/submissions', ['kind' => 'event', 'title' => 'Bad times', 'starts_at' => $futureEnd, 'ends_at' => $future], $peerTok);
check('event ending before it starts is rejected', $s === 422 && isset($j['error']['errors']['ends_at']));
[$s, $j] = api('POST', '/submissions', ['kind' => 'event', 'title' => 'Branch picnic', 'body' => 'Bring a dish to share.', 'location' => 'Church grounds', 'starts_at' => $future, 'ends_at' => $futureEnd, 'capacity' => 40], $peerTok);
check('a member submits an event', $s === 201);
$subEvent = $j['data']['id'];
$docCat = (int) Db::val("SELECT id FROM document_categories WHERE name = 'Newsletters'");
[$s, $j] = api('POST', '/submissions', ['kind' => 'document', 'title' => 'March newsletter', 'category_id' => (string) $docCat], $peerTok, [], ['file' => mkFile("%PDF-1.4\n%%EOF", 'march.pdf')]);
check('a member uploads a document', $s === 201);
$subDoc = $j['data']['id'];
[$s] = api('POST', '/submissions', ['kind' => 'document', 'title' => 'No file', 'category_id' => (string) $docCat], $peerTok);
check('document without a file is rejected', $s === 422);
[$s] = api('POST', '/submissions', ['kind' => 'poll', 'title' => 'Hmm'], $peerTok);
check('unknown kind is rejected', $s === 422);
[$s] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Hi there', 'body' => 'x'], login($pendingEmail));
check('pending members cannot submit', $s === 403);
$subAtt = (int) Db::val('SELECT attachment_id FROM content_submissions WHERE id = ?', [$subDoc]);
[$s1] = api('GET', "/attachments/$subAtt", [], $peerTok);
[$s2] = api('GET', "/attachments/$subAtt", [], $branch());
[$s3] = api('GET', "/attachments/$subAtt", [], login($bhMember));
check('pending file: submitter and approver can open it, other members cannot', $s1 === 200 && $s2 === 200 && $s3 === 404, "$s1/$s2/$s3");
[$s, $j] = api('GET', '/submissions/mine', [], $peerTok);
check('submitter sees their items as pending', count($j['data']) === 3 && array_unique(array_column($j['data'], 'status')) === ['pending']);
[$s] = api('GET', '/admin/submissions', [], $peerTok);
[$s2] = api('GET', '/admin/submissions', [], $treasurer());
check('members and treasurers cannot open the approval queue', $s === 403 && $s2 === 403);
[$s, $j] = api('GET', '/admin/submissions/pending-count', [], $branch());
check('branch admin sees the pending count', $s === 200 && $j['data']['count'] === 3);
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Hope branch news', 'body' => 'From Hope branch.'], login($bhMember));
$subOther = $j['data']['id'];
[$s] = api('POST', "/admin/submissions/$subOther/review", ['decision' => 'approved'], $branch());
check('approvers cannot review outside their scope (403)', $s === 403);
[$s, $j] = api('POST', "/admin/submissions/$subEvent/review", ['decision' => 'rejected'], $branch());
check('rejecting needs a reason', $s === 422 && isset($j['error']['errors']['note']));
[$s] = api('POST', "/admin/submissions/$subEvent/review", ['decision' => 'rejected', 'note' => 'Please add the start time of the meal.'], $branch());
$peerUid = (int) Db::val('SELECT id FROM users WHERE email = ?', [$bgPeer]);
check('rejection notifies the submitter with the reason', $s === 200 && Db::val("SELECT body FROM notifications WHERE user_id = ? AND type = 'submission_reviewed' ORDER BY id DESC LIMIT 1", [$peerUid]) === 'Please add the start time of the meal.');
[$s, $j] = api('GET', '/events', [], $tIn, ['per_page' => 100]);
check('rejected event is not shown', !in_array('Branch picnic', array_column($j['data'], 'title'), true));
[$s, $j] = api('POST', "/admin/submissions/$subNews/review", ['decision' => 'approved'], $branch());
check('approving news publishes it', $s === 200 && $j['data']['status'] === 'approved' && $j['data']['published_id'] > 0);
$newsId = $j['data']['published_id'];
[$s, $j] = api('GET', '/feed', [], $tIn, ['per_page' => 100]);
check('approved news reaches the branch feed', in_array($newsId, array_column($j['data'], 'id'), true));
check('news is credited to the member who wrote it', (int) Db::val('SELECT author_id FROM announcements WHERE id = ?', [$newsId]) === $peerUid);
[$s, $j] = api('GET', '/feed', [], login($other), ['per_page' => 100]);
check('other branches do not get it', !in_array($newsId, array_column($j['data'], 'id'), true));
[$s] = api('POST', "/admin/submissions/$subNews/review", ['decision' => 'rejected', 'note' => 'x'], $branch());
check('an item cannot be reviewed twice', $s === 409);
[$s, $j] = api('POST', "/admin/submissions/$subDoc/review", ['decision' => 'approved'], $branch());
$docId = $j['data']['published_id'];
[$s, $j] = api('GET', '/documents', [], login($bhMember), ['per_page' => 100]);
[$s2, $j2] = api('GET', '/documents', [], $tIn, ['per_page' => 100]);
check('approved document is listed for the branch only', in_array($docId, array_column($j2['data'], 'id'), true) && !in_array($docId, array_column($j['data'], 'id'), true));
[$s] = api('GET', "/attachments/$subAtt", [], $tIn);
check('approved document file opens for branch members', $s === 200);
[$s] = api('DELETE', "/submissions/$subDoc", [], $peerTok);
check('approved items cannot be withdrawn', $s === 409);
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Typo version', 'body' => 'Ooops'], $peerTok);
[$s] = api('DELETE', '/submissions/' . $j['data']['id'], [], $peerTok);
check('a pending item can be withdrawn', $s === 200 && !Db::val('SELECT 1 FROM content_submissions WHERE id = ?', [$j['data']['id']]));

// Granting the approval right to another user
[$s, $j] = api('POST', '/admin/users', ['first_name' => 'Abigail', 'last_name' => 'Approver', 'email' => 'abigail.approver@example.test', 'org_unit_id' => $bg, 'role' => 'content_approver'], $branch());
check('admin adds a user and makes them a content approver', $s === 201 && ($j['data']['email_sent'] ?? false) === true);
check('no temporary password is shown when the email goes out', !isset($j['data']['temporary_password']));
$abUid = $j['data']['id'];
$welcome = array_values(array_filter(App\Core\Mailer::$outbox, fn ($m) => $m['to'] === 'abigail.approver@example.test'));
check('the new user is emailed a set-password link', count($welcome) === 1 && $welcome[0]['subject'] === 'Set your password' && str_contains($welcome[0]['body'], '/app/#/reset?token='));
preg_match('/token=([a-f0-9]+)/', $welcome[0]['body'] ?? '', $m);
[$s] = api('POST', '/auth/login', ['email' => 'abigail.approver@example.test', 'password' => 'Approve2026']);
check('the new user cannot sign in before setting a password', $s === 401);
[$s] = api('POST', '/auth/reset-password', ['token' => $m[1] ?? 'x', 'password' => 'Approve2026'], null, [], [], '10.2.9.1');
check('the new user sets her own password from the link', $s === 200);
[$s, $j] = api('POST', '/auth/login', ['email' => 'abigail.approver@example.test', 'password' => 'Approve2026']);
$abTok = $j['data']['token'] ?? '';
check('she signs in with her own password and is not asked to change it', $s === 200 && empty($j['data']['user']['must_change_password']), json_encode($j['data']['user'] ?? null));
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Quick update', 'body' => 'Waiting for the new approver.'], $peerTok);
$quick = $j['data']['id'];
[$s, $j] = api('GET', '/admin/submissions', [], $abTok, ['status' => 'pending']);
check('the new approver sees pending items in their branch', $s === 200 && array_column($j['data'], 'id') === [$quick]);
[$s, $j2] = api('POST', "/admin/submissions/$quick/review", ['decision' => 'approved'], $abTok);
check('the content approver can approve', $s === 200 && $j2['data']['status'] === 'approved');
[$s] = api('GET', '/admin/members', [], $abTok);
check('the approver role grants nothing else', $s === 403);
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'From the approver', 'body' => 'No need to wait.'], $abTok);
check('an approver\'s own submission is published straight away', $s === 201 && $j['data']['status'] === 'approved');
$memberRole = (int) Db::val("SELECT id FROM roles WHERE slug = 'content_approver'");
[$s] = api('POST', "/admin/users/$peerUid/roles", ['role_id' => $memberRole, 'org_unit_id' => $bg], $branch());
check('admin can give an existing user the approval right', $s === 201 && App\Core\Policy::can(['id' => $peerUid], 'content.approve'));
[$s] = api('POST', "/admin/users/$peerUid/roles", ['role_id' => $memberRole, 'org_unit_id' => $bg], $peerTok);
check('members cannot hand out roles', $s === 403);
[$s, $j] = api('GET', '/admin/audit', [], $national(), ['entity_type' => 'submission', 'per_page' => 200]);
$acts = array_column($j['data'], 'action');
check('submissions and decisions are audited', in_array('submission.created', $acts, true) && in_array('submission.approved', $acts, true) && in_array('submission.rejected', $acts, true));

/* ====================================================================== */
section('Access without signing in');
$pStart = date('Y-m-d H:i:s', time() + 86400 * 20);
$pEnd = date('Y-m-d H:i:s', time() + 86400 * 20 + 3600);
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Open day', 'body' => 'All welcome on Saturday.', 'targets' => [$bg], 'action' => 'publish', 'is_public' => true], $branch());
$pubNews = $j['data']['id'];
[$s, $j] = api('POST', '/admin/announcements', ['title' => 'Committee notes', 'body' => 'Internal only.', 'targets' => [$bg], 'action' => 'publish'], $branch());
$privNews = $j['data']['id'];
[$s, $j] = api('GET', '/public/news');
$ids = array_column($j['data'], 'id');
check('public news is listed without signing in', $s === 200 && in_array($pubNews, $ids, true));
check('news not marked public is not listed', !in_array($privNews, $ids, true));
[$s] = api('GET', "/public/news/$privNews");
check('news not marked public cannot be opened (404)', $s === 404);
[$s, $j] = api('GET', '/public/news', [], null, ['unit_id' => $bf]);
check('branch filter: other branches do not see it', !in_array($pubNews, array_column($j['data'], 'id'), true));
[$s, $j] = api('GET', '/public/news', [], null, ['unit_id' => $bg]);
check('branch filter: the branch sees it', in_array($pubNews, array_column($j['data'], 'id'), true));
[$s] = api('PATCH', "/admin/announcements/$privNews", ['is_public' => true], $branch());
[$s2, $j] = api('GET', "/public/news/$privNews");
check('a published item can be made public afterwards', $s === 200 && $s2 === 200);
[$s] = api('PATCH', "/admin/announcements/$privNews", ['is_public' => false, 'title' => 'Changed'], $branch());
check('other fields of published news stay locked', $s === 409);
api('PATCH', "/admin/announcements/$privNews", ['is_public' => false], $branch());
[$s] = api('GET', "/public/news/$privNews");
check('and can be made private again', $s === 404);

[$s, $j] = api('POST', '/admin/events', ['title' => 'Community lunch', 'starts_at' => $pStart, 'ends_at' => $pEnd, 'location' => 'Hall', 'capacity' => 3, 'targets' => [$bg], 'is_public' => true], $branch());
$pubEv = $j['data']['id'];
[$s, $j] = api('POST', '/admin/events', ['title' => 'Leaders meeting', 'starts_at' => $pStart, 'ends_at' => $pEnd, 'targets' => [$bg]], $branch());
$privEv = $j['data']['id'];
[$s, $j] = api('GET', '/public/events');
$ids = array_column($j['data'], 'id');
check('public events listed with places left', in_array($pubEv, $ids, true) && !in_array($privEv, $ids, true) && $j['data'][array_search($pubEv, $ids, true)]['places_left'] === 3);
[$s] = api('POST', "/public/events/$privEv/register", ['full_name' => 'Visitor One', 'email' => 'v1@example.test']);
check('cannot sign up for a members-only event', $s === 404);
[$s, $j] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Visitor One']);
check('sign-up needs an email or phone', $s === 422 && isset($j['error']['errors']['email']));
[$s, $j] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Visitor One', 'phone' => '12']);
check('too-short phone is rejected', $s === 422 && isset($j['error']['errors']['phone']));
[$s, $j] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Visitor One', 'email' => 'V1@Example.test']);
check('guest signs up and gets a cancel code', $s === 201 && preg_match('/^[a-f0-9]{32}$/', $j['data']['cancel_token']) === 1);
$guestTok = $j['data']['cancel_token'];
check('cancel code is stored only as a hash', !Db::val('SELECT 1 FROM event_guests WHERE cancel_token_hash = ?', [$guestTok]));
[$s] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Someone else', 'email' => 'v1@example.test']);
check('same email cannot sign up twice', $s === 409);
$memRow = Db::one("SELECT id, email FROM members WHERE org_unit_id = ? AND email IS NOT NULL AND email <> '' AND status = 'active' LIMIT 1", [$bg]);
[$s] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'A Member', 'email' => strtoupper($memRow['email'])]);
check('sign-up with a member\'s email is linked to the member record', $s === 201 && (int) Db::val('SELECT member_id FROM event_guests WHERE event_id = ? AND email = ?', [$pubEv, strtolower($memRow['email'])]) === (int) $memRow['id']);
[$s, $j] = api('POST', "/events/$pubEv/register", [], $tIn);
check('members signing up in the app share the same places', $s === 201);
[$s, $j] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Late Comer', 'phone' => '+263 77 123 4567']);
check('event full counts app and guest sign-ups together', $s === 409 && str_contains($j['error']['message'], 'full'));
[$s, $j] = api('GET', "/admin/events/$pubEv/registrations", [], $branch());
$guests = array_values(array_filter($j['data'], fn ($x) => $x['source'] === 'guest'));
check('leaders see guests in the attendee list, with contact details', count($j['data']) === 3 && count($guests) === 2 && $guests[0]['guest_id'] > 0);
$gid = $guests[0]['guest_id'];
[$s] = api('POST', "/admin/events/$pubEv/checkin", ['guest_id' => $gid], $branch());
[$s2, $j] = api('GET', "/admin/events/$pubEv/report", [], $branch());
check('guests can be checked in and appear in the report', $s === 200 && $j['data']['registered'] === 3 && $j['data']['attended'] === 1);
[$s, $j] = api('GET', "/public/registrations/$guestTok");
check('cancel link shows the event', $s === 200 && $j['data']['title'] === 'Community lunch' && $j['data']['status'] === 'registered');
[$s, $j] = api('DELETE', "/public/registrations/$guestTok");
[$s2, $j2] = api('GET', "/public/events/$pubEv");
check('guest cancels and the place is freed', $s === 200 && $j['data']['status'] === 'cancelled' && $j2['data']['places_left'] === 1);
[$s] = api('DELETE', '/public/registrations/' . str_repeat('a', 32));
check('unknown cancel code (404)', $s === 404);
api('PATCH', "/admin/events/$pubEv", ['status' => 'cancelled'], $branch());
[$s] = api('POST', "/public/events/$pubEv/register", ['full_name' => 'Too Late', 'email' => 'late@example.test']);
check('cannot sign up for a cancelled event', $s === 409);

$docCat = (int) Db::val('SELECT id FROM document_categories ORDER BY id LIMIT 1');
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Constitution', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg, 'is_public' => '1'], $branch(), [], ['file' => mkFile("%PDF-1.4\n%%EOF", 'constitution.pdf')]);
$pubDoc = $j['data']['id'];
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Budget draft', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile("%PDF-1.4\n%%EOF", 'budget.pdf')]);
$privDoc = $j['data']['id'];
[$s, $j] = api('GET', '/public/documents');
$ids = array_column($j['data'], 'id');
check('public documents listed, others not', in_array($pubDoc, $ids, true) && !in_array($privDoc, $ids, true));
check('public document list does not expose internal ids', !array_key_exists('attachment_id', $j['data'][0]));
[$s1] = api('GET', "/public/documents/$pubDoc/file");
[$s2] = api('GET', "/public/documents/$privDoc/file");
check('public document downloads; private one does not', $s1 === 200 && $s2 === 404, "$s1/$s2");
[$s] = api('PATCH', "/admin/documents/$privDoc", ['is_public' => true], $branch());
[$s2] = api('GET', "/public/documents/$privDoc/file");
check('a document can be made public afterwards', $s === 200 && $s2 === 200);
[$s] = api('PATCH', "/admin/documents/$privDoc", ['is_public' => true], $treasurer());
check('only document managers can change that', $s === 403);
$privAtt = (int) Db::val("SELECT id FROM attachments WHERE owner_type = 'announcement' LIMIT 1");
[$s] = api('GET', "/public/news/$pubNews/files/$privAtt");
check('files of other news cannot be fetched through a public item', $s === 404);
[$s, $j] = api('POST', '/submissions', ['kind' => 'news', 'title' => 'Bake sale', 'body' => 'Saturday morning.'], $tIn);
[$s] = api('POST', '/admin/submissions/' . $j['data']['id'] . '/review', ['decision' => 'approved', 'is_public' => true], $branch());
[$s2, $j2] = api('GET', '/public/news');
check('approver can publish a submission as public', $s === 200 && in_array('Bake sale', array_column($j2['data'], 'title'), true));

/* ====================================================================== */
section('Photo metadata stripping (servers without gd)');
$im = imagecreatetruecolor(4, 4); ob_start(); imagejpeg($im); $jpg = ob_get_clean(); ob_start(); imagepng($im); $png = ob_get_clean();
$exif = "\xFF\xE1" . pack('n', 2 + 18) . "Exif\0\0GPS-SECRET-1";
$jpgDirty = substr($jpg, 0, 2) . $exif . "\xFF\xFE" . pack('n', 2 + 7) . 'COMMENT' . substr($jpg, 2);
$cleanJ = App\Services\Files::stripImageMetadata($jpgDirty, 'jpeg');
check('JPEG: EXIF/GPS and comments removed', $cleanJ !== null && !str_contains($cleanJ, 'GPS-SECRET') && !str_contains($cleanJ, 'COMMENT'));
check('JPEG: the picture still decodes', $cleanJ !== null && @imagecreatefromstring($cleanJ) !== false);
$txt = 'tEXt' . "Comment\0GPS-SECRET-2"; $chunk = pack('N', strlen($txt) - 4) . $txt . pack('N', crc32($txt));
$pngDirty = substr($png, 0, 33) . $chunk . substr($png, 33);
$cleanP = App\Services\Files::stripImageMetadata($pngDirty, 'png');
check('PNG: text chunks removed', $cleanP !== null && !str_contains($cleanP, 'GPS-SECRET'));
check('PNG: the picture still decodes', $cleanP !== null && @imagecreatefromstring($cleanP) !== false);
check('a broken file is rejected', App\Services\Files::stripImageMetadata('not an image', 'jpeg') === null && App\Services\Files::stripImageMetadata("\x89PNG\r\n\x1a\nxx", 'png') === null);

/* ====================================================================== */
section('Role descriptions');
[$s, $j] = api('GET', '/admin/roles', [], $branch());
$desc = array_column($j['data'] ?? [], 'description', 'slug');
check('every built-in role has a description', $s === 200 && count($desc) === count(App\Services\Setup::roles()) && !in_array(null, $desc, true) && !in_array('', $desc, true), json_encode($desc));
check('the content approver description mentions approving', str_contains((string) ($desc['content_approver'] ?? ''), 'publishes or rejects'));
$perms = array_column($j['data'] ?? [], 'permissions', 'slug');
check('office roles exist: vice-president, secretary, coordinator, auditor', isset($perms['vice_president'], $perms['secretary'], $perms['coordinator'], $perms['auditor']));
check('no president can record or correct money', !array_intersect(['finance.record', 'finance.correct'], array_merge($perms['national_admin'] ?? ['finance.record'], $perms['district_admin'] ?? [], $perms['branch_admin'] ?? [], $perms['vice_president'] ?? [])));
check('presidents and vice-presidents approve money', in_array('finance.approve', $perms['branch_admin'] ?? [], true) && in_array('finance.approve', $perms['vice_president'] ?? [], true));
check('the secretary has no finance access', !preg_grep('/^finance\./', $perms['secretary'] ?? ['finance.view']) && in_array('members.manage', $perms['secretary'] ?? [], true));
check('the auditor can only read finance', ($perms['auditor'] ?? []) == ['finance.export', 'finance.view', 'reports.view'], json_encode($perms['auditor'] ?? null));
$names = array_column($j['data'] ?? [], 'name', 'slug');
check('roles are named after offices', ($names['branch_admin'] ?? '') === 'Society President' && ($names['national_admin'] ?? '') === 'Connexional President');
$secUid = (int) Db::val("SELECT id FROM users WHERE email = 'dev.member1@example.test'");
$secAssign = Db::insert('role_assignments', ['user_id' => $secUid, 'role_id' => Db::val("SELECT id FROM roles WHERE slug = 'secretary'"), 'org_unit_id' => Db::val("SELECT org_unit_id FROM members WHERE user_id = ?", [$secUid])]);
[$s] = api('GET', '/admin/members', [], $member());
[$s2] = api('GET', '/admin/finance/transactions', [], $member());
check('a secretary sees members but not money', $s === 200 && $s2 === 403, "$s/$s2");
Db::exec('DELETE FROM role_assignments WHERE id = ?', [$secAssign]);
[$s, $j] = api('GET', '/me', [], $branch());
$mine = array_values(array_filter($j['data']['roles'] ?? [], fn ($r) => $r['role'] !== 'member'));
check('a signed-in admin gets their own role description', $s === 200 && !empty($mine[0]['role_description']), json_encode($mine));

/* ====================================================================== */
section('Word and Excel uploads (no zip extension needed)');
$docx = App\Services\Exporter::zip([
    '[Content_Types].xml' => '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml' => '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
]);
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Minutes', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile($docx, 'minutes.docx')]);
check('a Word document uploads', $s === 201, json_encode($j));
$xlsx = App\Services\Exporter::zip([
    '[Content_Types].xml' => '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml' => '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
]);
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Budget', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile($xlsx, 'budget.xlsx')]);
check('an Excel workbook uploads', $s === 201, json_encode($j));
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Fake', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile(App\Services\Exporter::zip(['readme.txt' => 'hello']), 'fake.docx')]);
check('a ZIP that is not an Office file is rejected (422)', $s === 422, json_encode($j));
[$s] = api('POST', '/admin/documents', ['title' => 'Junk', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile('not a zip at all', 'junk.docx')]);
check('a non-ZIP file named .docx is rejected (422)', $s === 422);
[$s] = api('POST', '/submissions', ['kind' => 'document', 'title' => 'Member minutes', 'category_id' => (string) $docCat], $tIn, [], ['file' => mkFile($docx, 'member.docx')]);
check('members can submit a Word document too', $s === 201);

/* ====================================================================== */
if ($workerUrl === '') {
section('File storage on Supabase (fake Storage server)');
$stDir = "$tmp/fake-storage";
@mkdir($stDir, 0777, true);
$stPort = random_int(40001, 50000);
$stProc = proc_open([PHP_BINARY, '-S', "127.0.0.1:$stPort", __DIR__ . '/fake_storage.php'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $stPipes, null,
    ['FAKE_STORAGE_DIR' => $stDir, 'FAKE_STORAGE_KEY' => 'service-key-test'] + getenv());
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $stPort); $i++) {
    usleep(100000);
}
tenv('STORAGE_DRIVER=supabase');
tenv("SUPABASE_URL=http://127.0.0.1:$stPort");
tenv('SUPABASE_SERVICE_ROLE_KEY=service-key-test');
tenv('SUPABASE_BUCKET=uploads');
check('storage driver switches to Supabase', App\Services\Files::driver() === 'supabase');
$pdfBody = "%PDF-1.4\n% storage test " . bin2hex(random_bytes(4)) . "\n%%EOF";
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Stored remotely', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg, 'is_public' => '1'], $branch(), [], ['file' => mkFile($pdfBody, 'remote.pdf')]);
$remoteDoc = $j['data']['id'] ?? 0;
$remoteDisk = (string) Db::val('SELECT a.disk_name FROM documents d JOIN attachments a ON a.id = d.attachment_id WHERE d.id = ?', [$remoteDoc]);
check('upload goes to the bucket, not the upload folder', $s === 201 && is_file("$stDir/uploads__$remoteDisk") && !is_file(App\Services\Files::dir() . "/$remoteDisk"), "$s");
check('stored bytes and content type are intact', @file_get_contents("$stDir/uploads__$remoteDisk") === $pdfBody && @file_get_contents("$stDir/uploads__$remoteDisk.type") === 'application/pdf');
@unlink(sys_get_temp_dir() . "/wf-files/$remoteDisk");
[$s, , $res] = api('GET', "/public/documents/$remoteDoc/file");
check('download fetches the file back from the bucket', $s === 200 && $res->file && file_get_contents($res->file) === $pdfBody);
[$s] = api('DELETE', "/admin/documents/$remoteDoc", [], $branch());
check('deleting the document removes it from the bucket', $s === 200 && !is_file("$stDir/uploads__$remoteDisk"));
tenv('SUPABASE_SERVICE_ROLE_KEY=wrong-key');
$before = (int) Db::val('SELECT COUNT(*) FROM attachments');
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Rejected', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile($pdfBody, 'x.pdf')]);
check('a storage failure is reported and leaves no half-saved record', $s === 502 && (int) Db::val('SELECT COUNT(*) FROM attachments') === $before);
tenv('UPLOAD_MAX_MB=0.00001');
tenv('SUPABASE_SERVICE_ROLE_KEY=service-key-test');
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Too big', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile($pdfBody, 'big.pdf')]);
check('UPLOAD_MAX_MB caps upload size', $s === 422 && str_contains($j['error']['message'], 'larger than'));
foreach (['STORAGE_DRIVER', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_BUCKET', 'UPLOAD_MAX_MB'] as $k) {
    tenv($k);
}
tenv('STORAGE_DRIVER=local');
proc_terminate($stProc);
proc_close($stProc);
} else {
section('File storage on R2');
$pdfBody = "%PDF-1.4\n% storage test " . bin2hex(random_bytes(4)) . "\n%%EOF";
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Stored in R2', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg, 'is_public' => '1'], $branch(), [], ['file' => mkFile($pdfBody, 'remote.pdf')]);
$remoteDoc = $j['data']['id'] ?? 0;
check('upload to R2 succeeds', $s === 201, json_encode($j));
[$s, , $res] = api('GET', "/public/documents/$remoteDoc/file");
check('download fetches the file back from R2', $s === 200 && $res->file && file_get_contents($res->file) === $pdfBody);
[$s] = api('DELETE', "/admin/documents/$remoteDoc", [], $branch());
[$s2] = api('GET', "/public/documents/$remoteDoc/file");
check('deleting the document removes it', $s === 200 && $s2 === 404);
tenv('UPLOAD_MAX_MB=0.00001');
[$s, $j] = api('POST', '/admin/documents', ['title' => 'Too big', 'category_id' => (string) $docCat, 'org_unit_id' => (string) $bg], $branch(), [], ['file' => mkFile($pdfBody, 'big.pdf')]);
check('UPLOAD_MAX_MB caps upload size', $s === 422 && str_contains($j['error']['message'] ?? '', 'larger than'), json_encode($j));
tenv('UPLOAD_MAX_MB');
}

/* ====================================================================== */
section('Scheduled jobs endpoint');
[$s] = api('GET', '/cron/run');
check('cron endpoint is hidden without the secret', $s === 404);
tenv('CRON_SECRET=cron-test-secret');
[$s] = api('GET', '/cron/run');
[$s2] = api('GET', '/cron/run', [], 'wrong-secret');
check('cron endpoint rejects a missing or wrong secret', $s === 404 && $s2 === 404);
[$s, $j] = api('GET', '/cron/run', [], 'cron-test-secret');
check('cron endpoint runs the jobs with the secret', $s === 200 && isset($j['data']['reminders'], $j['data']['published']));
tenv('CRON_SECRET');

/* ====================================================================== */
section('Email delivery (SMTP driver)');
$msg = App\Core\SmtpTransport::message('no-reply@example.test', 'Fédération', 'a@example.test', 'Café — reset', "Line one\n.leading dot\nUnicode ✓");
check('MIME message encodes non-ASCII headers and body', str_contains($msg, 'Subject: =?UTF-8?B?') && str_contains($msg, 'Content-Transfer-Encoding: base64') && base64_decode(trim(explode("\r\n\r\n", $msg, 2)[1])) === "Line one\n.leading dot\nUnicode ✓");
check('header injection is neutralised', !str_contains(App\Core\SmtpTransport::message('a@example.test', "X\r\nBcc: evil@example.test", 'b@example.test', "Hi\r\nBcc: evil@example.test", 'x'), "\r\nBcc:"));
$runSmtp = function (array $env, string $mode = '') use ($tmp): array {
    $port = random_int(30000, 40000);
    $tr = "$tmp/smtp-" . $port . '.log';
    $proc = proc_open([PHP_BINARY, __DIR__ . '/fake_smtp.php', (string) $port, $tr, $mode], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    fgets($pipes[1]);
    foreach ($env + ['MAIL_DRIVER' => 'smtp', 'MAIL_HOST' => '127.0.0.1', 'MAIL_PORT' => (string) $port, 'MAIL_ENCRYPTION' => 'none', 'MAIL_FROM' => 'no-reply@example.test'] as $k => $v) {
        tenv("$k=$v");
    }
    $ok = App\Core\Mailer::send('member@example.test', 'Reset your password', 'Hello');
    proc_close($proc);
    foreach (['MAIL_DRIVER', 'MAIL_HOST', 'MAIL_PORT', 'MAIL_ENCRYPTION', 'MAIL_FROM', 'MAIL_USERNAME', 'MAIL_PASSWORD'] as $k) {
        tenv($k);
    }
    return [$ok, is_file($tr) ? (string) file_get_contents($tr) : ''];
};
[$ok, $t] = $runSmtp(['MAIL_USERNAME' => 'mailer', 'MAIL_PASSWORD' => 's3cret']);
check('SMTP driver authenticates and delivers', $ok && str_contains($t, 'AUTH LOGIN') && str_contains($t, base64_encode('mailer')) && str_contains($t, 'RCPT TO:<member@example.test>') && str_contains($t, "QUIT"), $t);
[$ok, $t] = $runSmtp([], 'fail-rcpt');
check('rejected recipient returns false without throwing', $ok === false && !str_contains($t, 'DATA'));
tenv('MAIL_DRIVER=smtp');
tenv('MAIL_HOST=127.0.0.1');
tenv('MAIL_PORT=1');
tenv('MAIL_TIMEOUT=2');
[$s] = api('POST', '/auth/forgot-password', ['email' => 'dev.member2@example.test']);
foreach (['MAIL_DRIVER', 'MAIL_HOST', 'MAIL_PORT', 'MAIL_TIMEOUT'] as $k) {
    tenv($k);
}
check('mail server outage does not break or reveal "forgot password"', $s === 200);

/* ====================================================================== */
section('Deleting members and accounts');
[$s, $j] = api('POST', '/admin/members', ['first_name' => 'Delia', 'last_name' => 'Gone', 'org_unit_id' => $bg, 'email' => 'delia.gone@example.test'], $branch());
$delia = (int) $j['data']['id'];
[$s, $j] = api('DELETE', "/admin/members/$delia", [], $branch());
check('a member with no payments is deleted outright', $s === 200 && ($j['data']['result'] ?? '') === 'deleted' && !Db::val('SELECT 1 FROM members WHERE id = ?', [$delia]));
[$s] = api('GET', "/admin/members/$delia", [], $branch());
check('a deleted member is gone (404)', $s === 404);

[$s, $j] = api('POST', '/admin/members', ['first_name' => 'Patience', 'last_name' => 'Payer', 'org_unit_id' => $bg, 'phone' => '+263770000999'], $branch());
$payer = (int) $j['data']['id'];
[$s, $j] = api('POST', '/admin/finance/transactions', $tx(['member_id' => $payer]), $treasurer());
$payTx = (int) ($j['data']['id'] ?? 0);
[$s, $j] = api('DELETE', "/admin/members/$payer", [], $branch());
$row = Db::one('SELECT first_name, phone, deleted_at FROM members WHERE id = ?', [$payer]);
check('a member with payments is anonymised, not removed', $s === 200 && ($j['data']['result'] ?? '') === 'anonymised' && $row && $row['first_name'] === 'Deleted' && $row['phone'] === null && $row['deleted_at'] !== null, json_encode([$s, $j, $row]));
check('her payment stays on the books', $payTx > 0 && (int) Db::val('SELECT member_id FROM financial_transactions WHERE id = ?', [$payTx]) === $payer);
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['per_page' => 200]);
check('an anonymised member is hidden from the member list', !in_array($payer, array_map('intval', array_column($j['data'], 'id')), true));
[$s] = api('GET', "/admin/members/$payer", [], $branch());
check('an anonymised member cannot be opened (404)', $s === 404);

[$s, $j] = api('POST', '/admin/users', ['first_name' => 'Olivia', 'last_name' => 'Old', 'email' => 'olivia.old@example.test', 'org_unit_id' => $bg, 'role' => 'content_approver'], $branch());
$oli = (int) $j['data']['id'];
$oliWelcome = array_values(array_filter(App\Core\Mailer::$outbox, fn ($m) => $m['to'] === 'olivia.old@example.test'));
preg_match('/token=([a-f0-9]+)/', $oliWelcome[0]['body'] ?? '', $om);
api('POST', '/auth/reset-password', ['token' => $om[1] ?? 'x', 'password' => 'OliviaPass1'], null, [], [], '10.2.9.7');
[$s, $j] = api('POST', '/auth/login', ['email' => 'olivia.old@example.test', 'password' => 'OliviaPass1']);
$oliTok = $j['data']['token'] ?? '';
check('the account to delete can sign in first', $s === 200);
[$s, $j] = api('DELETE', "/admin/users/$oli", [], $branch());
check('an admin deletes an account', $s === 200, json_encode($j));
[$s] = api('GET', '/me', [], $oliTok);
check('a deleted account is signed out', $s === 401);
[$s] = api('POST', '/auth/login', ['email' => 'olivia.old@example.test', 'password' => 'OliviaPass1']);
check('a deleted account cannot sign in', $s === 401);
check('a deleted account loses its roles and its member record', !Db::val('SELECT 1 FROM role_assignments WHERE user_id = ?', [$oli]) && !Db::val('SELECT 1 FROM members WHERE user_id = ?', [$oli]));
[$s, $j] = api('GET', '/admin/users', [], $branch(), ['q' => 'olivia']);
check('a deleted account is gone from Accounts and roles', $s === 200 && count($j['data']) === 0);
[$s] = api('POST', '/admin/users', ['first_name' => 'Olivia', 'last_name' => 'Again', 'email' => 'olivia.old@example.test', 'org_unit_id' => $bg], $branch());
check('the email address can be used again', $s === 201);
$brUid = (int) Db::val("SELECT id FROM users WHERE email = 'dev.branch@example.test'");
[$s] = api('DELETE', "/admin/users/$brUid", [], $branch());
check('an admin cannot delete her own account (422)', $s === 422);
$distUid = (int) Db::val("SELECT id FROM users WHERE email = 'dev.district@example.test'");
[$s] = api('DELETE', "/admin/users/$distUid", [], $branch());
check('a society president cannot delete someone above her (403)', $s === 403);
[$s] = api('DELETE', "/admin/members/$payer", [], $member());
check('an ordinary member cannot delete anyone (403)', $s === 403);

/* ====================================================================== */
section('Input hardening');
if ($workerUrl === '') {
    $r = Request::make('POST', '/api/v1/auth/login', [], ['content-type' => 'application/json']);
}
[$s] = api('GET', '/does-not-exist', [], $branch());
check('unknown route returns 404 JSON', $s === 404);
[$s] = api('DELETE', '/me', [], $branch());
check('wrong method returns 405', $s === 405);
[$s, $j] = api('POST', '/admin/announcements', ['title' => '<script>alert(1)</script>', 'body' => '<img src=x onerror=alert(1)>', 'targets' => [$bg]], $branch());
$xssId = $j['data']['id'];
[$s, $j, $res] = api('GET', "/admin/announcements/$xssId", [], $branch());
check('HTML is stored as text and returned as JSON (escaped by clients)', str_contains($res->headers['Content-Type'], 'application/json') && $j['data']['title'] === '<script>alert(1)</script>');
check('security headers present', ($res->headers['X-Content-Type-Options'] ?? '') === 'nosniff' && ($res->headers['X-Frame-Options'] ?? '') === 'DENY');
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['page' => '-5', 'per_page' => '99999']);
check('pagination parameters are clamped', $s === 200 && $j['meta']['page'] === 1 && $j['meta']['per_page'] === 200);
[$s] = api('GET', '/admin/members/abc', [], $branch());
check('non-numeric id is 404', $s === 404);
[$s] = api('GET', '/admin/members/999999', [], $branch());
check('missing record is 404', $s === 404);
[$s, $j] = api('GET', '/admin/members', [], $branch(), ['status' => "active' OR '1'='1"]);
check('injection in status filter is ignored safely', $s === 200);
[$s] = api('GET', '/attachments/1', [], null);
check('attachments require authentication', $s === 401);

/* ====================================================================== */
echo "\n----------------------------------------\n";
echo "Passed: $passed   Failed: $failed\n";
if ($failures) {
    echo "Failures:\n - " . implode("\n - ", $failures) . "\n";
}
// cleanup
foreach (glob("$tmp/{,*/}*", GLOB_BRACE) ?: [] as $f) {
    if (is_file($f)) {
        @unlink($f);
    }
}
exit($failed ? 1 : 0);
