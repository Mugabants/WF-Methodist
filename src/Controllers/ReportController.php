<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{Config, Db, Policy, Request, Response, Validator};

final class ReportController extends BaseController
{
    public function dashboard(Request $r): Response
    {
        $u = $r->user;
        $out = ['currency' => Config::currency()];

        [$ms, $mp] = Policy::scopeWhere($u, 'reports.view', 'o.path');
        $out['members'] = [
            'by_status' => Db::all("SELECT m.status, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $ms AND m.deleted_at IS NULL GROUP BY m.status", $mp),
            'by_unit' => Db::all("SELECT o.name, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $ms AND m.deleted_at IS NULL AND m.status = 'active' GROUP BY o.id ORDER BY n DESC LIMIT 12", $mp),
            'joined_by_month' => Db::all("SELECT substr(m.joined_on,1,7) AS month, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE $ms AND m.deleted_at IS NULL AND m.joined_on >= ? GROUP BY month ORDER BY month", [...$mp, date('Y-m-01', strtotime('-11 months'))]),
        ];
        $out['members']['total'] = array_sum(array_column($out['members']['by_status'], 'n'));
        $active = 0;
        foreach ($out['members']['by_status'] as $s) {
            if ($s['status'] === 'active') {
                $active = (int) $s['n'];
            }
        }
        $out['members']['active'] = $active;
        $out['members']['inactive'] = $out['members']['total'] - $active;

        [$es, $ep] = Policy::scopeWhere($u, 'reports.view', 'o.path');
        $out['events'] = [
            'upcoming' => (int) Db::val("SELECT COUNT(*) FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE $es AND e.status = 'published' AND e.starts_at >= ?", [...$ep, Db::now()]),
            'recent' => Db::all("SELECT e.id, e.title, e.starts_at,
                    (SELECT COUNT(*) FROM event_registrations x WHERE x.event_id = e.id AND x.status = 'registered') AS registered,
                    (SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = e.id) AS attended
               FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE $es AND e.status = 'published' AND e.starts_at < ? ORDER BY e.starts_at DESC LIMIT 8", [...$ep, Db::now()]),
        ];

        if (Policy::can($u, 'finance.view')) {
            [$fs, $fp] = Policy::scopeWhere($u, 'finance.view', 't.org_unit_path');
            $sg = "(CASE WHEN t.kind = 'reversal' THEN -t.amount_minor ELSE t.amount_minor END)";
            $tot = Db::all("SELECT t.direction, SUM($sg) AS total FROM financial_transactions t WHERE $fs AND t.status = 'approved' GROUP BY t.direction", $fp);
            $inc = 0;
            $exp = 0;
            foreach ($tot as $t) {
                $t['direction'] === 'income' ? $inc = (int) $t['total'] : $exp = (int) $t['total'];
            }
            $out['finance'] = [
                'income' => Validator::formatMoney(max(0, $inc)), 'expense' => Validator::formatMoney(max(0, $exp)),
                'net' => ($inc - $exp < 0 ? '-' : '') . Validator::formatMoney(abs($inc - $exp)),
                'pending' => (int) Db::val("SELECT COUNT(*) FROM financial_transactions t WHERE $fs AND t.status = 'pending'", $fp),
                'monthly' => Db::all("SELECT substr(t.occurred_on,1,7) AS month, t.direction, SUM($sg) AS total FROM financial_transactions t WHERE $fs AND t.status = 'approved' AND t.occurred_on >= ? GROUP BY month, t.direction ORDER BY month",
                    [...$fp, date('Y-m-01', strtotime('-11 months'))]),
                'annual' => Db::all("SELECT substr(t.occurred_on,1,4) AS year, t.direction, SUM($sg) AS total FROM financial_transactions t WHERE $fs AND t.status = 'approved' GROUP BY year, t.direction ORDER BY year", $fp),
                'by_category' => Db::all("SELECT c.name AS category, t.direction, SUM($sg) AS total FROM financial_transactions t JOIN financial_categories c ON c.id = t.category_id WHERE $fs AND t.status = 'approved' GROUP BY c.id, t.direction ORDER BY total DESC LIMIT 12", $fp),
            ];
            [$os, $op] = Policy::scopeWhere($u, 'finance.view', 'o.path');
            $rows = Db::all("SELECT ob.amount_minor, ob.due_on, COALESCE((SELECT SUM(CASE WHEN t.kind='reversal' THEN -t.amount_minor ELSE t.amount_minor END) FROM financial_transactions t WHERE t.obligation_id = ob.id AND t.status='approved'),0) AS paid
                               FROM contribution_obligations ob JOIN org_units o ON o.id = ob.org_unit_id WHERE $os", $op);
            $expected = 0;
            $paid = 0;
            $overdue = 0;
            foreach ($rows as $row) {
                $expected += (int) $row['amount_minor'];
                $paid += min((int) $row['paid'], (int) $row['amount_minor']);
                if ($row['due_on'] < date('Y-m-d') && (int) $row['paid'] < (int) $row['amount_minor']) {
                    $overdue++;
                }
            }
            $out['contributions'] = ['expected' => Validator::formatMoney($expected), 'collected' => Validator::formatMoney($paid), 'outstanding' => Validator::formatMoney($expected - $paid), 'overdue_count' => $overdue];
        }
        return $this->ok($out);
    }

    public function audit(Request $r): Response
    {
        $sql = "SELECT a.id, a.action, a.entity_type, a.entity_id, a.before_json, a.after_json, a.ip, a.created_at, u.full_name AS actor
                  FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE 1=1";
        $p = [];
        if ($e = $r->q('entity_type')) {
            $sql .= ' AND a.entity_type = ?';
            $p[] = $e;
        }
        if ($a = $r->q('action')) {
            $sql .= " AND a.action LIKE ? ESCAPE '\\'";
            $p[] = Db::likeEscape((string) $a) . '%';
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY a.id DESC', $p, ...$r->page()));
    }
}
