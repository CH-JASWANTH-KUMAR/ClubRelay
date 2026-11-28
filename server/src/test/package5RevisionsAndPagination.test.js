import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  Approval,
  Campus,
  Club,
  ClubInvitation,
  ClubJoinRequest,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Contact,
  Decision,
  Event,
  KnowledgeItem,
  KnowledgeRevision,
  Notification,
  User,
} from '../models/index.js';
import { migrateKnowledgeRevisions } from '../services/knowledgeRevisionMigrationService.js';

describe('Package 5: KnowledgeRevision Extraction, Migration & Complete Pagination', () => {
  let campus;
  let term;
  let clubA;
  let clubB;
  let ownerA;
  let ownerB;
  let facultyA;

  async function loginCookie(email) {
    const res = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    await disconnectDB();
  });

  beforeEach(async () => {
    await Promise.all([
      KnowledgeRevision.deleteMany({}),
      KnowledgeItem.deleteMany({}),
      Contact.deleteMany({}),
      Decision.deleteMany({}),
      Notification.deleteMany({}),
      Approval.deleteMany({}),
      Event.deleteMany({}),
      ClubInvitation.deleteMany({}),
      ClubJoinRequest.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campus = await Campus.create({
      name: 'Pacific Scalability Campus',
      slug: 'psu-scale',
      domain: 'psuscale.edu',
    });

    term = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: '2026-2027',
      startDate: new Date('2026-08-01'),
      endDate: new Date('2027-07-31'),
      isCurrent: true,
    });

    const passwordHash = await User.hashPassword('Password123!');
    [ownerA, ownerB, facultyA] = await User.create([
      {
        campusId: campus._id,
        fullName: 'Alice Knowledge',
        email: 'alice@psuscale.edu',
        passwordHash,
        campusRole: 'STUDENT',
        isActive: true,
        isEmailVerified: true,
      },
      {
        campusId: campus._id,
        fullName: 'Bob Other',
        email: 'bob@psuscale.edu',
        passwordHash,
        campusRole: 'STUDENT',
        isActive: true,
        isEmailVerified: true,
      },
      {
        campusId: campus._id,
        fullName: 'Dr. Faculty',
        email: 'faculty@psuscale.edu',
        passwordHash,
        campusRole: 'FACULTY_COORDINATOR',
        isActive: true,
        isEmailVerified: true,
      },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Systems Club A',
      code: 'SYSA',
      slug: 'sysa',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerA._id,
      facultyCoordinatorId: facultyA._id,
      activeTermId: term._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Media Club B',
      code: 'MEDB',
      slug: 'medb',
      category: 'CULTURAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerB._id,
      activeTermId: term._id,
    });

    const [cmA, cmB] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: ownerA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, userId: ownerB._id, status: 'ACTIVE' },
    ]);

    const fullPerms = [
      'club.view_overview',
      'knowledge.view',
      'knowledge.create',
      'knowledge.edit',
      'knowledge.delete',
      'contacts.view',
      'decisions.view',
      'members.view',
      'members.invite',
      'members.approve_requests',
    ];
    const [posA, posB] = await ClubPosition.create([
      { campusId: campus._id, clubId: clubA._id, name: 'Lead A', slug: 'lead-a', permissions: fullPerms },
      { campusId: campus._id, clubId: clubB._id, name: 'Lead B', slug: 'lead-b', permissions: fullPerms },
    ]);
    await ClubPositionAssignment.create([
      { campusId: campus._id, clubId: clubA._id, membershipId: cmA._id, userId: ownerA._id, positionId: posA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, membershipId: cmB._id, userId: ownerB._id, positionId: posB._id, status: 'ACTIVE' },
    ]);
  });

  it('extracts KnowledgeRevision snapshots cleanly, skips no-op updates, enforces optimistic locking, and blocks cross-club access', async () => {
    const cookieA = await loginCookie(ownerA.email);
    const cookieB = await loginCookie(ownerB.email);

    // 1. Create initializes v1 revision in KnowledgeRevision with empty embedded revisionHistory
    const createRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/knowledge`)
      .set('Cookie', cookieA)
      .send({
        title: 'Onboarding Playbook',
        category: 'SOP',
        content: 'Initial playbook step one and two.',
        tags: ['Ops'],
      });
    expect(createRes.status).toBe(201);
    const itemId = createRes.body.data.item._id;
    expect(createRes.body.data.item.version).toBe(1);

    const dbAfterCreate = await KnowledgeItem.findById(itemId).lean();
    expect(dbAfterCreate.revisionHistory).toHaveLength(0);
    expect(await KnowledgeRevision.countDocuments({ knowledgeItemId: itemId })).toBe(1);

    // 2. No-op update does NOT create a new revision or bump version
    const noopRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}`)
      .set('Cookie', cookieA)
      .send({
        content: 'Initial playbook step one and two.',
        changeSummary: 'Touching without changes',
      });
    expect(noopRes.status).toBe(200);
    expect(noopRes.body.data.unchanged).toBe(true);
    expect(noopRes.body.data.item.version).toBe(1);
    expect(await KnowledgeRevision.countDocuments({ knowledgeItemId: itemId })).toBe(1);

    // 3. Genuine edits create separate normalized revisions without growing KnowledgeItem.revisionHistory
    const edit1 = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}`)
      .set('Cookie', cookieA)
      .send({
        content: 'Updated playbook v2 with vendor checklist.',
        changeSummary: 'Added vendor checklist',
        expectedVersion: 1,
      });
    expect(edit1.status).toBe(200);
    expect(edit1.body.data.item.version).toBe(2);

    const edit2 = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}`)
      .set('Cookie', cookieA)
      .send({
        content: 'Updated playbook v3 with security briefing.',
        changeSummary: 'Added security briefing',
        expectedVersion: 2,
      });
    expect(edit2.status).toBe(200);
    expect(edit2.body.data.item.version).toBe(3);

    const dbAfterEdits = await KnowledgeItem.findById(itemId).lean();
    expect(dbAfterEdits.revisionHistory).toHaveLength(0);
    expect(await KnowledgeRevision.countDocuments({ knowledgeItemId: itemId })).toBe(3);

    // 4. Stale expectedVersion returns 409 VERSION_CONFLICT
    const conflictRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}`)
      .set('Cookie', cookieA)
      .send({
        content: 'Stale overwrite attempt from outdated browser tab.',
        changeSummary: 'Stale write',
        expectedVersion: 2,
      });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('VERSION_CONFLICT');

    // 5. Paginated revision list + single snapshot fetch + cross-club isolation
    const revPage1 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}/revisions?page=1&limit=2`)
      .set('Cookie', cookieA);
    expect(revPage1.status).toBe(200);
    expect(revPage1.body.data.revisions).toHaveLength(2);
    expect(revPage1.body.data.pagination.total).toBe(3);
    expect(revPage1.body.data.pagination.totalPages).toBe(2);

    const revId = revPage1.body.data.revisions[0]._id;
    const revDetail = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/knowledge/${itemId}/revisions/${revId}`)
      .set('Cookie', cookieA);
    expect(revDetail.status).toBe(200);
    expect(revDetail.body.data.revision.previousContent).toBeTruthy();

    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubB._id}/knowledge/${itemId}/revisions`)
          .set('Cookie', cookieB)
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubB._id}/knowledge/${itemId}/revisions/${revId}`)
          .set('Cookie', cookieB)
      ).status
    ).toBe(404);
  });

  it('migrates large embedded revision histories safely, preserves metadata, is idempotent, and isolates conflicting items', async () => {
    const bigPayload = 'X'.repeat(4096);
    const largeHistory = Array.from({ length: 120 }, (_, i) => ({
      version: i + 1,
      editedById: ownerA._id,
      editedAt: new Date(Date.UTC(2025, 0, 1 + i)),
      changeSummary: `Historical import v${i + 1}`,
      previousContent: `Snapshot_${i + 1}_${bigPayload}`,
    }));

    const largeItem = await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: term._id,
      authorId: ownerA._id,
      title: 'Multi-Year Large Playbook',
      category: 'EVENT_PLAYBOOK',
      content: 'Current live body after 120 historical edits.',
      version: 121,
      revisionHistory: largeHistory,
    });

    const conflictingItem = await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: term._id,
      authorId: ownerA._id,
      title: 'Ambiguous Conflicting Doc',
      category: 'SOP',
      content: 'Conflicting doc current content.',
      version: 2,
      revisionHistory: [
        { version: 1, editedById: ownerA._id, changeSummary: 'Copy A', previousContent: 'A' },
        { version: 1, editedById: ownerA._id, changeSummary: 'Copy B', previousContent: 'B' },
      ],
    });

    // Dry-run mutates ZERO documents
    const dryRun = await migrateKnowledgeRevisions({ dryRun: true, apply: false });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.migratedItems).toBe(1);
    expect(dryRun.migratedRevisions).toBe(120);
    expect(dryRun.conflictingItems).toHaveLength(1);
    expect(await KnowledgeRevision.countDocuments({ knowledgeItemId: largeItem._id })).toBe(0);

    // Apply mode migrates large item and preserves conflicting embedded history untouched
    const applied = await migrateKnowledgeRevisions({ dryRun: false, apply: true, batchSize: 10 });
    expect(applied.dryRun).toBe(false);
    expect(applied.migratedItems).toBe(1);
    expect(applied.migratedRevisions).toBe(120);
    expect(applied.conflictingItems).toHaveLength(1);
    expect(applied.conflictingItems[0].knowledgeItemId).toBe(conflictingItem._id.toString());

    const migratedRevs = await KnowledgeRevision.find({ knowledgeItemId: largeItem._id })
      .sort({ version: 1 })
      .lean();
    expect(migratedRevs).toHaveLength(120);
    expect(migratedRevs[0].changedById.toString()).toBe(ownerA._id.toString());
    expect(new Date(migratedRevs[0].editedAt).toISOString()).toBe(
      new Date(Date.UTC(2025, 0, 1)).toISOString()
    );

    const refreshedLarge = await KnowledgeItem.findById(largeItem._id).lean();
    expect(refreshedLarge.revisionHistory).toHaveLength(0);
    expect(refreshedLarge.revisionCount).toBe(120);

    const refreshedConflict = await KnowledgeItem.findById(conflictingItem._id).lean();
    expect(refreshedConflict.revisionHistory).toHaveLength(2);

    // Re-running migration is strictly idempotent
    const secondRun = await migrateKnowledgeRevisions({ dryRun: false, apply: true });
    expect(secondRun.migratedRevisions).toBe(0);
    expect(await KnowledgeRevision.countDocuments({ knowledgeItemId: largeItem._id })).toBe(120);
  });

  it('enforces complete bounded pagination, tie-breaking, limit clamping, filtering, and tenant isolation across remaining list endpoints', async () => {
    const cookieA = await loginCookie(ownerA.email);
    const cookieB = await loginCookie(ownerB.email);
    const facultyCookie = await loginCookie(facultyA.email);

    // Seed 7 records across Knowledge, Contacts, Decisions, Notifications, Invitations, JoinRequests, Approvals, Events
    await KnowledgeItem.insertMany(
      Array.from({ length: 7 }, (_, i) => ({
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: term._id,
        authorId: ownerA._id,
        title: `Doc ${i + 1}`,
        category: i < 4 ? 'SOP' : 'PROCESS',
        content: `Body for paginated document ${i + 1}.`,
      }))
    );
    await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubB._id,
      academicTermId: term._id,
      authorId: ownerB._id,
      title: 'Club B Secret Doc',
      category: 'SOP',
      content: 'Confidential to Club B only.',
    });

    await Contact.insertMany(
      Array.from({ length: 7 }, (_, i) => ({
        campusId: campus._id,
        clubId: clubA._id,
        contactType: i < 5 ? 'VENDOR' : 'SPONSOR',
        organizationName: `Org ${String(i + 1).padStart(2, '0')}`,
        rating: 5,
      }))
    );

    await Decision.insertMany(
      Array.from({ length: 7 }, (_, i) => ({
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: term._id,
        recordedById: ownerA._id,
        title: `Resolution ${i + 1}`,
        summary: `Decision resolution summary number ${i + 1}.`,
        meetingDate: new Date(Date.UTC(2026, 8, 10)),
      }))
    );

    await Notification.insertMany(
      Array.from({ length: 7 }, (_, i) => ({
        campusId: campus._id,
        userId: ownerA._id,
        title: `Alert ${i + 1}`,
        message: `Message ${i + 1}`,
        isRead: i % 2 === 0,
      }))
    );

    const evtDocs = await Event.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: term._id,
        leadOrganizerId: ownerA._id,
        title: `Proposal ${i + 1}`,
        eventType: 'WORKSHOP',
        status: 'PROPOSED',
        startDate: new Date('2026-10-10'),
        endDate: new Date('2026-10-10'),
      }))
    );
    await Approval.insertMany(
      evtDocs.map((ev) => ({
        campusId: campus._id,
        clubId: clubA._id,
        eventId: ev._id,
        decision: 'PENDING',
      }))
    );

    await ClubInvitation.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        campusId: campus._id,
        clubId: clubA._id,
        invitedById: ownerA._id,
        email: `invitee${i}@psuscale.edu`,
        tokenHash: `hash_${i}_token_unique_${Date.now()}`,
        expiresAt: new Date(Date.now() + 86400000),
      }))
    );

    await ClubJoinRequest.create({
      campusId: campus._id,
      clubId: clubA._id,
      userId: ownerB._id,
      status: 'PENDING',
      message: 'Join test',
    });

    async function assertNoDupOrGapAcrossPages({ path, cookie, listKey, totalExpected }) {
      const seenIds = new Set();
      let currentPage = 1;
      let totalPages;
      do {
        const res = await request(app)
          .get(`${path}${path.includes('?') ? '&' : '?'}page=${currentPage}&limit=3`)
          .set('Cookie', cookie);
        expect(res.status).toBe(200);
        const list = res.body.data[listKey];
        const pg = res.body.data.pagination;
        expect(pg).toBeTruthy();
        expect(pg.total).toBe(totalExpected);
        totalPages = pg.totalPages;
        for (const item of list) {
          expect(seenIds.has(String(item._id))).toBe(false);
          seenIds.add(String(item._id));
        }
        currentPage += 1;
      } while (currentPage <= totalPages);

      expect(seenIds.size).toBe(totalExpected);
    }

    await assertNoDupOrGapAcrossPages({
      path: `/api/v1/clubs/${clubA._id}/knowledge`,
      cookie: cookieA,
      listKey: 'items',
      totalExpected: 7,
    });
    await assertNoDupOrGapAcrossPages({
      path: `/api/v1/clubs/${clubA._id}/contacts`,
      cookie: cookieA,
      listKey: 'contacts',
      totalExpected: 7,
    });
    await assertNoDupOrGapAcrossPages({
      path: `/api/v1/clubs/${clubA._id}/decisions`,
      cookie: cookieA,
      listKey: 'decisions',
      totalExpected: 7,
    });
    await assertNoDupOrGapAcrossPages({
      path: '/api/v1/notifications',
      cookie: cookieA,
      listKey: 'notifications',
      totalExpected: 7,
    });
    await assertNoDupOrGapAcrossPages({
      path: `/api/v1/clubs/${clubA._id}/invitations`,
      cookie: cookieA,
      listKey: 'invitations',
      totalExpected: 5,
    });
    await assertNoDupOrGapAcrossPages({
      path: `/api/v1/clubs/${clubA._id}/join-requests`,
      cookie: cookieA,
      listKey: 'joinRequests',
      totalExpected: 1,
    });
    await assertNoDupOrGapAcrossPages({
      path: '/api/v1/approvals/pending',
      cookie: facultyCookie,
      listKey: 'approvals',
      totalExpected: 5,
    });

    // Edge cases: invalid negative page/limit, excessive limit clamped to 100, category filter, empty page, tenant isolation
    const invalidParams = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/contacts?page=-4&limit=999`)
      .set('Cookie', cookieA);
    expect(invalidParams.status).toBe(200);
    expect(invalidParams.body.data.pagination.page).toBe(1);
    expect(invalidParams.body.data.pagination.limit).toBe(100);

    const filteredKnowledge = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/knowledge?category=SOP&page=1&limit=2`)
      .set('Cookie', cookieA);
    expect(filteredKnowledge.status).toBe(200);
    expect(filteredKnowledge.body.data.pagination.total).toBe(4);
    expect(filteredKnowledge.body.data.items.every((i) => i.clubId.toString() === clubA._id.toString())).toBe(true);

    // Members, Clubs listing, & Onboarding discover also always include bounded pagination metadata
    const membersRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/members`)
      .set('Cookie', cookieA);
    expect(membersRes.status).toBe(200);
    expect(membersRes.body.data.pagination.limit).toBe(50);

    const clubsListRes = await request(app)
      .get('/api/v1/clubs?page=1&limit=1')
      .set('Cookie', cookieA);
    expect(clubsListRes.status).toBe(200);
    expect(clubsListRes.body.data.clubs).toHaveLength(1);
    expect(clubsListRes.body.data.pagination.total).toBe(2);

    const discoverRes = await request(app)
      .get('/api/v1/onboarding/discover?page=2&limit=1')
      .set('Cookie', cookieA);
    expect(discoverRes.status).toBe(200);
    expect(discoverRes.body.data.organizations).toHaveLength(1);
    expect(discoverRes.body.data.pagination.totalPages).toBe(2);

    // Empty club B contacts -> total 0, totalPages 0
    const emptyContacts = await request(app)
      .get(`/api/v1/clubs/${clubB._id}/contacts`)
      .set('Cookie', cookieB);
    expect(emptyContacts.status).toBe(200);
    expect(emptyContacts.body.data.pagination).toMatchObject({
      page: 1,
      total: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPrevPage: false,
    });
  });
});
