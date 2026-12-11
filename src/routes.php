<?php
declare(strict_types=1);

use App\Controllers\{CronController, AuthController, CommsController, ContentController, DirectoryController, EventController, FinanceController, MemberController, OrgController, PrayerController, PublicController, ReportController, SubmissionController, UserController};
use App\Core\Router;

return function (Router $r): void {
    $pub = ['public' => true];

    // Public
    $r->add('GET', '/health', [AuthController::class, 'health'], $pub);
    $r->add('GET', '/cron/run', [CronController::class, 'run'], $pub);
    $r->add('POST', '/auth/register', [AuthController::class, 'register'], $pub + ['limit' => ['register-route', 20, 3600]]);
    $r->add('POST', '/auth/login', [AuthController::class, 'login'], $pub);
    $r->add('POST', '/auth/forgot-password', [AuthController::class, 'forgot'], $pub);
    $r->add('POST', '/auth/reset-password', [AuthController::class, 'reset'], $pub + ['limit' => ['reset', 20, 3600]]);
    $r->add('GET', '/public/units', [AuthController::class, 'publicUnits'], $pub);
    $r->add('GET', '/public/verify/{token}', [MemberController::class, 'verify'], $pub + ['limit' => ['verify', 60, 60]]);

    // Without signing in: only items a leader marked "Show without sign-in"
    $r->add('GET', '/public/news', [PublicController::class, 'news'], $pub);
    $r->add('GET', '/public/news/{id}', [PublicController::class, 'newsShow'], $pub);
    $r->add('GET', '/public/news/{id}/files/{file}', [PublicController::class, 'newsFile'], $pub);
    $r->add('GET', '/public/events', [PublicController::class, 'events'], $pub);
    $r->add('GET', '/public/events/{id}', [PublicController::class, 'eventShow'], $pub);
    $r->add('POST', '/public/events/{id}/register', [PublicController::class, 'register'], $pub + ['limit' => ['guest-register', 10, 3600]]);
    $r->add('GET', '/public/registrations/{token}', [PublicController::class, 'cancel'], $pub + ['limit' => ['guest-cancel', 30, 3600]]);
    $r->add('DELETE', '/public/registrations/{token}', [PublicController::class, 'cancel'], $pub + ['limit' => ['guest-cancel', 30, 3600]]);
    $r->add('GET', '/public/documents', [PublicController::class, 'documents'], $pub);
    $r->add('GET', '/public/documents/{id}/file', [PublicController::class, 'documentFile'], $pub);
    $r->add('GET', '/public/document-categories', [ContentController::class, 'categories'], $pub);

    // Session / profile (any signed-in user)
    $r->add('POST', '/auth/logout', [AuthController::class, 'logout']);
    $r->add('GET', '/me', [AuthController::class, 'me']);
    $r->add('PATCH', '/me', [AuthController::class, 'updateMe']);
    $r->add('POST', '/me/password', [AuthController::class, 'changePassword']);
    $r->add('POST', '/me/photo', [AuthController::class, 'myPhoto']);
    $r->add('GET', '/me/sessions', [AuthController::class, 'sessions']);
    $r->add('DELETE', '/me/sessions/{id}', [AuthController::class, 'revokeSession']);
    $r->add('POST', '/me/device-token', [AuthController::class, 'deviceToken']);
    $r->add('GET', '/me/card', [MemberController::class, 'myCard']);

    // Member app
    $r->add('GET', '/feed', [CommsController::class, 'feed']);
    $r->add('GET', '/feed/{id}', [CommsController::class, 'feedShow']);
    $r->add('GET', '/notifications', [CommsController::class, 'notifications']);
    $r->add('POST', '/notifications/read-all', [CommsController::class, 'readAllNotifications']);
    $r->add('POST', '/notifications/{id}/read', [CommsController::class, 'readNotification']);
    $r->add('GET', '/events', [EventController::class, 'memberList']);
    $r->add('GET', '/events/history', [EventController::class, 'memberHistory']);
    $r->add('POST', '/events/{id}/register', [EventController::class, 'register']);
    $r->add('DELETE', '/events/{id}/register', [EventController::class, 'unregister']);
    $r->add('GET', '/summaries', [FinanceController::class, 'memberSummaries']);
    $r->add('GET', '/info', [OrgController::class, 'info']);
    $r->add('GET', '/leadership', [OrgController::class, 'leadership']);
    $r->add('GET', '/documents', [ContentController::class, 'documents']);
    $r->add('GET', '/document-categories', [ContentController::class, 'categories']);
    $r->add('GET', '/attachments/{id}', [CommsController::class, 'download']);

    // Member directory (opt-in) and prayer requests
    $r->add('GET', '/directory', [DirectoryController::class, 'index']);
    $r->add('GET', '/me/directory', [DirectoryController::class, 'settings']);
    $r->add('PUT', '/me/directory', [DirectoryController::class, 'updateSettings']);
    $r->add('GET', '/prayers', [PrayerController::class, 'index']);
    $r->add('POST', '/prayers', [PrayerController::class, 'create'], ['limit' => ['prayer-create', 20, 3600]]);
    $r->add('POST', '/prayers/{id}/pray', [PrayerController::class, 'pray']);
    $r->add('DELETE', '/prayers/{id}/pray', [PrayerController::class, 'unpray']);
    $r->add('POST', '/prayers/{id}/answered', [PrayerController::class, 'answered']);
    $r->add('DELETE', '/prayers/{id}', [PrayerController::class, 'destroy']);

    // Submissions: any signed-in user proposes news, an event or a document; an approver publishes it
    $r->add('POST', '/submissions', [SubmissionController::class, 'create'], ['limit' => ['submission-create', 30, 3600]]);
    $r->add('GET', '/submissions/mine', [SubmissionController::class, 'mine']);
    $r->add('DELETE', '/submissions/{id}', [SubmissionController::class, 'withdraw']);

    // Admin: organisation
    $r->add('GET', '/admin/units', [OrgController::class, 'units']);
    $r->add('GET', '/admin/unit-types', [OrgController::class, 'types']);
    $r->add('POST', '/admin/unit-types', [OrgController::class, 'createType']);
    $r->add('POST', '/admin/units', [OrgController::class, 'createUnit']);
    $r->add('PATCH', '/admin/units/{id}', [OrgController::class, 'updateUnit']);
    $r->add('POST', '/admin/units/{id}/move', [OrgController::class, 'moveUnit']);
    $r->add('DELETE', '/admin/units/{id}', [OrgController::class, 'deleteUnit']);
    $r->add('PUT', '/admin/info/{key}', [OrgController::class, 'updateInfo'], ['perm' => 'info.manage']);

    // Admin: users and roles
    $r->add('GET', '/admin/users', [UserController::class, 'index'], ['perm' => 'users.manage']);
    $r->add('POST', '/admin/users', [UserController::class, 'create'], ['perm' => 'users.manage']);
    $r->add('PATCH', '/admin/users/{id}', [UserController::class, 'update'], ['perm' => 'users.manage']);
    $r->add('DELETE', '/admin/users/{id}', [UserController::class, 'destroy'], ['perm' => 'users.manage']);
    $r->add('POST', '/admin/users/{id}/roles', [UserController::class, 'assign'], ['perm' => 'users.manage']);
    $r->add('DELETE', '/admin/role-assignments/{id}', [UserController::class, 'unassign'], ['perm' => 'users.manage']);
    $r->add('GET', '/admin/roles', [UserController::class, 'roles'], ['perm' => 'users.manage']);
    $r->add('GET', '/admin/permissions', [UserController::class, 'permissions'], ['perm' => 'users.manage']);
    $r->add('PUT', '/admin/roles/{id}/permissions', [UserController::class, 'setRolePermissions'], ['perm' => 'roles.manage']);

    // Admin: members
    $r->add('GET', '/admin/members', [MemberController::class, 'index'], ['perm' => 'members.view']);
    $r->add('GET', '/admin/members/stats', [MemberController::class, 'stats'], ['perm' => 'members.view']);
    $r->add('GET', '/admin/members/export', [MemberController::class, 'export'], ['perm' => 'members.export']);
    $r->add('POST', '/admin/members/import', [MemberController::class, 'import'], ['perm' => 'members.import']);
    $r->add('POST', '/admin/members', [MemberController::class, 'create'], ['perm' => 'members.manage']);
    $r->add('GET', '/admin/members/{id}', [MemberController::class, 'show'], ['perm' => 'members.view']);
    $r->add('PATCH', '/admin/members/{id}', [MemberController::class, 'update'], ['perm' => 'members.manage']);
    $r->add('DELETE', '/admin/members/{id}', [MemberController::class, 'destroy'], ['perm' => 'members.manage']);
    $r->add('POST', '/admin/members/{id}/photo', [MemberController::class, 'photo'], ['perm' => 'members.manage']);
    $r->add('POST', '/admin/members/{id}/card/reissue', [MemberController::class, 'reissueCard'], ['perm' => 'members.manage']);

    // Admin: announcements
    $r->add('GET', '/admin/announcements', [CommsController::class, 'adminList'], ['perm' => 'announcements.manage']);
    $r->add('POST', '/admin/announcements', [CommsController::class, 'create'], ['perm' => 'announcements.manage']);
    $r->add('GET', '/admin/announcements/{id}', [CommsController::class, 'adminShow'], ['perm' => 'announcements.manage']);
    $r->add('PATCH', '/admin/announcements/{id}', [CommsController::class, 'update'], ['perm' => 'announcements.manage']);
    $r->add('POST', '/admin/announcements/{id}/publish', [CommsController::class, 'publish'], ['perm' => 'announcements.manage']);
    $r->add('POST', '/admin/announcements/{id}/archive', [CommsController::class, 'archive'], ['perm' => 'announcements.manage']);
    $r->add('POST', '/admin/announcements/{id}/attachments', [CommsController::class, 'attach'], ['perm' => 'announcements.manage']);

    // Admin: events
    $r->add('GET', '/admin/events', [EventController::class, 'adminList'], ['perm' => 'events.manage']);
    $r->add('POST', '/admin/events', [EventController::class, 'create'], ['perm' => 'events.manage']);
    $r->add('GET', '/admin/events/{id}', [EventController::class, 'adminShow'], ['perm' => 'events.manage']);
    $r->add('PATCH', '/admin/events/{id}', [EventController::class, 'update'], ['perm' => 'events.manage']);
    $r->add('GET', '/admin/events/{id}/registrations', [EventController::class, 'registrations'], ['perm' => 'events.manage']);
    $r->add('POST', '/admin/events/{id}/checkin', [EventController::class, 'checkin'], ['perm' => 'events.checkin']);
    $r->add('GET', '/admin/events/{id}/report', [EventController::class, 'report'], ['perm' => 'events.manage']);

    // Admin: finance (confidential)
    $r->add('GET', '/admin/finance/categories', [FinanceController::class, 'categories'], ['perm' => 'finance.view']);
    $r->add('GET', '/admin/finance/transactions', [FinanceController::class, 'index'], ['perm' => 'finance.view']);
    $r->add('POST', '/admin/finance/transactions', [FinanceController::class, 'create'], ['perm' => 'finance.record']);
    $r->add('GET', '/admin/finance/transactions/{id}', [FinanceController::class, 'show'], ['perm' => 'finance.view']);
    $r->add('POST', '/admin/finance/transactions/{id}/decision', [FinanceController::class, 'decide'], ['perm' => 'finance.approve']);
    $r->add('POST', '/admin/finance/transactions/{id}/correct', [FinanceController::class, 'correct'], ['perm' => 'finance.correct']);
    $r->add('POST', '/admin/finance/transactions/{id}/proof', [FinanceController::class, 'attachProof'], ['perm' => 'finance.record']);
    $r->add('GET', '/admin/finance/pending-count', [FinanceController::class, 'pendingCount'], ['perm' => 'finance.approve']);
    $r->add('GET', '/admin/finance/statement', [FinanceController::class, 'statement'], ['perm' => 'finance.view']);
    $r->add('GET', '/admin/finance/export', [FinanceController::class, 'export'], ['perm' => 'finance.export']);
    $r->add('GET', '/admin/finance/obligations', [FinanceController::class, 'obligations'], ['perm' => 'finance.view']);
    $r->add('POST', '/admin/finance/obligations', [FinanceController::class, 'createObligation'], ['perm' => 'finance.record']);
    $r->add('GET', '/admin/finance/summaries', [FinanceController::class, 'adminSummaries'], ['perm' => 'finance.publish']);
    $r->add('POST', '/admin/finance/summaries', [FinanceController::class, 'publishSummary'], ['perm' => 'finance.publish']);
    $r->add('POST', '/admin/finance/summaries/{id}/unpublish', [FinanceController::class, 'unpublishSummary'], ['perm' => 'finance.publish']);

    // Admin: prayer moderation
    $r->add('GET', '/admin/prayers', [PrayerController::class, 'adminList'], ['perm' => 'prayers.moderate']);
    $r->add('GET', '/admin/prayers/pending-count', [PrayerController::class, 'pendingCount'], ['perm' => 'prayers.moderate']);
    $r->add('POST', '/admin/prayers/{id}/moderate', [PrayerController::class, 'moderate'], ['perm' => 'prayers.moderate']);

    // Admin: approving member submissions
    $r->add('GET', '/admin/submissions', [SubmissionController::class, 'adminList'], ['perm' => 'content.approve']);
    $r->add('GET', '/admin/submissions/pending-count', [SubmissionController::class, 'pendingCount'], ['perm' => 'content.approve']);
    $r->add('POST', '/admin/submissions/{id}/review', [SubmissionController::class, 'review'], ['perm' => 'content.approve']);

    // Admin: documents, reports, audit
    $r->add('POST', '/admin/documents', [ContentController::class, 'upload'], ['perm' => 'documents.manage']);
    $r->add('PATCH', '/admin/documents/{id}', [ContentController::class, 'update'], ['perm' => 'documents.manage']);
    $r->add('DELETE', '/admin/documents/{id}', [ContentController::class, 'destroy'], ['perm' => 'documents.manage']);
    $r->add('GET', '/admin/reports/dashboard', [ReportController::class, 'dashboard'], ['perm' => 'reports.view']);
    $r->add('GET', '/admin/audit', [ReportController::class, 'audit'], ['perm' => 'audit.view']);
};
