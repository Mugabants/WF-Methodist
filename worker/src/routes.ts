// API routes under /api/v1, identical to src/routes.php.
import type { Handler } from './controllers/base';
import * as A from './controllers/auth';
import * as M from './controllers/members';
import * as O from './controllers/org';
import * as C from './controllers/comms';
import * as E from './controllers/events';
import * as F from './controllers/finance';
import * as P from './controllers/prayers';
import * as S from './controllers/submissions';

export interface RouteOpts {
  public?: boolean;
  perm?: string;
  limit?: [string, number, number];
}
export interface Route {
  method: string;
  re: RegExp;
  handler: Handler;
  opts: RouteOpts;
}

export const routes: Route[] = [];

function add(method: string, pattern: string, handler: Handler, opts: RouteOpts = {}): void {
  const re = new RegExp('^' + pattern.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)') + '$');
  routes.push({ method, re, handler, opts });
}

const pub: RouteOpts = { public: true };
const perm = (p: string): RouteOpts => ({ perm: p });

// Public
add('GET', '/health', A.health, pub);
add('GET', '/cron/run', A.cron, pub);
add('POST', '/auth/register', A.register, { ...pub, limit: ['register-route', 20, 3600] });
add('POST', '/auth/login', A.login, pub);
add('POST', '/auth/forgot-password', A.forgot, pub);
add('POST', '/auth/reset-password', A.reset, { ...pub, limit: ['reset', 20, 3600] });
add('GET', '/public/units', A.publicUnits, pub);
add('GET', '/public/verify/{token}', M.verify, { ...pub, limit: ['verify', 60, 60] });

// Without signing in: only items a leader marked "Show without sign-in"
add('GET', '/public/news', E.publicNews, pub);
add('GET', '/public/news/{id}', E.publicNewsShow, pub);
add('GET', '/public/news/{id}/files/{file}', E.publicNewsFile, pub);
add('GET', '/public/events', E.publicEvents, pub);
add('GET', '/public/events/{id}', E.publicEventShow, pub);
add('POST', '/public/events/{id}/register', E.publicRegister, { ...pub, limit: ['guest-register', 10, 3600] });
add('GET', '/public/registrations/{token}', E.publicCancel, { ...pub, limit: ['guest-cancel', 30, 3600] });
add('DELETE', '/public/registrations/{token}', E.publicCancel, { ...pub, limit: ['guest-cancel', 30, 3600] });
add('GET', '/public/documents', E.publicDocuments, pub);
add('GET', '/public/documents/{id}/file', E.publicDocumentFile, pub);
add('GET', '/public/document-categories', C.categories, pub);

// Session / profile (any signed-in user)
add('POST', '/auth/logout', A.logout);
add('GET', '/me', A.me);
add('PATCH', '/me', A.updateMe);
add('POST', '/me/password', A.changePassword);
add('POST', '/me/photo', A.myPhoto);
add('GET', '/me/sessions', A.sessions);
add('DELETE', '/me/sessions/{id}', A.revokeSession);
add('POST', '/me/device-token', A.deviceToken);
add('GET', '/me/card', M.myCard);

// Member app
add('GET', '/feed', C.feed);
add('GET', '/feed/{id}', C.feedShow);
add('GET', '/notifications', C.notifications);
add('POST', '/notifications/read-all', C.readAllNotifications);
add('POST', '/notifications/{id}/read', C.readNotification);
add('GET', '/events', E.memberList);
add('GET', '/events/history', E.memberHistory);
add('POST', '/events/{id}/register', E.register);
add('DELETE', '/events/{id}/register', E.unregister);
add('GET', '/summaries', F.memberSummaries);
add('GET', '/info', O.info);
add('GET', '/leadership', O.leadership);
add('GET', '/documents', C.documents);
add('GET', '/document-categories', C.categories);
add('GET', '/attachments/{id}', C.download);

// Member directory (opt-in) and prayer requests
add('GET', '/directory', M.directory);
add('GET', '/me/directory', M.directorySettings);
add('PUT', '/me/directory', M.updateDirectorySettings);
add('GET', '/prayers', P.index);
add('POST', '/prayers', P.create, { limit: ['prayer-create', 20, 3600] });
add('POST', '/prayers/{id}/pray', P.pray);
add('DELETE', '/prayers/{id}/pray', P.unpray);
add('POST', '/prayers/{id}/answered', P.answered);
add('DELETE', '/prayers/{id}', P.destroy);

// Submissions
add('POST', '/submissions', S.create, { limit: ['submission-create', 30, 3600] });
add('GET', '/submissions/mine', S.mine);
add('DELETE', '/submissions/{id}', S.withdraw);

// Admin: organisation
add('GET', '/admin/units', O.units);
add('GET', '/admin/unit-types', O.types);
add('POST', '/admin/unit-types', O.createType);
add('POST', '/admin/units', O.createUnit);
add('PATCH', '/admin/units/{id}', O.updateUnit);
add('POST', '/admin/units/{id}/move', O.moveUnit);
add('DELETE', '/admin/units/{id}', O.deleteUnit);
add('PUT', '/admin/info/{key}', O.updateInfo, perm('info.manage'));

// Admin: users and roles
add('GET', '/admin/users', O.userIndex, perm('users.manage'));
add('POST', '/admin/users', O.userCreate, perm('users.manage'));
add('PATCH', '/admin/users/{id}', O.userUpdate, perm('users.manage'));
add('DELETE', '/admin/users/{id}', O.userDestroy, perm('users.manage'));
add('POST', '/admin/users/{id}/roles', O.assign, perm('users.manage'));
add('DELETE', '/admin/role-assignments/{id}', O.unassign, perm('users.manage'));
add('GET', '/admin/roles', O.roles, perm('users.manage'));
add('GET', '/admin/permissions', O.permissions, perm('users.manage'));
add('PUT', '/admin/roles/{id}/permissions', O.setRolePermissions, perm('roles.manage'));

// Admin: members
add('GET', '/admin/members', M.index, perm('members.view'));
add('GET', '/admin/members/stats', M.stats, perm('members.view'));
add('GET', '/admin/members/export', M.exportCsv, perm('members.export'));
add('POST', '/admin/members/import', M.importCsv, perm('members.import'));
add('POST', '/admin/members', M.create, perm('members.manage'));
add('GET', '/admin/members/{id}', M.show, perm('members.view'));
add('PATCH', '/admin/members/{id}', M.update, perm('members.manage'));
add('DELETE', '/admin/members/{id}', M.destroy, perm('members.manage'));
add('POST', '/admin/members/{id}/photo', M.photo, perm('members.manage'));
add('POST', '/admin/members/{id}/card/reissue', M.reissueCard, perm('members.manage'));

// Admin: announcements
add('GET', '/admin/announcements', C.adminList, perm('announcements.manage'));
add('POST', '/admin/announcements', C.create, perm('announcements.manage'));
add('GET', '/admin/announcements/{id}', C.adminShow, perm('announcements.manage'));
add('PATCH', '/admin/announcements/{id}', C.update, perm('announcements.manage'));
add('POST', '/admin/announcements/{id}/publish', C.publish, perm('announcements.manage'));
add('POST', '/admin/announcements/{id}/archive', C.archive, perm('announcements.manage'));
add('POST', '/admin/announcements/{id}/attachments', C.attach, perm('announcements.manage'));

// Admin: events
add('GET', '/admin/events', E.adminList, perm('events.manage'));
add('POST', '/admin/events', E.create, perm('events.manage'));
add('GET', '/admin/events/{id}', E.adminShow, perm('events.manage'));
add('PATCH', '/admin/events/{id}', E.update, perm('events.manage'));
add('GET', '/admin/events/{id}/registrations', E.registrations, perm('events.manage'));
add('POST', '/admin/events/{id}/checkin', E.checkin, perm('events.checkin'));
add('GET', '/admin/events/{id}/report', E.report, perm('events.manage'));

// Admin: finance (confidential)
add('GET', '/admin/finance/categories', F.categories, perm('finance.view'));
add('GET', '/admin/finance/transactions', F.index, perm('finance.view'));
add('POST', '/admin/finance/transactions', F.create, perm('finance.record'));
add('GET', '/admin/finance/transactions/{id}', F.show, perm('finance.view'));
add('POST', '/admin/finance/transactions/{id}/decision', F.decide, perm('finance.approve'));
add('POST', '/admin/finance/transactions/{id}/correct', F.correct, perm('finance.correct'));
add('POST', '/admin/finance/transactions/{id}/proof', F.attachProof, perm('finance.record'));
add('GET', '/admin/finance/pending-count', F.pendingCount, perm('finance.approve'));
add('GET', '/admin/finance/statement', F.statement, perm('finance.view'));
add('GET', '/admin/finance/export', F.exportFile, perm('finance.export'));
add('GET', '/admin/finance/obligations', F.obligations, perm('finance.view'));
add('POST', '/admin/finance/obligations', F.createObligation, perm('finance.record'));
add('GET', '/admin/finance/summaries', F.adminSummaries, perm('finance.publish'));
add('POST', '/admin/finance/summaries', F.publishSummary, perm('finance.publish'));
add('POST', '/admin/finance/summaries/{id}/unpublish', F.unpublishSummary, perm('finance.publish'));

// Admin: prayer moderation
add('GET', '/admin/prayers', P.adminList, perm('prayers.moderate'));
add('GET', '/admin/prayers/pending-count', P.pendingCount, perm('prayers.moderate'));
add('POST', '/admin/prayers/{id}/moderate', P.moderate, perm('prayers.moderate'));

// Admin: approving member submissions
add('GET', '/admin/submissions', S.adminList, perm('content.approve'));
add('GET', '/admin/submissions/pending-count', S.pendingCount, perm('content.approve'));
add('POST', '/admin/submissions/{id}/review', S.review, perm('content.approve'));

// Admin: documents, reports, audit
add('POST', '/admin/documents', C.uploadDocument, perm('documents.manage'));
add('PATCH', '/admin/documents/{id}', C.updateDocument, perm('documents.manage'));
add('DELETE', '/admin/documents/{id}', C.destroyDocument, perm('documents.manage'));
add('GET', '/admin/reports/dashboard', P.dashboard, perm('reports.view'));
add('GET', '/admin/audit', P.audit, perm('audit.view'));
