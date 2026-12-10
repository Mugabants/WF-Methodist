<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\{ApiException, Audit, Db, Policy, Request, Response, Validator};
use App\Services\Files;

final class ContentController extends BaseController
{
    public function categories(Request $r): Response
    {
        return $this->ok(Db::all('SELECT id, name FROM document_categories ORDER BY sort_order, name'));
    }

    public function documents(Request $r): Response
    {
        $isAdmin = Policy::can($r->user, 'documents.manage');
        $mp = (string) Db::val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [$r->user['id']]);
        // Anyone can read documents published at their unit or above.
        $sql = "SELECT d.id, d.title, d.description, d.is_public, c.name AS category, d.category_id, d.created_at, o.name AS unit_name, a.original_name, a.mime, a.size, d.attachment_id
                  FROM documents d JOIN document_categories c ON c.id = d.category_id JOIN org_units o ON o.id = d.org_unit_id JOIN attachments a ON a.id = d.attachment_id
                 WHERE ? LIKE o.path || '%'";
        $p = [$mp];
        if ($isAdmin) {
            [$scope, $sp] = Policy::scopeWhere($r->user, 'documents.manage', 'o.path');
            $sql = str_replace("WHERE ? LIKE o.path || '%'", "WHERE (? LIKE o.path || '%' OR $scope)", $sql);
            $p = [$mp, ...$sp];
        }
        if ($c = $r->q('category_id')) {
            $sql .= ' AND d.category_id = ?';
            $p[] = (int) $c;
        }
        if ($q = $r->q('q')) {
            $sql .= " AND (d.title LIKE ? ESCAPE '\\' OR d.description LIKE ? ESCAPE '\\')";
            $like = '%' . Db::likeEscape((string) $q) . '%';
            array_push($p, $like, $like);
        }
        return $this->paged(Db::paginate($sql . ' ORDER BY d.created_at DESC', $p, ...$r->page()));
    }

    public function upload(Request $r): Response
    {
        $v = Validator::validate($r->body, ['title' => 'required|string|max:160', 'description' => 'sometimes|nullable|string|max:500', 'category_id' => 'required|int', 'org_unit_id' => 'required|int', 'is_public' => 'sometimes|bool']);
        $this->requireUnitIn($r->user, 'documents.manage', $v['org_unit_id']);
        if (!Db::val('SELECT 1 FROM document_categories WHERE id = ?', [$v['category_id']])) {
            throw new ApiException(422, 'Validation failed', ['category_id' => ['Unknown category.']]);
        }
        $file = Files::pick($r->files, 'file');
        $id = Db::tx(function () use ($v, $file, $r) {
            $aid = Files::store($file, Files::DOCS, 15 * 1048576, 'document', null, (int) $r->user['id']);
            $id = Db::insert('documents', ['title' => $v['title'], 'description' => $v['description'] ?? null, 'category_id' => $v['category_id'],
                'org_unit_id' => $v['org_unit_id'], 'attachment_id' => $aid, 'uploaded_by' => $r->user['id'], 'is_public' => (int) ($v['is_public'] ?? false)]);
            Db::exec('UPDATE attachments SET owner_id = ? WHERE id = ?', [$id, $aid]);
            Audit::log($r->user, 'document.uploaded', 'document', $id, null, ['title' => $v['title']]);
            return $id;
        });
        return $this->ok(['id' => $id], 201);
    }

    /** Change a document's title, description or whether it can be read without signing in. */
    public function update(Request $r): Response
    {
        $d = Db::one('SELECT d.*, o.path FROM documents d JOIN org_units o ON o.id = d.org_unit_id WHERE d.id = ?', [$this->id($r)]);
        if (!$d) {
            throw new ApiException(404, 'Document not found.');
        }
        if (!Policy::canInPath($r->user, 'documents.manage', $d['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $v = Validator::validate($r->body, ['title' => 'sometimes|string|max:160', 'description' => 'sometimes|nullable|string|max:500', 'is_public' => 'sometimes|bool']);
        if (isset($v['is_public'])) {
            $v['is_public'] = (int) $v['is_public'];
        }
        if ($v) {
            Db::update('documents', (int) $d['id'], $v);
            Audit::log($r->user, 'document.updated', 'document', (int) $d['id'], array_intersect_key($d, $v), $v);
        }
        return $this->ok(['id' => (int) $d['id']]);
    }

    public function destroy(Request $r): Response
    {
        $d = Db::one('SELECT d.*, o.path FROM documents d JOIN org_units o ON o.id = d.org_unit_id WHERE d.id = ?', [$this->id($r)]);
        if (!$d) {
            throw new ApiException(404, 'Document not found.');
        }
        if (!Policy::canInPath($r->user, 'documents.manage', $d['path'])) {
            throw new ApiException(403, 'You do not have permission to do that.');
        }
        $att = Db::one('SELECT * FROM attachments WHERE id = ?', [$d['attachment_id']]);
        Db::tx(function () use ($d, $r) {
            Db::exec('DELETE FROM documents WHERE id = ?', [$d['id']]);
            Db::exec('DELETE FROM attachments WHERE id = ?', [$d['attachment_id']]);
            Audit::log($r->user, 'document.deleted', 'document', (int) $d['id'], ['title' => $d['title']], null);
        });
        if ($att) {
            @unlink(Files::path($att));
        }
        return $this->ok(['id' => (int) $d['id']]);
    }
}
