// Schema migrations, system data and development data, mirroring src/Services/Setup.php.
import schema001 from '../../../database/schema.sql';
import schema002 from '../../../database/schema_002_directory_prayer.sql';
import schema003 from '../../../database/schema_003_submissions.sql';
import schema004 from '../../../database/schema_004_public_access.sql';
import schema005 from '../../../database/schema_005_sections.sql';
import schema006 from '../../../database/schema_006_offices.sql';
import schema007 from '../../../database/schema_007_member_erase.sql';
import { Config } from '../core/config';
import { Db } from '../core/db';
import { ApiError } from '../core/http';
import { Audit } from '../core/support';
import { addDays, now, today } from '../core/time';
import { validate } from '../core/validator';
import { hashPassword } from '../core/crypto';
import { Members } from './members';

/** Same file names as the PHP version, so the migrations table means the same thing. */
const MIGRATIONS: [string, string][] = [
  ['schema.sql', schema001],
  ['schema_002_directory_prayer.sql', schema002],
  ['schema_003_submissions.sql', schema003],
  ['schema_004_public_access.sql', schema004],
  ['schema_005_sections.sql', schema005],
  ['schema_006_offices.sql', schema006],
  ['schema_007_member_erase.sql', schema007],
];

export const PERMISSIONS: Record<string, string> = {
  'members.view': 'View members in scope',
  'members.manage': 'Create, edit and change status of members',
  'members.import': 'Import members from CSV',
  'members.export': 'Export members to CSV',
  'users.manage': 'Manage login accounts and role assignments',
  'roles.manage': 'Edit which permissions each role has',
  'org.manage': 'Manage organisational units and levels',
  'announcements.manage': 'Create and publish announcements',
  'events.manage': 'Create and manage events',
  'events.checkin': 'Record event attendance',
  'finance.view': 'View financial records in scope',
  'finance.record': 'Record financial transactions',
  'finance.approve': 'Approve or reject financial transactions',
  'finance.correct': 'Raise corrections (reversals) on financial records',
  'finance.publish': 'Publish financial summaries to members',
  'finance.export': 'Export financial reports',
  'documents.manage': 'Upload and manage documents',
  'info.manage': 'Edit organisation information pages',
  'reports.view': 'View analytics dashboard',
  'audit.view': 'View audit logs',
  'prayers.moderate': 'Moderate prayer requests in scope',
  'content.approve': 'Approve news, events and documents submitted by members',
};

/** What an elected President (or her Vice-President) can do in her unit: everything except recording money. */
const PRESIDENT = [
  'members.view', 'members.manage', 'members.import', 'members.export', 'users.manage', 'org.manage', 'announcements.manage',
  'events.manage', 'events.checkin', 'finance.view', 'finance.approve', 'finance.publish', 'finance.export',
  'documents.manage', 'reports.view', 'prayers.moderate', 'content.approve',
];
const SECRETARY = [
  'members.view', 'members.manage', 'members.import', 'members.export', 'announcements.manage', 'events.manage',
  'events.checkin', 'documents.manage', 'reports.view',
];

export const ROLE_DESCRIPTIONS: Record<string, string> = {
  super_admin: 'Technical account with full control, including changing what each role is allowed to do. For setup and emergencies.',
  national_admin: 'Leads the whole Unit: approves members, money and member submissions, runs news, events and documents, gives out roles and keeps the list of districts, circuits and societies. Does not record money.',
  provincial_admin: 'Leads one province and everything in it, with the same rights as a District President. Only needed if your Unit uses provinces.',
  district_admin: 'Leads one district and its circuits and societies: approves members, money and member submissions, runs news and events, and gives out roles. Does not record money.',
  branch_admin: 'Leads one society: approves members, money and member submissions, runs news and events, and gives out roles. Does not record money.',
  vice_president: 'Deputy to the President at her level, with the same rights, so approvals do not wait when the President is away. Does not record money.',
  secretary: 'Keeps the register and notices: adds, edits, imports and exports members, and runs news, events, check-in and documents. No access to money or accounts.',
  treasurer: 'Records and corrects payments and other finance entries, exports finance reports and can look up members. Cannot approve finance entries.',
  coordinator: 'Runs meetings, seminars and projects: events, check-in, news and documents. No access to members, money or accounts.',
  auditor: 'Checks the books for a Finance Committee: reads and exports finance records and sees reports. Cannot change anything.',
  content_approver: 'Reviews the news, events and documents members submit, and publishes or rejects them. No access to members or finance.',
  member: 'Uses the member app: reads news, signs up for events, carries a membership card and submits items for approval.',
};

export function roles(): Record<string, [string, string[]]> {
  const all = Object.keys(PERMISSIONS);
  return {
    super_admin: ['Super Administrator', all],
    national_admin: ['Connexional President', all.filter((p) => !['roles.manage', 'finance.record', 'finance.correct'].includes(p))],
    provincial_admin: ['Provincial President', PRESIDENT],
    district_admin: ['District President', PRESIDENT],
    branch_admin: ['Society President', PRESIDENT],
    vice_president: ['Vice-President', PRESIDENT],
    secretary: ['Secretary', SECRETARY],
    treasurer: ['Treasurer', ['members.view', 'finance.view', 'finance.record', 'finance.correct', 'finance.export', 'reports.view']],
    coordinator: ['Programme Coordinator', ['events.manage', 'events.checkin', 'announcements.manage', 'documents.manage']],
    auditor: ['Auditor', ['finance.view', 'finance.export', 'reports.view']],
    content_approver: ['Content approver', ['content.approve']],
    member: ['Member', []],
  };
}

export function migrate(): string[] {
  Db.script('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied: string[] = [];
  for (const [name, text] of MIGRATIONS) {
    if (Db.one('SELECT 1 FROM migrations WHERE name = ?', [name])) continue;
    Db.tx(() => {
      Db.script(text);
      Db.exec('INSERT INTO migrations(name, applied_at) VALUES (?,?)', [name, now()]);
    });
    applied.push(name);
  }
  Db.resetColumns();
  return applied;
}

export function createUnit(typeId: number, parentId: number | null, name: string, code: string, extra: Record<string, any> = {}): number {
  const id = Db.insert('org_units', { type_id: typeId, parent_id: parentId, name, code: code.toUpperCase(), ...extra, path: '' });
  const parentPath = parentId ? String(Db.val('SELECT path FROM org_units WHERE id = ?', [parentId])) : '/';
  Db.exec('UPDATE org_units SET path = ? WHERE id = ?', [`${parentPath}${id}/`, id]);
  return id;
}

export function rootUnitId(): number {
  return Number(Db.val('SELECT id FROM org_units WHERE parent_id IS NULL ORDER BY id LIMIT 1'));
}

/** System data required for the app to function (idempotent). */
export function seedSystem(): void {
  Db.tx(() => {
    for (const [n, rank] of [['National', 1], ['Province', 2], ['District', 3], ['Section', 4]] as const) {
      Db.exec('INSERT INTO org_unit_types(name, level_rank) VALUES (?,?) ON CONFLICT DO NOTHING', [n, rank]);
    }
    const added = new Set<string>();
    for (const [name, desc] of Object.entries(PERMISSIONS)) {
      if (Db.exec('INSERT INTO permissions(name, description) VALUES (?,?) ON CONFLICT DO NOTHING', [name, desc])) added.add(name);
    }
    for (const [slug, [name, perms]] of Object.entries(roles())) {
      Db.exec('INSERT INTO roles(slug, name) VALUES (?,?) ON CONFLICT DO NOTHING', [slug, name]);
      Db.exec('UPDATE roles SET description = ? WHERE slug = ?', [ROLE_DESCRIPTIONS[slug] ?? null, slug]);
      const rid = Number(Db.val('SELECT id FROM roles WHERE slug = ?', [slug]));
      // New roles get their defaults; existing roles keep customisations but receive newly introduced permissions.
      const fresh = !Number(Db.val('SELECT COUNT(*) FROM permission_role WHERE role_id = ?', [rid]));
      for (const p of perms) {
        if (fresh || added.has(p)) {
          Db.exec('INSERT INTO permission_role(role_id, permission_id) SELECT ?, id FROM permissions WHERE name = ? ON CONFLICT DO NOTHING', [rid, p]);
        }
      }
    }
    for (const c of ['Membership subscription', 'Donation', 'Contribution', 'Fundraising', 'Other income']) {
      Db.exec("INSERT INTO financial_categories(name, direction) VALUES (?, 'income') ON CONFLICT DO NOTHING", [c]);
    }
    for (const c of ['Event costs', 'Administration', 'Travel', 'Outreach and charity', 'Printing and communication', 'Other expense']) {
      Db.exec("INSERT INTO financial_categories(name, direction) VALUES (?, 'expense') ON CONFLICT DO NOTHING", [c]);
    }
    ['Constitution', 'Policies', 'Newsletters', 'Publications', 'Forms', 'Other'].forEach((c, i) => {
      Db.exec('INSERT INTO document_categories(name, sort_order) VALUES (?,?) ON CONFLICT DO NOTHING', [c, i]);
    });
    const pages: Record<string, string> = { history: 'Our history', vision: 'Vision', mission: 'Mission', objectives: 'Objectives', contact: 'Contact information' };
    for (const [k, t] of Object.entries(pages)) {
      Db.exec('INSERT INTO org_info(page_key, title, body, updated_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [k, t, 'Content to be supplied by the organisation.', now()]);
    }
    if (!Number(Db.val('SELECT COUNT(*) FROM org_units'))) {
      const typeId = Number(Db.val("SELECT id FROM org_unit_types WHERE name = 'National'"));
      createUnit(typeId, null, 'National Office', 'NAT');
    }
  });
}

export async function createAdmin(email: string, name: string, password: string): Promise<number> {
  const v = validate({ email, password, name }, { email: 'required|email', password: 'required|password', name: 'required|string|max:120' });
  if (Db.one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [v.email])) {
    throw new ApiError(422, 'A user with that email already exists.');
  }
  const hash = await hashPassword(v.password);
  return Db.tx(() => {
    const uid = Db.insert('users', { email: v.email, full_name: v.name, password_hash: hash });
    const role = Number(Db.val("SELECT id FROM roles WHERE slug = 'super_admin'"));
    Db.insert('role_assignments', { user_id: uid, role_id: role, org_unit_id: rootUnitId() });
    const sp = String(v.name).indexOf(' ');
    Members.createRecord({
      first_name: sp < 0 ? v.name : v.name.slice(0, sp), last_name: sp < 0 ? '-' : v.name.slice(sp + 1), email: v.email,
      org_unit_id: rootUnitId(), status: 'active',
    }, uid);
    Audit.log({ id: uid }, 'setup.admin_created', 'user', uid);
    return uid;
  });
}

/** Small deterministic generator for development data. */
function seeded(seed: number): (min: number, max: number) => number {
  let a = seed >>> 0;
  return (min, max) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return min + Math.floor(r * (max - min + 1));
  };
}

/** Clearly identified DEVELOPMENT data. Refuses to run in production. */
export async function seedDev(password = 'DevPass2026'): Promise<{ units: Record<string, number> }> {
  if (Config.get('APP_ENV') === 'production') throw new Error('Refusing to seed development data in production.');
  const hash = await hashPassword(password);
  const type = (n: string) => Number(Db.val('SELECT id FROM org_unit_types WHERE name = ?', [n]));
  const nat = rootUnitId();
  const units: Record<string, number> = {};
  type Node = [string, string, Node[]?];
  const tree: Node[] = [
    ['DEV Province North', 'DVPN', [['DEV District Alpha', 'DVDA', [['DEV Section Grace', 'DVBG'], ['DEV Section Hope', 'DVBH']]], ['DEV District Beta', 'DVDB', [['DEV Section Faith', 'DVBF']]]]],
    ['DEV Province South', 'DVPS', [['DEV District Gamma', 'DVDG', [['DEV Section Joy', 'DVBJ']]]]],
  ];
  const rnd = seeded(2026);
  Db.tx(() => {
    const walk = (nodes: Node[], parent: number, depth: number) => {
      for (const n of nodes) {
        const t = type(['Province', 'District', 'Section'][depth]);
        const id = Number(Db.val('SELECT id FROM org_units WHERE code = ?', [n[1]])) || createUnit(t, parent, n[0], n[1]);
        units[n[1]] = id;
        if (n[2]?.length) walk(n[2], id, depth + 1);
      }
    };
    walk(tree, nat, 0);
    const make = (email: string, first: string, last: string, unitCode: string, role: string | null, status = 'active') => {
      if (Db.one('SELECT id FROM users WHERE lower(email) = lower(?)', [email])) return;
      const uid = Db.insert('users', { email, full_name: `${first} ${last}`, password_hash: hash });
      Members.createRecord({ first_name: first, last_name: last, email, org_unit_id: units[unitCode], status, joined_on: addDays(today(), -rnd(30, 900)) }, uid);
      for (const slug of [role, 'member']) {
        if (slug) Db.insert('role_assignments', { user_id: uid, role_id: Db.val('SELECT id FROM roles WHERE slug = ?', [slug]), org_unit_id: units[unitCode] });
      }
    };
    make('dev.national@example.test', 'Nomsa', 'Dube', 'DVPN', null);
    Db.exec('DELETE FROM role_assignments WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower(?))', ['dev.national@example.test']);
    Db.insert('role_assignments', {
      user_id: Db.val("SELECT id FROM users WHERE email = 'dev.national@example.test'"),
      role_id: Db.val("SELECT id FROM roles WHERE slug = 'national_admin'"),
      org_unit_id: nat,
    });
    make('dev.provincial@example.test', 'Tendai', 'Moyo', 'DVPN', 'provincial_admin');
    make('dev.district@example.test', 'Ruth', 'Ncube', 'DVDA', 'district_admin');
    make('dev.branch@example.test', 'Grace', 'Chikwanha', 'DVBG', 'branch_admin');
    make('dev.treasurer@example.test', 'Esther', 'Sibanda', 'DVBG', 'treasurer');
    const first = ['Mary', 'Ruth', 'Sarah', 'Naomi', 'Lydia', 'Priscilla', 'Rachel', 'Hannah', 'Dorcas', 'Tabitha', 'Joyce', 'Patience', 'Chipo', 'Rudo', 'Tsitsi'];
    const last = ['Moyo', 'Ncube', 'Dube', 'Sibanda', 'Mutasa', 'Chuma', 'Banda', 'Phiri', 'Gumbo', 'Zulu', 'Mhlanga', 'Ndlovu'];
    const codes = ['DVBG', 'DVBH', 'DVBF', 'DVBJ'];
    for (let i = 1; i <= 28; i++) {
      make(`dev.member${i}@example.test`, first[rnd(0, 14)], last[rnd(0, 11)], codes[i % 4], null, i % 9 === 0 ? 'inactive' : i % 13 === 0 ? 'pending' : 'active');
    }
  });
  return { units };
}

export const Setup = { migrate, seedSystem, createUnit, rootUnitId, createAdmin, seedDev, roles, PERMISSIONS, ROLE_DESCRIPTIONS };
