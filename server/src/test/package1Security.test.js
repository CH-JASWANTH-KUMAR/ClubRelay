import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from './helpers/testRequest.js';
import { getSentMockEmails } from '../services/emailService.js';
import express from 'express';
import mongoose from 'mongoose';
import app, { resolveTrustProxySetting } from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  Campus,
  AcademicTerm,
  User,
  Club,
  Membership,
  ClubPosition,
  ClubMembership,
  ClubPositionAssignment,
  EventTask,
  AuditLog,
} from '../models/index.js';

describe('Package 1 Security, Tenant Isolation & Custom RBAC Hardening', () => {
  let campusA;
  let campusB;
  let campusTermCurrent;
  let adminACookie;
  let adminBCookie;
  let facultyUserA;
  let facultyUserB;
  let ownerACookie;
  let ownerA;
  let studentACookie;
  let studentA;
  let peerACookie;
  let peerA;
  let peerBCookie;
  let personalCookie;

  async function loginAs(email, password = 'Password123!') {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test_secret_package1_security_hardening_32_chars!';
    await connectDB();
    await mongoose.connection.dropDatabase();

    campusA = await Campus.create({
      name: 'Alpha University',
      slug: 'alpha-u',
      domain: 'alphau.edu',
      settings: { allowSelfRegistration: true, allowStudentClubCreation: true },
    });
    campusB = await Campus.create({
      name: 'Beta University',
      slug: 'beta-u',
      domain: 'betau.edu',
      settings: { allowSelfRegistration: true, allowStudentClubCreation: true },
    });

    campusTermCurrent = await AcademicTerm.create({
      campusId: campusA._id,
      clubId: null,
      name: 'Campus 2025-2026',
      startDate: new Date('2025-08-01'),
      endDate: new Date('2026-05-31'),
      isCurrent: true,
    });

    await AcademicTerm.create({
      campusId: campusB._id,
      clubId: null,
      name: 'Beta 2025-2026',
      startDate: new Date('2025-08-01'),
      endDate: new Date('2026-05-31'),
      isCurrent: true,
    });

    const passwordHash = await User.hashPassword('Password123!');

    await User.create({
      campusId: campusA._id,
      fullName: 'Admin Alpha',
      email: 'admin@alphau.edu',
      passwordHash,
      campusRole: 'CAMPUS_ADMIN',
    });
    await User.create({
      campusId: campusB._id,
      fullName: 'Admin Beta',
      email: 'admin@betau.edu',
      passwordHash,
      campusRole: 'CAMPUS_ADMIN',
    });
    facultyUserA = await User.create({
      campusId: campusA._id,
      fullName: 'Prof Alpha',
      email: 'faculty@alphau.edu',
      passwordHash,
      campusRole: 'FACULTY_COORDINATOR',
      department: 'Computer Science',
    });
    facultyUserB = await User.create({
      campusId: campusB._id,
      fullName: 'Prof Beta',
      email: 'faculty@betau.edu',
      passwordHash,
      campusRole: 'FACULTY_COORDINATOR',
    });
    ownerA = await User.create({
      campusId: campusA._id,
      fullName: 'Owner Alpha',
      email: 'owner@alphau.edu',
      passwordHash,
      campusRole: 'STUDENT',
    });
    studentA = await User.create({
      campusId: campusA._id,
      fullName: 'Student Alpha',
      email: 'student@alphau.edu',
      passwordHash,
      campusRole: 'STUDENT',
      phone: '555-0199',
    });
    peerA = await User.create({
      campusId: campusA._id,
      fullName: 'Peer Alpha',
      email: 'peer@alphau.edu',
      passwordHash,
      campusRole: 'STUDENT',
    });
    await User.create({
      campusId: campusB._id,
      fullName: 'Peer Beta',
      email: 'peer@betau.edu',
      passwordHash,
      campusRole: 'STUDENT',
    });
    await User.create({
      campusId: null,
      accountType: 'PERSONAL',
      fullName: 'Solo Personal',
      email: 'solo@personal.test',
      passwordHash,
      campusRole: 'STUDENT',
    });

    adminACookie = await loginAs('admin@alphau.edu');
    adminBCookie = await loginAs('admin@betau.edu');
    ownerACookie = await loginAs('owner@alphau.edu');
    studentACookie = await loginAs('student@alphau.edu');
    peerACookie = await loginAs('peer@alphau.edu');
    peerBCookie = await loginAs('peer@betau.edu');
    personalCookie = await loginAs('solo@personal.test');
  });

  afterAll(async () => {
    await disconnectDB();
  });

  describe('P0-01: Academic Term Tenant Isolation & Partial Indexes', () => {
    it('isolates club term creation/switching from sibling clubs and campus-wide terms', async () => {
      const clubADraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Term Club A', code: 'TCA', category: 'TECHNICAL' });
      const clubBDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', peerACookie)
        .send({ name: 'Term Club B', code: 'TCB', category: 'TECHNICAL' });

      const clubAId = clubADraft.body.data.club._id;
      const clubBId = clubBDraft.body.data.club._id;

      await request(app).post(`/api/v1/clubs/${clubAId}/wizard/activate`).set('Cookie', ownerACookie).send({});
      await request(app).post(`/api/v1/clubs/${clubBId}/wizard/activate`).set('Cookie', peerACookie).send({});

      // Club A creates active term Fall 2026
      const termARes1 = await request(app)
        .post(`/api/v1/clubs/${clubAId}/terms`)
        .set('Cookie', ownerACookie)
        .send({
          name: 'TCA Fall 2026',
          startDate: '2026-08-01',
          endDate: '2026-12-20',
          setActive: true,
        });
      expect(termARes1.status).toBe(201);
      expect(termARes1.body.data.term.clubId).toBe(clubAId);
      const termA1Id = termARes1.body.data.term._id;

      // Club B creates active term Spring 2027
      const termBRes = await request(app)
        .post(`/api/v1/clubs/${clubBId}/terms`)
        .set('Cookie', peerACookie)
        .send({
          name: 'TCB Spring 2027',
          startDate: '2027-01-10',
          endDate: '2027-05-20',
          setActive: true,
        });
      expect(termBRes.status).toBe(201);
      expect(termBRes.body.data.term.clubId).toBe(clubBId);
      const termBId = termBRes.body.data.term._id;

      // Club A creates and activates a second term -> must NOT touch Club B or campus term!
      const termARes2 = await request(app)
        .post(`/api/v1/clubs/${clubAId}/terms`)
        .set('Cookie', ownerACookie)
        .send({
          name: 'TCA Spring 2027',
          startDate: '2027-01-10',
          endDate: '2027-05-20',
          setActive: true,
        });
      expect(termARes2.status).toBe(201);

      const [clubAUpdated, clubBCheck, termA1Check, termBCheck, campusTermCheck] = await Promise.all([
        Club.findById(clubAId),
        Club.findById(clubBId),
        AcademicTerm.findById(termA1Id),
        AcademicTerm.findById(termBId),
        AcademicTerm.findById(campusTermCurrent._id),
      ]);

      expect(clubAUpdated.activeTermId.toString()).toBe(termARes2.body.data.term._id);
      expect(termA1Check.isCurrent).toBe(false);
      expect(clubBCheck.activeTermId.toString()).toBe(termBId);
      expect(termBCheck.isCurrent).toBe(true);
      expect(campusTermCheck.isCurrent).toBe(true);
      expect(campusTermCheck.clubId).toBeNull();
    });

    it('rejects invalid date ranges and stops club admins from creating campus-wide terms', async () => {
      const clubADoc = await Club.findOne({ code: 'TCA' });

      const badDates = await request(app)
        .post(`/api/v1/clubs/${clubADoc._id}/terms`)
        .set('Cookie', ownerACookie)
        .send({ name: 'Bad Dates', startDate: '2026-09-01', endDate: '2026-08-01', setActive: true });
      expect(badDates.status).toBe(400);
      expect(badDates.body.error.code).toBe('INVALID_DATE_RANGE');

      // Club owner cannot create campus-wide terms
      const clubAdminAsCampus = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/terms`)
        .set('Cookie', ownerACookie)
        .send({ name: 'Rogue Campus Term', startDate: '2027-08-01', endDate: '2028-05-31' });
      expect(clubAdminAsCampus.status).toBe(403);

      // Cross-campus admin rejected
      const crossAdminCampusTerm = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/terms`)
        .set('Cookie', adminBCookie)
        .send({ name: 'Beta Intruder Term', startDate: '2027-08-01', endDate: '2028-05-31' });
      expect(crossAdminCampusTerm.status).toBe(403);

      // Genuine campus admin succeeds on their campus and scopes clubId: null
      const campusTermCreate = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/terms`)
        .set('Cookie', adminACookie)
        .send({ name: 'Campus 2027-2028', startDate: '2027-08-01', endDate: '2028-05-31', setActive: true });
      expect(campusTermCreate.status).toBe(201);
      expect(campusTermCreate.body.data.term.clubId).toBeNull();

      // DB partial unique index prevents duplicate current terms within the same club
      await expect(
        AcademicTerm.create({
          campusId: campusA._id,
          clubId: clubADoc._id,
          name: 'Concurrent Active Clash',
          startDate: new Date('2028-01-01'),
          endDate: new Date('2028-06-01'),
          isCurrent: true,
        })
      ).rejects.toThrow();
    });
  });

  describe('P0-02: Private/Draft Club Visibility & Hashed Join Code Protection', () => {
    let publicClubId;
    let privateClubId;
    let draftClubId;

    beforeAll(async () => {
      const pubRes = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({
          name: 'Open Campus Guild',
          code: 'OPEN1',
          visibility: 'PUBLIC_CAMPUS',
          joinPolicy: 'REQUEST_APPROVAL',
          joinCode: 'SECRET99',
          facultyCoordinatorId: facultyUserA._id.toString(),
        });
      publicClubId = pubRes.body.data.club._id;
      expect(pubRes.body.data.club.joinCode).toBeUndefined();
      expect(pubRes.body.data.club.hasJoinCode).toBe(true);
      await request(app).post(`/api/v1/clubs/${publicClubId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const privRes = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({
          name: 'Secret Society',
          code: 'PRIV1',
          visibility: 'PRIVATE',
          joinPolicy: 'INVITE_ONLY',
          joinCode: 'HIDDEN1',
        });
      privateClubId = privRes.body.data.club._id;
      await request(app).post(`/api/v1/clubs/${privateClubId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const drRes = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Unfinished Draft', code: 'DRF1', visibility: 'PUBLIC_CAMPUS' });
      draftClubId = drRes.body.data.club._id;
    });

    it('stores hashed joinCode only, strips joinCode from all profiles, and gates private/draft reads', async () => {
      const dbClub = await Club.findById(publicClubId).select('+joinCode +joinCodeHash').lean();
      expect(dbClub.joinCode).toBe('');
      expect(dbClub.joinCodeHash).toBeTruthy();

      // Public club non-member read: sanitized profile only, zero joinCode or internal governance/positions permissions
      const pubNonMember = await request(app)
        .get(`/api/v1/clubs/${publicClubId}`)
        .set('Cookie', peerACookie);
      expect(pubNonMember.status).toBe(200);
      expect(pubNonMember.body.data.isAuthorized).toBe(false);
      expect(pubNonMember.body.data.club.joinCode).toBeUndefined();
      expect(pubNonMember.body.data.club.joinCodeHash).toBeUndefined();
      expect(pubNonMember.body.data.club.governance).toBeUndefined();
      expect(pubNonMember.body.data.club.defaultMemberPermissions).toBeUndefined();
      expect(pubNonMember.body.data.club.facultyCoordinatorId.email).toBeUndefined();

      // Member / owner read also never receives raw joinCode in normal GET profile
      const ownerRead = await request(app)
        .get(`/api/v1/clubs/${publicClubId}`)
        .set('Cookie', ownerACookie);
      expect(ownerRead.status).toBe(200);
      expect(ownerRead.body.data.club.joinCode).toBeUndefined();
      expect(ownerRead.body.data.club.hasJoinCode).toBe(true);

      // Private club & draft club blocked from non-members (404 prevents enumeration)
      const privNonMember = await request(app).get(`/api/v1/clubs/${privateClubId}`).set('Cookie', peerACookie);
      expect(privNonMember.status).toBe(404);

      const draftNonOwner = await request(app).get(`/api/v1/clubs/${draftClubId}`).set('Cookie', peerACookie);
      expect(draftNonOwner.status).toBe(404);

      // Campus Admin can inspect PRIVATE clubs on their own campus
      const adminPriv = await request(app).get(`/api/v1/clubs/${privateClubId}`).set('Cookie', adminACookie);
      expect(adminPriv.status).toBe(200);
      expect(adminPriv.body.data.club.joinCode).toBeUndefined();

      // Private club never appears in public directory or joinCode discovery
      const privDiscover = await request(app)
        .get('/api/v1/onboarding/discover?joinCode=HIDDEN1')
        .set('Cookie', peerACookie);
      expect(privDiscover.status).toBe(200);
      expect(privDiscover.body.data.organizations).toHaveLength(0);

      // Non-admin listClubs only shows PUBLIC_CAMPUS active clubs (no PRIVATE/DRAFT)
      const listRes = await request(app).get('/api/v1/clubs').set('Cookie', peerACookie);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.clubs.some((c) => c._id === privateClubId)).toBe(false);
      expect(listRes.body.data.clubs.some((c) => c._id === draftClubId)).toBe(false);

      // Rotate and revoke join code securely
      const rotRes = await request(app)
        .post(`/api/v1/clubs/${publicClubId}/join-code/rotate`)
        .set('Cookie', ownerACookie)
        .send({ joinCode: 'ROTATED27' });
      expect(rotRes.status).toBe(200);
      expect(rotRes.body.data.joinCode).toBe('ROTATED27');

      const oldDisc = await request(app)
        .get('/api/v1/onboarding/discover?joinCode=SECRET99')
        .set('Cookie', peerACookie);
      expect(oldDisc.body.data.organizations).toHaveLength(0);

      const newDisc = await request(app)
        .get('/api/v1/onboarding/discover?joinCode=ROTATED27')
        .set('Cookie', peerACookie);
      expect(newDisc.body.data.organizations).toHaveLength(1);

      const auditRotate = await AuditLog.findOne({ clubId: publicClubId, action: 'JOIN_CODE_ROTATED' }).lean();
      expect(auditRotate).toBeTruthy();
      expect(JSON.stringify(auditRotate)).not.toContain('ROTATED27');

      const revRes = await request(app)
        .delete(`/api/v1/clubs/${publicClubId}/join-code`)
        .set('Cookie', ownerACookie);
      expect(revRes.status).toBe(200);
      expect(revRes.body.data.hasJoinCode).toBe(false);
    });
  });

  describe('P0-03: Custom RBAC Explicit Capability Isolation & Owner/CampusAdmin Policies', () => {
    let rbacClubId;
    let eventsLeadPosId;
    let structureMgrPosId;
    let generalTaskPosId;
    let contactsOnlyPosId;
    let parentRichPosId;
    let childDecisionsPosId;
    let otherEventId;
    let studentTaskId;
    let peerTaskId;

    beforeAll(async () => {
      const draft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'RBAC Isolation Club', code: 'RBAC1', category: 'TECHNICAL' });
      rbacClubId = draft.body.data.club._id;

      await request(app).post(`/api/v1/clubs/${rbacClubId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const mkPos = async (name, permissions, extra = {}) => {
        const res = await request(app)
          .post(`/api/v1/clubs/${rbacClubId}/positions`)
          .set('Cookie', ownerACookie)
          .send({ name, permissions, ...extra });
        expect(res.status).toBe(201);
        return res.body.data.position._id;
      };

      // Note: owner starts without positions -> test explicit owner policy before assigning owner an events position!
      // Verify unassigned Workspace Owner can manage structure/members/settings/handover, NOT operational content creation
      const deniedOwnerEvent = await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/events`)
        .set('Cookie', ownerACookie)
        .send({
          title: 'Owner Unassigned Event',
          eventType: 'MEETUP',
          startDate: new Date().toISOString(),
          endDate: new Date().toISOString(),
        });
      expect(deniedOwnerEvent.status).toBe(403);

      // Campus Admin cannot create club events operationally across clubs either
      const deniedAdminEvent = await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/events`)
        .set('Cookie', adminACookie)
        .send({
          title: 'Campus Admin Intruding Event',
          eventType: 'MEETUP',
          startDate: new Date().toISOString(),
          endDate: new Date().toISOString(),
        });
      expect(deniedAdminEvent.status).toBe(403);

      // Give owner an operational position to seed baseline event/tasks
      const fullOpPos = await mkPos('Ops Director', ['events.view', 'events.create', 'events.edit', 'tasks.view', 'tasks.manage']);
      await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/assignments`)
        .set('Cookie', ownerACookie)
        .send({ userId: ownerA._id.toString(), positionId: fullOpPos });

      const seededEventRes = await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/events`)
        .set('Cookie', ownerACookie)
        .send({
          title: 'Seeded Org Event',
          eventType: 'MEETUP',
          startDate: new Date().toISOString(),
          endDate: new Date().toISOString(),
        });
      expect(seededEventRes.status).toBe(201);
      otherEventId = seededEventRes.body.data.event._id;

      // Custom restricted positions for scenarios A-E
      eventsLeadPosId = await mkPos('Events Lead', ['events.view', 'events.create']);
      structureMgrPosId = await mkPos('Structure Manager', ['club.view_overview', 'club.manage_structure']);
      generalTaskPosId = await mkPos('Task Contributor', ['club.view_overview', 'tasks.view', 'tasks.update_own']);
      contactsOnlyPosId = await mkPos('Partner Viewer', ['contacts.view']);
      parentRichPosId = await mkPos('Rich Parent', ['events.view', 'events.create', 'tasks.view', 'tasks.manage']);
      childDecisionsPosId = await mkPos('Decision Child', ['decisions.view', 'decisions.record'], {
        parentPositionId: parentRichPosId,
      });

      await ClubMembership.create([
        { campusId: campusA._id, clubId: rbacClubId, userId: studentA._id, status: 'ACTIVE' },
        { campusId: campusA._id, clubId: rbacClubId, userId: peerA._id, status: 'ACTIVE' },
      ]);

      const peerTaskRes = await request(app)
        .post(`/api/v1/events/${otherEventId}/tasks`)
        .set('Cookie', ownerACookie)
        .send({ title: 'Peer Task', assigneeId: peerA._id.toString() });
      expect(peerTaskRes.status).toBe(201);
      peerTaskId = peerTaskRes.body.data.task._id;

      const studTaskRes = await request(app)
        .post(`/api/v1/events/${otherEventId}/tasks`)
        .set('Cookie', ownerACookie)
        .send({ title: 'Student Task', assigneeId: studentA._id.toString() });
      expect(studTaskRes.status).toBe(201);
      studentTaskId = studTaskRes.body.data.task._id;
    });

    it('enforces Scenarios A-E without legacy role inflation or parent/child privilege leak', async () => {
      const assign = (userId, positionId) =>
        request(app)
          .post(`/api/v1/clubs/${rbacClubId}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: userId.toString(), positionId });

      // Scenario A: Events Lead (events.view, events.create ONLY)
      await assign(studentA._id, eventsLeadPosId);

      // Cannot edit another organizer's event, create/delete tasks, or complete handovers
      expect((await request(app).put(`/api/v1/events/${otherEventId}`).set('Cookie', studentACookie).send({ title: 'Hijack' })).status).toBe(403);
      expect((await request(app).post(`/api/v1/events/${otherEventId}/tasks`).set('Cookie', studentACookie).send({ title: 'Rogue Task' })).status).toBe(403);
      expect((await request(app).delete(`/api/v1/tasks/${peerTaskId}`).set('Cookie', studentACookie)).status).toBe(403);

      // Reset student assignments
      await ClubPositionAssignment.deleteMany({ clubId: rbacClubId, userId: studentA._id });

      // Scenario B: Structure Manager (club.view_overview, club.manage_structure ONLY)
      await assign(studentA._id, structureMgrPosId);

      // Cannot grant club.transfer_ownership or call transfer-ownership
      const escalateGrant = await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/positions`)
        .set('Cookie', studentACookie)
        .send({ name: 'Escalated', permissions: ['club.transfer_ownership'] });
      expect(escalateGrant.status).toBe(403);
      expect((await request(app).post(`/api/v1/clubs/${rbacClubId}/transfer-ownership`).set('Cookie', studentACookie).send({ newOwnerId: studentA._id.toString() })).status).toBe(403);

      // Must NOT get PRESIDENT equivalents: blocked from event edit, handover creation/detail/approval, settings, and sensitive phone field
      expect((await request(app).put(`/api/v1/events/${otherEventId}`).set('Cookie', studentACookie).send({ title: 'Hijack' })).status).toBe(403);
      expect((await request(app).put(`/api/v1/clubs/${rbacClubId}/settings`).set('Cookie', studentACookie).send({ name: 'Hijack Settings' })).status).toBe(403);
      expect((await request(app).post(`/api/v1/clubs/${rbacClubId}/handovers`).set('Cookie', studentACookie).send({ incomingLeaderEmail: 'peer@alphau.edu', fromTermId: campusTermCurrent._id.toString(), toTermId: campusTermCurrent._id.toString(), positionId: structureMgrPosId })).status).toBe(403);
      // Create a handover package as owner so we verify Structure Manager gets 403 on private detail & completion
      const ownerHandoverRes = await request(app)
        .post(`/api/v1/clubs/${rbacClubId}/handovers`)
        .set('Cookie', ownerACookie)
        .send({
          outgoingLeaderEmail: 'owner@alphau.edu',
          incomingLeaderEmail: 'peer@alphau.edu',
          positionId: (await ClubPosition.findOne({ clubId: rbacClubId, name: 'Ops Director' }))._id.toString(),
          fromTermId: campusTermCurrent._id.toString(),
          toTermId: campusTermCurrent._id.toString(),
        });
      const sampleHandoverId = ownerHandoverRes.body.data.handover._id;
      expect((await request(app).get(`/api/v1/clubs/${rbacClubId}/handovers/${sampleHandoverId}`).set('Cookie', studentACookie)).status).toBe(403);
      expect((await request(app).post(`/api/v1/clubs/${rbacClubId}/handovers/${sampleHandoverId}/complete`).set('Cookie', studentACookie)).status).toBe(403);
      const rosterRes = await request(app).get(`/api/v1/clubs/${rbacClubId}/members`).set('Cookie', studentACookie);
      expect(rosterRes.status).toBe(200);
      const studentRow = rosterRes.body.data.members.find((m) => m.userId?._id === studentA._id.toString());
      expect(studentRow.userId.phone).toBeUndefined();

      await ClubPositionAssignment.deleteMany({ clubId: rbacClubId, userId: studentA._id });

      // Scenario C: General Member (tasks.view, tasks.update_own)
      await assign(studentA._id, generalTaskPosId);
      // Can update own task status
      const ownStatusUpdate = await request(app)
        .put(`/api/v1/tasks/${studentTaskId}`)
        .set('Cookie', studentACookie)
        .send({ status: 'IN_PROGRESS' });
      expect(ownStatusUpdate.status).toBe(200);
      // Cannot reassign own task or edit someone else's task
      expect((await request(app).put(`/api/v1/tasks/${studentTaskId}`).set('Cookie', studentACookie).send({ assigneeId: peerA._id.toString() })).status).toBe(403);
      expect((await request(app).put(`/api/v1/tasks/${peerTaskId}`).set('Cookie', studentACookie).send({ status: 'DONE' })).status).toBe(403);

      await ClubPositionAssignment.deleteMany({ clubId: rbacClubId, userId: studentA._id });

      // Scenario D: Multiple Positions union
      await assign(studentA._id, eventsLeadPosId);
      await assign(studentA._id, contactsOnlyPosId);
      expect((await request(app).get(`/api/v1/clubs/${rbacClubId}/contacts`).set('Cookie', studentACookie)).status).toBe(200);
      expect((await request(app).get(`/api/v1/clubs/${rbacClubId}/events`).set('Cookie', studentACookie)).status).toBe(200);
      expect((await request(app).post(`/api/v1/clubs/${rbacClubId}/contacts`).set('Cookie', studentACookie).send({ contactType: 'VENDOR', organizationName: 'X' })).status).toBe(403);

      await ClubPositionAssignment.deleteMany({ clubId: rbacClubId, userId: studentA._id });

      // Scenario E: Parent/Child no inheritance either direction
      await assign(studentA._id, childDecisionsPosId);
      expect((await request(app).post(`/api/v1/clubs/${rbacClubId}/decisions`).set('Cookie', studentACookie).send({ title: 'Valid Child Decision', summary: 'Long enough decision summary text.' })).status).toBe(201);
      expect((await request(app).get(`/api/v1/clubs/${rbacClubId}/events`).set('Cookie', studentACookie)).status).toBe(403);

      await ClubPositionAssignment.deleteMany({ clubId: rbacClubId, userId: studentA._id });
      await assign(studentA._id, parentRichPosId);
      expect((await request(app).get(`/api/v1/clubs/${rbacClubId}/decisions`).set('Cookie', studentACookie)).status).toBe(403);
    });
  });

  describe('P0-05: Strict Validation & Mass Assignment Guards', () => {
    let valClubId;
    let contactId;
    let legacyClubId;
    let legacyMemId;

    beforeAll(async () => {
      const dr = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Validation Club', code: 'VAL1', category: 'TECHNICAL' });
      valClubId = dr.body.data.club._id;
      const posRes = await request(app)
        .post(`/api/v1/clubs/${valClubId}/positions`)
        .set('Cookie', ownerACookie)
        .send({ name: 'Contact Manager', permissions: ['contacts.view', 'contacts.create', 'contacts.edit', 'club.manage_settings'] });
      await request(app)
        .post(`/api/v1/clubs/${valClubId}/wizard/activate`)
        .set('Cookie', ownerACookie)
        .send({ creatorPositionIds: [posRes.body.data.position._id] });

      const cRes = await request(app)
        .post(`/api/v1/clubs/${valClubId}/contacts`)
        .set('Cookie', ownerACookie)
        .send({ contactType: 'SPONSOR', organizationName: 'Acme Corp' });
      contactId = cRes.body.data.contact._id;

      const legClub = await Club.create({ campusId: campusA._id, name: 'Legacy Club Val', code: 'LEGV1', category: 'TECHNICAL', structureMode: 'LEGACY' });
      legacyClubId = legClub._id.toString();
      const legMem = await Membership.create({
        campusId: campusA._id,
        clubId: legClub._id,
        userId: studentA._id,
        academicTermId: campusTermCurrent._id,
        clubRole: 'GENERAL_MEMBER',
        status: 'ACTIVE',
      });
      legacyMemId = legMem._id.toString();
      await Membership.create({
        campusId: campusA._id,
        clubId: legClub._id,
        userId: ownerA._id,
        academicTermId: campusTermCurrent._id,
        clubRole: 'PRESIDENT',
        status: 'ACTIVE',
      });
    });

    it('blocks mass assignment, non-draft draft mutations, invalid faculty coordinators, and bad role strings', async () => {
      // 1. Contact mass assignment attack rejected & tenant preserved
      const spoofClubId = new mongoose.Types.ObjectId().toString();
      const badContactUpdate = await request(app)
        .put(`/api/v1/clubs/${valClubId}/contacts/${contactId}`)
        .set('Cookie', ownerACookie)
        .send({ clubId: spoofClubId, campusId: campusB._id.toString(), organizationName: 'Hijacked' });
      expect(badContactUpdate.status).toBe(400);

      // Legitimate update works & audits
      const okContactUpdate = await request(app)
        .put(`/api/v1/clubs/${valClubId}/contacts/${contactId}`)
        .set('Cookie', ownerACookie)
        .send({ organizationName: 'Acme Corp Updated' });
      expect(okContactUpdate.status).toBe(200);

      // 2. Non-draft updateDraftClub -> 409 CLUB_NOT_DRAFT
      const nonDraftErr = await request(app)
        .put(`/api/v1/clubs/${valClubId}/wizard/draft`)
        .set('Cookie', ownerACookie)
        .send({ name: 'Tampered Via Draft' });
      expect(nonDraftErr.status).toBe(409);
      expect(nonDraftErr.body.error.code).toBe('CLUB_NOT_DRAFT');

      // 3. Invalid facultyCoordinatorId rejected (student role & foreign campus)
      const studentFaculty = await request(app)
        .put(`/api/v1/clubs/${valClubId}/settings`)
        .set('Cookie', ownerACookie)
        .send({ facultyCoordinatorId: studentA._id.toString() });
      expect(studentFaculty.status).toBe(400);
      expect(studentFaculty.body.error.code).toBe('INVALID_FACULTY_COORDINATOR');

      const foreignFaculty = await request(app)
        .put(`/api/v1/clubs/${valClubId}/settings`)
        .set('Cookie', ownerACookie)
        .send({ facultyCoordinatorId: facultyUserB._id.toString() });
      expect(foreignFaculty.status).toBe(400);

      // Valid same-campus FACULTY_COORDINATOR succeeds
      const okFaculty = await request(app)
        .put(`/api/v1/clubs/${valClubId}/settings`)
        .set('Cookie', ownerACookie)
        .send({ facultyCoordinatorId: facultyUserA._id.toString() });
      expect(okFaculty.status).toBe(200);

      // 4. Legacy updateMemberRole rejects unknown role enum & custom org rejects legacy enum updates
      const badLegacyRole = await request(app)
        .put(`/api/v1/clubs/${legacyClubId}/members/${legacyMemId}`)
        .set('Cookie', ownerACookie)
        .send({ clubRole: 'SUPER_ADMIN' });
      expect(badLegacyRole.status).toBe(400);

      const customRejectLegacy = await request(app)
        .put(`/api/v1/clubs/${valClubId}/members/${new mongoose.Types.ObjectId()}`)
        .set('Cookie', ownerACookie)
        .send({ clubRole: 'PRESIDENT' });
      expect(customRejectLegacy.status).toBe(400);
      expect(customRejectLegacy.body.error.code).toBe('USE_POSITION_ASSIGNMENTS');
    });
  });

  describe('P0-06: Personal User in Campus Club & Independent Organization Isolation', () => {
    it('allows invited personal user to operate inside campus club and isolates independent orgs', async () => {
      // Scenario A: Personal user accepted into campus club
      const cDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Campus With Solo', code: 'CWS1', category: 'TECHNICAL' });
      const clubId = cDraft.body.data.club._id;
      const leadPos = await request(app)
        .post(`/api/v1/clubs/${clubId}/positions`)
        .set('Cookie', ownerACookie)
        .send({
          name: 'All-Ops Lead',
          permissions: ['club.view_overview', 'events.view', 'events.create', 'events.edit', 'tasks.view', 'tasks.manage', 'knowledge.view', 'knowledge.create', 'contacts.view', 'contacts.create', 'decisions.view', 'decisions.record', 'reports.view'],
        });
      await request(app).post(`/api/v1/clubs/${clubId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const invRes = await request(app)
        .post(`/api/v1/clubs/${clubId}/invitations`)
        .set('Cookie', ownerACookie)
        .send({ email: 'solo@personal.test', intendedPositionIds: [leadPos.body.data.position._id] });
      expect(invRes.status).toBe(201);

      const accRes = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', personalCookie)
        .send({ token: invRes.body.data.inviteToken });
      expect(accRes.status).toBe(200);

      // Personal user creates & accesses event, task, knowledge, contact, decision, report despite User.campusId === null!
      const evRes = await request(app)
        .post(`/api/v1/clubs/${clubId}/events`)
        .set('Cookie', personalCookie)
        .send({
          title: 'Personal Lead Event',
          eventType: 'WORKSHOP',
          startDate: new Date().toISOString(),
          endDate: new Date().toISOString(),
        });
      expect(evRes.status).toBe(201);
      const evId = evRes.body.data.event._id;

      expect((await request(app).get(`/api/v1/events/${evId}`).set('Cookie', personalCookie)).status).toBe(200);
      expect((await request(app).post(`/api/v1/events/${evId}/tasks`).set('Cookie', personalCookie).send({ title: 'Solo Task' })).status).toBe(201);
      expect((await request(app).post(`/api/v1/clubs/${clubId}/knowledge`).set('Cookie', personalCookie).send({ title: 'Solo Guide', category: 'SOP', content: 'Detailed SOP content here.' })).status).toBe(201);
      expect((await request(app).post(`/api/v1/clubs/${clubId}/contacts`).set('Cookie', personalCookie).send({ contactType: 'VENDOR', organizationName: 'Audio Vendor' })).status).toBe(201);
      expect((await request(app).post(`/api/v1/clubs/${clubId}/decisions`).set('Cookie', personalCookie).send({ title: 'Solo Decision', summary: 'Approve audio budget decision.' })).status).toBe(201);
      const repRes = await request(app).get(`/api/v1/clubs/${clubId}/reports/annual`).set('Cookie', personalCookie);
      expect(repRes.status).toBe(200);
      expect(repRes.body.data.summary.activeRosterCount).toBeGreaterThanOrEqual(2);

      // Scenario B & C: Two independent organizations remain completely isolated with independent term resolution
      const indep1Draft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', personalCookie)
        .send({ name: 'Indie One', code: 'IND1', category: 'CUSTOM' });
      const ind1Id = indep1Draft.body.data.club._id;
      const p1 = await request(app)
        .post(`/api/v1/clubs/${ind1Id}/positions`)
        .set('Cookie', personalCookie)
        .send({ name: 'Lead', permissions: ['events.view', 'events.create', 'knowledge.view', 'knowledge.create', 'decisions.view', 'decisions.record'] });
      await request(app)
        .post(`/api/v1/clubs/${ind1Id}/wizard/activate`)
        .set('Cookie', personalCookie)
        .send({ newTermName: 'Indie1 2026', creatorPositionIds: [p1.body.data.position._id] });

      const indEv = await request(app)
        .post(`/api/v1/clubs/${ind1Id}/events`)
        .set('Cookie', personalCookie)
        .send({ title: 'Indie1 Event', eventType: 'MEETUP', startDate: new Date().toISOString(), endDate: new Date().toISOString() });
      expect(indEv.status).toBe(201);
      expect(indEv.body.data.event.campusId).toBeNull();
      expect(indEv.body.data.event.academicTermId).toBeTruthy();

      // Second independent org by another personal account
      const reg2 = await request(app).post('/api/v1/auth/register').send({
        fullName: 'Second Solo',
        email: 'solo2@personal.test',
        password: 'Password123!',
        accountType: 'PERSONAL',
      });
      expect(reg2.status).toBe(201);
      const sentVerify2 = getSentMockEmails()
        .reverse()
        .find((m) => m.to === 'solo2@personal.test' && m.template === 'VERIFY_EMAIL');
      const tokMatch2 = sentVerify2?.text?.match(/token=([a-f0-9]+)/);
      expect(tokMatch2?.[1]).toBeTruthy();
      await request(app).post('/api/v1/auth/verify-email').send({ token: tokMatch2[1] });
      const personal2Cookie = await loginAs('solo2@personal.test');

      const indep2Draft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', personal2Cookie)
        .send({ name: 'Indie Two', code: 'IND2', category: 'CUSTOM' });
      const ind2Id = indep2Draft.body.data.club._id;
      await request(app).post(`/api/v1/clubs/${ind2Id}/wizard/activate`).set('Cookie', personal2Cookie).send({ newTermName: 'Indie2 2026' });

      // Cross-independent isolation: solo2 cannot read solo1's independent org, events, or listClubs
      expect((await request(app).get(`/api/v1/clubs/${ind1Id}`).set('Cookie', personal2Cookie)).status).toBe(404);
      expect((await request(app).get(`/api/v1/clubs/${ind1Id}/events`).set('Cookie', personal2Cookie)).status).toBe(403);
      const listIndep2 = await request(app).get('/api/v1/clubs').set('Cookie', personal2Cookie);
      expect(listIndep2.body.data.clubs.some((c) => c._id === ind1Id)).toBe(false);
    });
  });

  describe('P1-04 & P0-08 Part A: Campus Routes Auth, Join Policies, Task Boundaries & Trust Proxy', () => {
    it('enforces auth & projection on campus endpoints', async () => {
      expect((await request(app).get('/api/v1/campuses')).status).toBe(401);
      expect((await request(app).get(`/api/v1/campuses/${campusA._id}`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/campuses/${campusA._id}`).set('Cookie', peerBCookie)).status).toBe(403);

      const studentCampusDetail = await request(app).get(`/api/v1/campuses/${campusA._id}`).set('Cookie', peerACookie);
      expect(studentCampusDetail.status).toBe(200);
      expect(studentCampusDetail.body.data.campus.settings).toBeUndefined();
      // Only clubId: null campus terms appear in campus details
      expect(studentCampusDetail.body.data.terms.every((t) => t.clubId === null)).toBe(true);

      // Public domain resolve remains available for signup
      expect((await request(app).get('/api/v1/campuses/resolve?domain=alphau.edu')).status).toBe(200);
    });

    it('enforces join visibility/joinCode policies and blocks cross-club/cyclic task references & concurrent seat races', async () => {
      // Create PRIVATE + OPEN club (must STILL block public join!)
      const privOpenDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Priv Open', code: 'PROPEN', visibility: 'PRIVATE', joinPolicy: 'OPEN' });
      const privOpenId = privOpenDraft.body.data.club._id;
      await request(app).post(`/api/v1/clubs/${privOpenId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const privJoinRes = await request(app)
        .post(`/api/v1/clubs/${privOpenId}/join-requests`)
        .set('Cookie', peerACookie)
        .send({});
      expect(privJoinRes.status).toBe(403);
      expect(privJoinRes.body.error.code).toBe('PRIVATE_ORGANIZATION');

      // INVITE_ONLY visibility ("Code or Invite Only") requires valid joinCode
      const codeOnlyDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Code Gated', code: 'CODEG1', visibility: 'INVITE_ONLY', joinPolicy: 'REQUEST_APPROVAL', joinCode: 'GATE26' });
      const codeClubId = codeOnlyDraft.body.data.club._id;
      const singleSeatPosRes = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/positions`)
        .set('Cookie', ownerACookie)
        .send({ name: 'Single Chair', maxHolders: 1, permissions: ['events.view', 'events.create', 'tasks.view', 'tasks.manage'] });
      const singleSeatPosId = singleSeatPosRes.body.data.position._id;
      await request(app).post(`/api/v1/clubs/${codeClubId}/wizard/activate`).set('Cookie', ownerACookie).send({});

      const noCodeRes = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/join-requests`)
        .set('Cookie', peerACookie)
        .send({ message: 'No code' });
      expect(noCodeRes.status).toBe(403);
      expect(noCodeRes.body.error.code).toBe('JOIN_CODE_REQUIRED');

      const wrongCodeRes = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/join-requests`)
        .set('Cookie', peerACookie)
        .send({ joinCode: 'WRONG' });
      expect(wrongCodeRes.status).toBe(403);
      expect(wrongCodeRes.body.error.code).toBe('INVALID_JOIN_CODE');

      const okCodeRes = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/join-requests`)
        .set('Cookie', peerACookie)
        .send({ joinCode: 'GATE26' });
      expect(okCodeRes.status).toBe(201);

      // Duplicate PENDING join request prevented
      const dupJoinRes = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/join-requests`)
        .set('Cookie', peerACookie)
        .send({ joinCode: 'GATE26' });
      expect(dupJoinRes.status).toBe(409);

      // Concurrent maxHolders: 1 race test
      await ClubMembership.create([
        { campusId: campusA._id, clubId: codeClubId, userId: studentA._id, status: 'ACTIVE' },
        { campusId: campusA._id, clubId: codeClubId, userId: peerA._id, status: 'ACTIVE' },
      ]);
      const [c1, c2] = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${codeClubId}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: studentA._id.toString(), positionId: singleSeatPosId }),
        request(app)
          .post(`/api/v1/clubs/${codeClubId}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: peerA._id.toString(), positionId: singleSeatPosId }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      expect(statuses).toEqual([201, 409]);

      // Foreign assignee & foreign/cyclic prerequisite tasks rejected
      await ClubPositionAssignment.deleteMany({ clubId: codeClubId });
      await request(app)
        .post(`/api/v1/clubs/${codeClubId}/assignments`)
        .set('Cookie', ownerACookie)
        .send({ userId: ownerA._id.toString(), positionId: singleSeatPosId });

      const ev = await request(app)
        .post(`/api/v1/clubs/${codeClubId}/events`)
        .set('Cookie', ownerACookie)
        .send({ title: 'Boundary Event', eventType: 'MEETUP', startDate: new Date().toISOString(), endDate: new Date().toISOString() });
      const evId = ev.body.data.event._id;

      // Foreign user (peerB / facultyUserA not member of codeClubId)
      const foreignAssignRes = await request(app)
        .post(`/api/v1/events/${evId}/tasks`)
        .set('Cookie', ownerACookie)
        .send({ title: 'Foreign Assignee Task', assigneeId: facultyUserA._id.toString() });
      expect(foreignAssignRes.status).toBe(400);
      expect(foreignAssignRes.body.error.code).toBe('INVALID_TASK_ASSIGNEE');

      const foreignClubTask = await EventTask.findOne({ clubId: { $ne: codeClubId } });
      const foreignPrereqRes = await request(app)
        .post(`/api/v1/events/${evId}/tasks`)
        .set('Cookie', ownerACookie)
        .send({ title: 'Cross Club Prereq', prerequisiteTaskIds: [foreignClubTask._id.toString()] });
      expect(foreignPrereqRes.status).toBe(400);
      expect(foreignPrereqRes.body.error.code).toBe('INVALID_PREREQUISITE_TASK');

      // Cycle detection on event tasks
      const t1 = (await request(app).post(`/api/v1/events/${evId}/tasks`).set('Cookie', ownerACookie).send({ title: 'Task 1' })).body.data.task;
      const t2 = (await request(app).post(`/api/v1/events/${evId}/tasks`).set('Cookie', ownerACookie).send({ title: 'Task 2', prerequisiteTaskIds: [t1._id] })).body.data.task;
      const cycleTaskRes = await request(app)
        .put(`/api/v1/tasks/${t1._id}`)
        .set('Cookie', ownerACookie)
        .send({ prerequisiteTaskIds: [t2._id] });
      expect(cycleTaskRes.status).toBe(400);
      expect(cycleTaskRes.body.error.code).toBe('CIRCULAR_TASK_DEPENDENCY');
    });

    it('configures explicit hop-bounded trust proxy preventing X-Forwarded-For spoofing', async () => {
      expect(resolveTrustProxySetting('production', undefined, false)).toBe(1);
      expect(resolveTrustProxySetting('development', undefined, true)).toBe(1);
      expect(resolveTrustProxySetting('development', undefined, false)).toBe(false);
      // Never trusts arbitrary chain even if env mistakenly passes 'true'
      expect(resolveTrustProxySetting('production', 'true', true)).toBe(1);

      const proxyApp = express();
      proxyApp.set('trust proxy', resolveTrustProxySetting('production', '1', false));
      proxyApp.get('/ip-check', (req, res) => res.json({ ip: req.ip }));

      // Client spoofs leftmost XFF '8.8.8.8' while trusted edge proxy appends real IP '203.0.113.5'
      const res = await request(proxyApp)
        .get('/ip-check')
        .set('X-Forwarded-For', '8.8.8.8, 203.0.113.5');
      expect(res.status).toBe(200);
      expect(res.body.ip).toBe('203.0.113.5');
    });
  });
});
