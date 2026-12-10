<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Config, Db, Policy, Request, Response, Validator};
use App\Services\{Exporter, Files};

final class FinanceController extends BaseController
{
    private const SIGNED = "(CASE WHEN t.kind = 'reversal' THEN -t.amount_minor ELSE t.amount_minor END)";
    private const METHODS = 'cash,bank_deposit,mobile_money,cheque,other';

    private function tx(int $id): array
    {
        $t = Db::one('SELECT t.* FROM financial_transactions t WHERE t.id = ?', [$id]);
        if (!$t) {
            throw new ApiException(404, 'Transaction not found.');
        }
        return $t;
    }

    private function txIn(Request $r, string $perm, int $id): array
    {
        $t = $this->tx($id);
        if (!Policy::canInPath($r->user, $perm, $t['org_unit_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        return $t;
    }

    private function present(array $t): array
    {
        $t['amount'] = Validator::formatMoney((int) $t['amount_minor']);
        $t['signed_amount'] = Validator::formatMoney($t['kind'] === 'reversal' ? -(int) $t['amount_minor'] : (int) $t['amount_minor']);
        if ($t['kind'] === 'reversal') {
            $t['signed_amount'] = '-' . Validator::formatMoney((int) $t['amount_minor']);
        }
        unset($t['org_unit_path']);
        return $t;
    }

    /** WHERE clause shared by list, reports and exports. */
    private function filters(Request $r, string $perm, array &$params): string
    {
        [$scope, $params] = Policy::scopeWhere($r->user, $perm, 't.org_unit_path');
        $w = $scope;
        if ($u = $r->q('unit_id')) {
            $path = Db::val('SELECT path FROM org_units WHERE id = ?', [(int) $u]);
            $w .= ' AND t.org_unit_path LIKE ?';
            $params[] = ($path ?? '/none/') . '%';
        }
        if (($f = $r->q('from')) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $f)) {
            $w .= ' AND t.occurred_on >= ?';
            $params[] = $f;
        }
        if (($f = $r->q('to')) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $f)) {
            $w .= ' AND t.occurred_on <= ?';
            $params[] = $f;
        }
        if (($s = $r->q('status')) && in_array($s, ['pending', 'approved', 'rejected'], true)) {
            $w .= ' AND t.status = ?';
            $params[] = $s;
        }
        if (($d = $r->q('direction')) && in_array($d, ['income', 'expense'], true)) {
            $w .= ' AND t.direction = ?';
            $params[] = $d;
        }
        if ($c = $r->q('category_id')) {
            $w .= ' AND t.category_id = ?';
            $params[] = (int) $c;
        }
        return $w;
    }

    public function categories(Request $r): Response
    {
        return $this->ok(Db::all('SELECT id, name, direction FROM financial_categories WHERE is_active = 1 ORDER BY direction, name'));
    }

    public function index(Request $r): Response
    {
        $p = [];
        $w = $this->filters($r, 'finance.view', $p);
        if ($q = $r->q('q')) {
            $like = '%' . Db::likeEscape((string) $q) . '%';
            $w .= " AND (t.reference LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')";
            array_push($p, $like, $like);
        }
        $sql = "SELECT t.id, t.org_unit_id, o.name AS unit_name, c.name AS category, t.direction, t.kind, t.amount_minor, t.currency, t.occurred_on,
                       t.payment_method, t.reference, t.description, t.status, t.corrects_id, t.replaces_id, t.created_at, t.decided_at,
                       cu.full_name AS created_by_name, du.full_name AS decided_by_name,
                       (SELECT COUNT(*) FROM attachments a WHERE a.owner_type = 'finance_proof' AND a.owner_id = t.id) AS proof_count
                  FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id JOIN financial_categories c ON c.id = t.category_id
                  JOIN users cu ON cu.id = t.created_by LEFT JOIN users du ON du.id = t.decided_by WHERE $w ORDER BY t.occurred_on DESC, t.id DESC";
        $res = Db::paginate($sql, $p, ...$r->page());
        $res['data'] = array_map([$this, 'present'], $res['data']);
        return $this->paged($res);
    }

    public function show(Request $r): Response
    {
        $t = $this->txIn($r, 'finance.view', $this->id($r));
        $t['unit_name'] = Db::val('SELECT name FROM org_units WHERE id = ?', [$t['org_unit_id']]);
        $t['category'] = Db::val('SELECT name FROM financial_categories WHERE id = ?', [$t['category_id']]);
        $t['member'] = $t['member_id'] ? Db::one('SELECT id, membership_number, first_name, last_name FROM members WHERE id = ?', [$t['member_id']]) : null;
        $t['approvals'] = Db::all('SELECT a.decision, a.comment, a.decided_at, u.full_name AS reviewer FROM financial_approvals a JOIN users u ON u.id = a.reviewer_id WHERE a.transaction_id = ? ORDER BY a.id', [$t['id']]);
        $t['proofs'] = Db::all("SELECT id, original_name, mime, size, created_at FROM attachments WHERE owner_type = 'finance_proof' AND owner_id = ?", [$t['id']]);
        $t['created_by_name'] = Db::val('SELECT full_name FROM users WHERE id = ?', [$t['created_by']]);
        $t['history'] = Db::all("SELECT a.action, a.created_at, u.full_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity_type = 'transaction' AND a.entity_id = ? ORDER BY a.id", [$t['id']]);
        return $this->ok($this->present($t));
    }

    private function insertEntry(array $user, array $v, ?int $replaces = null): int
    {
        $unit = $this->requireUnitIn($user, 'finance.record', (int) $v['org_unit_id']);
        $cat = Db::one('SELECT * FROM financial_categories WHERE id = ? AND is_active = 1', [$v['category_id']]);
        if (!$cat || $cat['direction'] !== $v['direction']) {
            throw new ApiException(422, 'Validation failed', ['category_id' => ['Choose a category that matches the transaction type.']]);
        }
        if ($v['occurred_on'] > date('Y-m-d', strtotime('+1 day'))) {
            throw new ApiException(422, 'Validation failed', ['occurred_on' => ['The date cannot be in the future.']]);
        }
        if (!empty($v['member_id'])) {
            $m = Db::one('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [$v['member_id']]);
            if (!$m || !Policy::canInPath($user, 'finance.record', $m['path'])) {
                throw new ApiException(422, 'Validation failed', ['member_id' => ['Member not found in your scope.']]);
            }
        }
        if (!empty($v['obligation_id'])) {
            $o = Db::one('SELECT * FROM contribution_obligations WHERE id = ?', [$v['obligation_id']]);
            if (!$o || (int) $o['org_unit_id'] !== (int) $unit['id'] || $v['direction'] !== 'income') {
                throw new ApiException(422, 'Validation failed', ['obligation_id' => ['The obligation must belong to the same unit and be income.']]);
            }
        }
        if (!empty($v['reference']) && Db::val("SELECT 1 FROM financial_transactions WHERE org_unit_id = ? AND reference = ? AND kind = 'entry' AND status <> 'rejected'", [$unit['id'], $v['reference']])) {
            throw new ApiException(409, 'A transaction with this reference already exists for this unit.', ['reference' => ['Duplicate reference.']]);
        }
        $id = Db::insert('financial_transactions', [
            'org_unit_id' => $unit['id'], 'org_unit_path' => $unit['path'], 'category_id' => $cat['id'], 'direction' => $v['direction'], 'kind' => 'entry',
            'amount_minor' => $v['amount_minor'], 'currency' => Config::currency(), 'occurred_on' => $v['occurred_on'], 'payment_method' => $v['payment_method'],
            'reference' => $v['reference'] ?? null, 'description' => $v['description'] ?? null, 'member_id' => $v['member_id'] ?? null,
            'obligation_id' => $v['obligation_id'] ?? null, 'replaces_id' => $replaces, 'status' => 'pending', 'created_by' => $user['id'],
        ]);
        Audit::log($user, 'transaction.created', 'transaction', $id, null, ['amount_minor' => $v['amount_minor'], 'direction' => $v['direction'], 'unit_id' => $unit['id']]);
        return $id;
    }

    private function entryRules(): array
    {
        return [
            'org_unit_id' => 'required|int', 'direction' => 'required|in:income,expense', 'category_id' => 'required|int', 'amount' => 'required',
            'occurred_on' => 'required|date', 'payment_method' => 'required|in:' . self::METHODS, 'reference' => 'sometimes|nullable|string|max:80',
            'description' => 'sometimes|nullable|string|max:500', 'member_id' => 'sometimes|nullable|int', 'obligation_id' => 'sometimes|nullable|int',
        ];
    }

    public function create(Request $r): Response
    {
        $v = Validator::validate($r->body, $this->entryRules());
        $v['amount_minor'] = Validator::money($v['amount']);
        $id = Db::tx(fn() => $this->insertEntry($r->user, $v));
        return $this->ok($this->present($this->tx($id)), 201);
    }

    public function decide(Request $r): Response
    {
        $id = $this->id($r);
        $t = $this->txIn($r, 'finance.approve', $id);
        $v = Validator::validate($r->body, ['decision' => 'required|in:approved,rejected', 'comment' => 'sometimes|nullable|string|max:500']);
        if ($v['decision'] === 'rejected' && empty($v['comment'])) {
            throw new ApiException(422, 'Validation failed', ['comment' => ['Please give a reason for rejecting.']]);
        }
        if ((int) $t['created_by'] === (int) $r->user['id']) {
            throw new ApiException(403, 'You cannot approve or reject a transaction you recorded. Another authorised person must review it.');
        }
        Db::tx(function () use ($t, $v, $r, $id) {
            $fresh = $this->tx($id);
            if ($fresh['status'] !== 'pending') {
                throw new ApiException(409, 'This transaction has already been reviewed.');
            }
            Db::exec('UPDATE financial_transactions SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?', [$v['decision'], $r->user['id'], Db::now(), Db::now(), $id]);
            Db::insert('financial_approvals', ['transaction_id' => $id, 'reviewer_id' => $r->user['id'], 'decision' => $v['decision'], 'comment' => $v['comment'] ?? null, 'decided_at' => Db::now()]);
            Audit::log($r->user, 'transaction.' . $v['decision'], 'transaction', $id, ['status' => 'pending'], ['status' => $v['decision'], 'comment' => $v['comment'] ?? null]);
        });
        return $this->ok($this->present($this->tx($id)));
    }

    /** Correction = reversal of an approved entry, optionally with a replacement entry. Both then need approval. */
    public function correct(Request $r): Response
    {
        $id = $this->id($r);
        $t = $this->txIn($r, 'finance.correct', $id);
        $v = Validator::validate($r->body, ['reason' => 'required|string|min:5|max:500', 'replacement' => 'sometimes|nullable|array']);
        if ($t['kind'] !== 'entry' || $t['status'] !== 'approved') {
            throw new ApiException(409, 'Only approved entries can be corrected. Reject pending entries instead.');
        }
        $newId = null;
        $revId = Db::tx(function () use ($t, $v, $r, &$newId) {
            if (Db::val("SELECT 1 FROM financial_transactions WHERE corrects_id = ? AND kind = 'reversal' AND status IN ('pending','approved')", [$t['id']])) {
                throw new ApiException(409, 'This record already has a correction in progress or applied.');
            }
            $rev = Db::insert('financial_transactions', [
                'org_unit_id' => $t['org_unit_id'], 'org_unit_path' => $t['org_unit_path'], 'category_id' => $t['category_id'], 'direction' => $t['direction'],
                'kind' => 'reversal', 'amount_minor' => $t['amount_minor'], 'currency' => $t['currency'], 'occurred_on' => $t['occurred_on'],
                'payment_method' => $t['payment_method'], 'reference' => null, 'description' => 'Reversal: ' . $v['reason'], 'member_id' => $t['member_id'],
                'obligation_id' => $t['obligation_id'], 'corrects_id' => $t['id'], 'status' => 'pending', 'created_by' => $r->user['id'],
            ]);
            Audit::log($r->user, 'transaction.reversal_created', 'transaction', (int) $t['id'], null, ['reversal_id' => $rev, 'reason' => $v['reason']]);
            Audit::log($r->user, 'transaction.created', 'transaction', $rev, null, ['reverses' => (int) $t['id']]);
            if (!empty($v['replacement'])) {
                $rep = Validator::validate($v['replacement'] + ['org_unit_id' => $t['org_unit_id'], 'direction' => $t['direction']], $this->entryRules());
                $rep['amount_minor'] = Validator::money($rep['amount']);
                if (!empty($rep['reference']) && $rep['reference'] === $t['reference']) {
                    $rep['reference'] .= '-C';
                }
                $newId = $this->insertEntry($r->user, $rep, (int) $t['id']);
            }
            return $rev;
        });
        return $this->ok(['reversal_id' => $revId, 'replacement_id' => $newId], 201);
    }

    public function attachProof(Request $r): Response
    {
        $id = $this->id($r);
        $t = $this->tx($id);
        if (!Policy::canInPath($r->user, 'finance.record', $t['org_unit_path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $aid = Files::store(Files::pick($r->files, 'file'), Files::PROOF, 6 * 1048576, 'finance_proof', $id, (int) $r->user['id']);
        Audit::log($r->user, 'transaction.proof_added', 'transaction', $id, null, ['attachment_id' => $aid]);
        return $this->ok(['id' => $aid], 201);
    }

    /* ---------- obligations ---------- */
    public function obligations(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'finance.view', 'o.path');
        $sql = "SELECT ob.id, ob.description, ob.due_on, ob.amount_minor, ob.org_unit_id, o.name AS unit_name, ob.member_id,
                       TRIM(COALESCE(m.first_name,'') || ' ' || COALESCE(m.last_name,'')) AS member_name, m.membership_number,
                       COALESCE((SELECT SUM(CASE WHEN t.kind='reversal' THEN -t.amount_minor ELSE t.amount_minor END) FROM financial_transactions t WHERE t.obligation_id = ob.id AND t.status = 'approved'), 0) AS paid_minor
                  FROM contribution_obligations ob JOIN org_units o ON o.id = ob.org_unit_id LEFT JOIN members m ON m.id = ob.member_id WHERE $scope";
        $rows = Db::all($sql . ' ORDER BY ob.due_on', $p);
        $today = date('Y-m-d');
        $out = [];
        foreach ($rows as $row) {
            $row['outstanding_minor'] = max(0, (int) $row['amount_minor'] - (int) $row['paid_minor']);
            $row['status'] = $row['outstanding_minor'] === 0 ? 'paid' : ($row['due_on'] < $today ? 'overdue' : 'open');
            foreach (['amount', 'paid', 'outstanding'] as $k) {
                $row[$k] = Validator::formatMoney(max(0, (int) $row[$k . '_minor']));
            }
            if ($r->q('status') && $r->q('status') !== $row['status']) {
                continue;
            }
            $out[] = $row;
        }
        return $this->ok($out);
    }

    public function createObligation(Request $r): Response
    {
        $v = Validator::validate($r->body, ['org_unit_id' => 'required|int', 'description' => 'required|string|max:200', 'due_on' => 'required|date', 'amount' => 'required', 'member_id' => 'sometimes|nullable|int']);
        $this->requireUnitIn($r->user, 'finance.record', $v['org_unit_id']);
        if (!empty($v['member_id'])) {
            $mp = Db::val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [$v['member_id']]);
            if (!$mp || !Policy::canInPath($r->user, 'finance.record', $mp)) {
                throw new ApiException(422, 'Validation failed', ['member_id' => ['Member not found in your scope.']]);
            }
        }
        $id = Db::insert('contribution_obligations', ['org_unit_id' => $v['org_unit_id'], 'member_id' => $v['member_id'] ?? null, 'description' => $v['description'],
            'due_on' => $v['due_on'], 'amount_minor' => Validator::money($v['amount']), 'created_by' => $r->user['id']]);
        Audit::log($r->user, 'obligation.created', 'obligation', $id, null, $v);
        return $this->ok(['id' => $id], 201);
    }

    /* ---------- statements & reports ---------- */
    private function statementData(Request $r, string $perm = 'finance.view'): array
    {
        $p = [];
        $w = $this->filters($r, $perm, $p);
        if (!$r->q('status')) {
            $w .= " AND t.status = 'approved'";
        }
        $sg = self::SIGNED;
        $totals = Db::all("SELECT t.direction, SUM($sg) AS total FROM financial_transactions t WHERE $w GROUP BY t.direction", $p);
        $income = 0;
        $expense = 0;
        foreach ($totals as $row) {
            if ($row['direction'] === 'income') {
                $income = (int) $row['total'];
            } else {
                $expense = (int) $row['total'];
            }
        }
        $byCat = Db::all("SELECT c.name AS category, t.direction, SUM($sg) AS total FROM financial_transactions t JOIN financial_categories c ON c.id = t.category_id WHERE $w GROUP BY c.id, t.direction ORDER BY t.direction, total DESC", $p);
        $byMonth = Db::all("SELECT substr(t.occurred_on,1,7) AS month, t.direction, SUM($sg) AS total FROM financial_transactions t WHERE $w GROUP BY month, t.direction ORDER BY month", $p);
        $byUnit = Db::all("SELECT o.name AS unit, t.direction, SUM($sg) AS total FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id WHERE $w GROUP BY o.id, t.direction ORDER BY o.name", $p);
        return ['income_minor' => $income, 'expense_minor' => $expense, 'net_minor' => $income - $expense, 'by_category' => $byCat, 'by_month' => $byMonth, 'by_unit' => $byUnit, 'where' => [$w, $p]];
    }

    private function fmt(array $d): array
    {
        $d['currency'] = Config::currency();
        $d['income'] = Validator::formatMoney(max(0, $d['income_minor'])) ;
        $d['expense'] = Validator::formatMoney(max(0, $d['expense_minor']));
        $d['net'] = ($d['net_minor'] < 0 ? '-' : '') . Validator::formatMoney(abs($d['net_minor']));
        unset($d['where']);
        return $d;
    }

    public function statement(Request $r): Response
    {
        return $this->ok($this->fmt($this->statementData($r)));
    }

    public function pendingCount(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'finance.approve', 't.org_unit_path');
        return $this->ok(['pending' => (int) Db::val("SELECT COUNT(*) FROM financial_transactions t WHERE t.status = 'pending' AND t.created_by <> ? AND $scope", [$r->user['id'], ...$p])]);
    }

    public function export(Request $r): Response
    {
        $format = $r->q('format', 'csv');
        if (!in_array($format, ['csv', 'xlsx', 'pdf'], true)) {
            throw new ApiException(422, 'Format must be csv, xlsx or pdf.');
        }
        $p = [];
        $w = $this->filters($r, 'finance.export', $p);
        if (!$r->q('status')) {
            $w .= " AND t.status = 'approved'";
        }
        $rows = Db::all("SELECT t.occurred_on, o.name AS unit, c.name AS category, t.direction, t.kind, t.amount_minor, t.payment_method, t.reference, t.description, t.status, cu.full_name AS recorded_by
                           FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id JOIN financial_categories c ON c.id = t.category_id JOIN users cu ON cu.id = t.created_by
                          WHERE $w ORDER BY t.occurred_on, t.id", $p);
        $head = ['Date', 'Unit', 'Category', 'Type', 'Entry', 'Amount (' . Config::currency() . ')', 'Method', 'Reference', 'Description', 'Status', 'Recorded by'];
        $income = 0;
        $expense = 0;
        $data = [];
        foreach ($rows as $row) {
            $signed = $row['kind'] === 'reversal' ? -(int) $row['amount_minor'] : (int) $row['amount_minor'];
            $row['direction'] === 'income' ? $income += $signed : $expense += $signed;
            $amt = ($signed < 0 ? '-' : '') . Validator::formatMoney(abs($signed));
            $data[] = [$row['occurred_on'], $row['unit'], $row['category'], $row['direction'], $row['kind'], $amt, $row['payment_method'], $row['reference'], $row['description'], $row['status'], $row['recorded_by']];
        }
        Audit::log($r->user, 'finance.exported', 'transaction', null, null, ['format' => $format, 'rows' => count($rows)]);
        $name = 'finance-' . date('Ymd');
        $net = $income - $expense;
        $sumLines = ['Total income: ' . Validator::formatMoney($income) . '   Total expenditure: ' . Validator::formatMoney($expense) . '   Net: ' . ($net < 0 ? '-' : '') . Validator::formatMoney(abs($net)) . ' ' . Config::currency()];
        if ($format === 'xlsx') {
            $xrows = [$head];
            foreach ($data as $d) {
                $d = array_map(fn($c) => is_string($c) ? \App\Services\Members::csvSafe($c) : $c, $d);
                $xrows[] = $d;
            }
            $xrows[] = [];
            $xrows[] = ['Total income', '', '', '', '', Validator::formatMoney($income)];
            $xrows[] = ['Total expenditure', '', '', '', '', Validator::formatMoney($expense)];
            $xrows[] = ['Net', '', '', '', '', ($net < 0 ? '-' : '') . Validator::formatMoney(abs($net))];
            return Response::raw(Exporter::xlsx('Transactions', $xrows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', "$name.xlsx");
        }
        if ($format === 'pdf') {
            $sub = 'Income and expenditure · ' . ($r->q('from') ?: 'start') . ' to ' . ($r->q('to') ?: 'today') . ' · generated ' . date('Y-m-d H:i');
            return Response::raw(Exporter::pdf('WFMUCW Financial Statement', $sub, $head, $data, [9, 14, 12, 7, 7, 9, 9, 10, 18, 7, 11], $sumLines), 'application/pdf', "$name.pdf");
        }
        $out = fopen('php://temp', 'w+');
        fputcsv($out, $head, escape: "");
        foreach ($data as $d) {
            fputcsv($out, array_map([\App\Services\Members::class, 'csvSafe'], $d), escape: "");
        }
        rewind($out);
        return Response::raw((string) stream_get_contents($out), 'text/csv; charset=utf-8', "$name.csv");
    }

    /* ---------- summaries for members ---------- */
    public function publishSummary(Request $r): Response
    {
        $v = Validator::validate($r->body, ['org_unit_id' => 'required|int', 'title' => 'required|string|max:160', 'period_start' => 'required|date', 'period_end' => 'required|date']);
        $unit = $this->requireUnitIn($r->user, 'finance.publish', $v['org_unit_id']);
        if ($v['period_end'] < $v['period_start']) {
            throw new ApiException(422, 'Validation failed', ['period_end' => ['The end must not be before the start.']]);
        }
        $req = Request::make('GET', '/', [], [], ['unit_id' => (string) $unit['id'], 'from' => $v['period_start'], 'to' => $v['period_end']]);
        $req->user = $r->user;
        $d = $this->statementData($req, 'finance.publish');
        $pending = (int) Db::val("SELECT COUNT(*) FROM financial_transactions WHERE org_unit_path LIKE ? AND status = 'pending' AND occurred_on BETWEEN ? AND ?", [$unit['path'] . '%', $v['period_start'], $v['period_end']]);
        $totals = ['income_minor' => $d['income_minor'], 'expense_minor' => $d['expense_minor'], 'net_minor' => $d['net_minor'],
            'by_category' => array_map(fn($c) => ['category' => $c['category'], 'direction' => $c['direction'], 'total_minor' => (int) $c['total']], $d['by_category']), 'pending_excluded' => $pending];
        $id = Db::insert('financial_summaries', ['org_unit_id' => $unit['id'], 'title' => $v['title'], 'period_start' => $v['period_start'], 'period_end' => $v['period_end'],
            'totals_json' => json_encode($totals), 'currency' => Config::currency(), 'published_by' => $r->user['id'], 'published_at' => Db::now()]);
        Audit::log($r->user, 'summary.published', 'financial_summary', $id, null, ['unit_id' => $unit['id'], 'title' => $v['title']]);
        return $this->ok(['id' => $id], 201);
    }

    public function unpublishSummary(Request $r): Response
    {
        $s = Db::one('SELECT s.*, o.path FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [$this->id($r)]);
        if (!$s) {
            throw new ApiException(404, 'Summary not found.');
        }
        if (!Policy::canInPath($r->user, 'finance.publish', $s['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        Db::exec('UPDATE financial_summaries SET unpublished_at = ? WHERE id = ? AND unpublished_at IS NULL', [Db::now(), $s['id']]);
        Audit::log($r->user, 'summary.unpublished', 'financial_summary', (int) $s['id']);
        return $this->ok(['id' => (int) $s['id']]);
    }

    public function adminSummaries(Request $r): Response
    {
        [$scope, $p] = Policy::scopeWhere($r->user, 'finance.publish', 'o.path');
        $rows = Db::all("SELECT s.id, s.title, s.period_start, s.period_end, s.published_at, s.unpublished_at, o.name AS unit_name FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE $scope ORDER BY s.id DESC LIMIT 100", $p);
        return $this->ok($rows);
    }

    /** Member-facing: only published aggregates for units above or equal to the member's own unit. */
    public function memberSummaries(Request $r): Response
    {
        $path = Db::val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [$r->user['id']]);
        if (!$path) {
            return $this->ok([]);
        }
        $rows = Db::all("SELECT s.id, s.title, s.period_start, s.period_end, s.published_at, s.totals_json, s.currency, o.name AS unit_name
                           FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE s.unpublished_at IS NULL AND ? LIKE o.path || '%' ORDER BY s.published_at DESC LIMIT 50", [$path]);
        foreach ($rows as &$row) {
            $t = json_decode($row['totals_json'], true);
            unset($row['totals_json']);
            $row['income'] = Validator::formatMoney(max(0, $t['income_minor']));
            $row['expense'] = Validator::formatMoney(max(0, $t['expense_minor']));
            $row['net'] = ($t['net_minor'] < 0 ? '-' : '') . Validator::formatMoney(abs($t['net_minor']));
            $row['categories'] = array_map(fn($c) => ['category' => $c['category'], 'direction' => $c['direction'], 'total' => Validator::formatMoney(max(0, $c['total_minor']))], $t['by_category']);
        }
        return $this->ok($rows);
    }
}
