<?php
declare(strict_types=1);

// Usage: php bin/console.php <command> [args]
//   migrate                              Create/upgrade the database
//   create-admin <email> "<Full Name>"   Create the first Super Administrator (prompts for password, or APP_ADMIN_PASSWORD)
//   seed-dev                             Load clearly marked DEVELOPMENT data (refused in production)
//   send-reminders                       Send in-app reminders for events within 24h (run from cron)
//   mail-test <to>                       Send a test email using the configured MAIL_DRIVER
require __DIR__ . '/../src/bootstrap.php';

use App\Services\Setup;

$cmd = $argv[1] ?? 'help';
switch ($cmd) {
    case 'migrate':
        $applied = Setup::migrate();
        Setup::seedSystem();
        echo $applied ? 'Applied: ' . implode(', ', $applied) . PHP_EOL : "Database is up to date." . PHP_EOL;
        break;
    case 'create-admin':
        $email = $argv[2] ?? null;
        $name = $argv[3] ?? null;
        if (!$email || !$name) {
            fwrite(STDERR, "Usage: create-admin <email> \"<Full Name>\"\n");
            exit(1);
        }
        $pw = getenv('APP_ADMIN_PASSWORD') ?: null;
        if (!$pw) {
            if (function_exists('posix_isatty') && posix_isatty(STDIN)) {
                echo 'Password (min 8 chars, letters and numbers): ';
                system('stty -echo');
                $pw = trim((string) fgets(STDIN));
                system('stty echo');
                echo PHP_EOL;
            } else {
                $pw = trim((string) fgets(STDIN));
            }
        }
        try {
            $id = Setup::createAdmin($email, $name, (string) $pw);
            echo "Super Administrator created (user #$id).\n";
        } catch (\App\Core\ApiException $e) {
            fwrite(STDERR, $e->getMessage() . ' ' . json_encode($e->errors) . "\n");
            exit(1);
        }
        break;
    case 'seed-dev':
        $r = Setup::seedDev();
        echo "Development data loaded. All DEV accounts use the password: {$r['password']}\n(dev.national@example.test, dev.provincial@..., dev.district@..., dev.branch@..., dev.treasurer@..., dev.member1@... )\n";
        break;
    case 'send-reminders':
        echo 'Reminders sent: ' . App\Controllers\EventController::sendReminders() . PHP_EOL;
        break;
    case 'mail-test':
        $to = $argv[2] ?? '';
        if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
            fwrite(STDERR, "Usage: mail-test <to>\n");
            exit(1);
        }
        $ok = App\Core\Mailer::send($to, 'WFMUCW test message', "This is a test message from the WFMUCW system.\nDriver: " . App\Core\Config::get('MAIL_DRIVER', 'log'));
        echo $ok ? "Sent (driver: " . App\Core\Config::get('MAIL_DRIVER', 'log') . ").\n" : "Delivery failed. See the mail log.\n";
        exit($ok ? 0 : 1);
    default:
        echo file_get_contents(__FILE__, false, null, 0, 820) . PHP_EOL;
}
