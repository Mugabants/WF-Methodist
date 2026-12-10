// Announcement publishing, mirroring src/Services/Announcements.php.
import { Db } from '../core/db';
import { Audit, Push } from '../core/support';
import { now } from '../core/time';

const mbSub = (s: string, n: number) => [...String(s ?? '')].slice(0, n).join('');

export const Announcements = {
  CATEGORIES: ['general', 'spiritual', 'events', 'finance', 'training', 'news'],

  visibleToUser(announcementId: number, userId: number): boolean {
    return !!Db.val(
      `SELECT 1 FROM announcement_targets t
         JOIN org_units tu ON tu.id = t.org_unit_id
         JOIN members m ON m.user_id = ? AND m.status = 'active'
         JOIN org_units mu ON mu.id = m.org_unit_id
        WHERE t.announcement_id = ? AND mu.path LIKE tu.path || '%' LIMIT 1`,
      [userId, announcementId],
    );
  },

  /** Publish now: freeze status, record recipients, create in-app notifications and push. */
  publish(id: number, actor: { id?: number | null } | null): { recipients: number } {
    return Db.tx(() => {
      const a = Db.one('SELECT * FROM announcements WHERE id = ?', [id]);
      if (!a || a.status === 'published') return { recipients: 0 };
      const t = now();
      Db.update('announcements', id, { status: 'published', published_at: t });
      Db.exec(
        `INSERT INTO announcement_recipients(announcement_id, user_id, delivered_at)
         SELECT DISTINCT ?, m.user_id, ?
           FROM announcement_targets t
           JOIN org_units tu ON tu.id = t.org_unit_id
           JOIN org_units mu ON mu.path LIKE tu.path || '%'
           JOIN members m ON m.org_unit_id = mu.id AND m.status = 'active' AND m.user_id IS NOT NULL
           JOIN users u ON u.id = m.user_id AND u.is_active = 1
          WHERE t.announcement_id = ? ON CONFLICT DO NOTHING`,
        [id, t, id],
      );
      const uids = Db.all('SELECT user_id FROM announcement_recipients WHERE announcement_id = ?', [id]).map((r) => Number(r.user_id));
      Db.exec(
        `INSERT INTO notifications(user_id, type, title, body, data_json, created_at)
         SELECT user_id, 'announcement', ?, ?, ?, ? FROM announcement_recipients WHERE announcement_id = ?`,
        [a.title, mbSub(a.body, 140), JSON.stringify({ announcement_id: id }), t, id],
      );
      Push.send(uids, a.title, mbSub(a.body, 100), { announcement_id: id });
      Audit.log(actor ?? { id: a.author_id }, 'announcement.published', 'announcement', id, null, { recipients: uids.length });
      return { recipients: uids.length };
    });
  },

  publishDue(): number {
    const due = Db.all("SELECT id FROM announcements WHERE status = 'scheduled' AND publish_at <= ?", [now()]);
    for (const d of due) Announcements.publish(Number(d.id), null);
    return due.length;
  },

  targets(id: number) {
    return Db.all(
      'SELECT o.id, o.name, o.code FROM announcement_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.announcement_id = ? ORDER BY o.name',
      [id],
    );
  },
};
