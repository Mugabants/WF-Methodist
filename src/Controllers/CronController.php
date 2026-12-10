<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Config, Db, Request, Response};
use App\Services\Announcements;

/**
 * Scheduled jobs over HTTP, for hosts without a shell cron (Vercel Cron calls this daily).
 * Vercel sends "Authorization: Bearer <CRON_SECRET>" when the CRON_SECRET variable is set.
 */
final class CronController extends BaseController
{
    public function run(Request $r): Response
    {
        $secret = (string) Config::get('CRON_SECRET', '');
        $given = (string) ($r->headers['authorization'] ?? '');
        if ($secret === '' || !hash_equals('Bearer ' . $secret, $given)) {
            throw new ApiException(404, 'Not found.');
        }
        $published = Announcements::publishDue();
        $reminders = EventController::sendReminders();
        $now = time();
        $tokens = Db::exec('DELETE FROM api_tokens WHERE expires_at < ?', [Db::now()]);
        Db::exec('DELETE FROM rate_limits WHERE window_start < ?', [$now - 86400]);
        return $this->ok(['published' => $published, 'reminders' => $reminders, 'expired_tokens_removed' => $tokens]);
    }
}
