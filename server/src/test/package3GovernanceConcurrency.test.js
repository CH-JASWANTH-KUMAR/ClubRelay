import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from './helpers/testRequest.js';
import mongoose from 'mongoose';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  Campus,
  AcademicTerm,
  User,
  Club,
  Membership,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  ClubInvitation,
  ClubJoinRequest,
  CampusRequest,
  Event,
  Decision,
  KnowledgeItem,
  Handover,
  AuditLog,
} from '../models/index.js';
import { handleFederatedLogin } from '../controllers/authController.js';
import { migrateAllLegacyClubs } from '../services/migrationService.js';

describe('Package 3: Unified Membership, Concurrency & Campus Governance', () => {
  let campusA;
  let campusB;
  let termACurrent;
  let termAPast;

  let platformAdmin;
  let platformAdminCookie;
  let adminA;
  let adminACookie;
  let adminB;
  let adminBCookie;
  let facultyA;
  let facultyACookie;

  let ownerA;
  let ownerACookie;
  let member1;
  let member1Cookie;
  let member2;
  let member2Cookie;
  let member3;
  let member4;
  let member4Cookie;

  async function loginAs(email, password = 'Password123!') {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test_secret_package3_governance_concurrency_32!';
    await connectDB();
    await mongoose.connection.dropDatabase();

    campusA = await Campus.create({
      name: 'Alpha Tech University',
      slug: 'alpha-tech',
      domain: 'alphatech.edu',
      settings: {
        allowSelfRegistration: true,
        allowStudentClubCreation: true,
        requireFacultyApprovalForNewClubs: true,
      },
    });

    campusB = await Campus.create({
      name: 'Beta State College',
      slug: 'beta-state',
      domain: 'betastate.edu',
      settings: {
        allowSelfRegistration: true,
        allowStudentClubCreation: true,
      },
    });

    termACurrent = await AcademicTerm.create({
      campusId: campusA._id,
      clubId: null,
      name: '2025-2026',
      startDate: new Date('2025-08-01'),
      endDate: new Date('2026-07-31'),
      isCurrent: true,
    });

    termAPast = await AcademicTerm.create({
      campusId: campusA._id,
      clubId: null,
      name: '2024-2025',
      startDate: new Date('2024-08-01'),
      endDate: new Date('2025-07-31'),
      isCurrent: false,
    });

    const passwordHash = await User.hashPassword('Password123!');

    platformAdmin = await User.create({
      campusId: null,
      fullName: 'Platform Operator',
      email: 'platform@clubrelay.app',
      passwordHash,
      campusRole: 'STUDENT',
      platformRole: 'PLATFORM_ADMIN',
      isActive: true,
    });

    adminA = await User.create({
      campusId: campusA._id,
      fullName: 'Alpha Campus Admin',
      email: 'admin@alphatech.edu',
      passwordHash,
      campusRole: 'CAMPUS_ADMIN',
      isActive: true,
    });

    adminB = await User.create({
      campusId: campusB._id,
      fullName: 'Beta Campus Admin',
      email: 'admin@betastate.edu',
      passwordHash,
      campusRole: 'CAMPUS_ADMIN',
      isActive: true,
    });

    facultyA = await User.create({
      campusId: campusA._id,
      fullName: 'Dr. Alpha Advisor',
      email: 'advisor@alphatech.edu',
      passwordHash,
      campusRole: 'FACULTY_COORDINATOR',
      isActive: true,
    });

    ownerA = await User.create({
      campusId: campusA._id,
      fullName: 'Olivia Owner',
      email: 'olivia@alphatech.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
    });

    member1 = await User.create({
      campusId: campusA._id,
      fullName: 'Maya Member One',
      email: 'maya1@alphatech.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
    });

    member2 = await User.create({
      campusId: campusA._id,
      fullName: 'Noah Member Two',
      email: 'noah2@alphatech.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
    });

    member3 = await User.create({
      campusId: campusA._id,
      fullName: 'Priya Member Three',
      email: 'priya3@alphatech.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
    });

    member4 = await User.create({
      campusId: campusA._id,
      fullName: 'Liam Member Four',
      email: 'liam4@alphatech.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
    });

    platformAdminCookie = await loginAs(platformAdmin.email);
    adminACookie = await loginAs(adminA.email);
    adminBCookie = await loginAs(adminB.email);
    facultyACookie = await loginAs(facultyA.email);
    ownerACookie = await loginAs(ownerA.email);
    member1Cookie = await loginAs(member1.email);
    member2Cookie = await loginAs(member2.email);
    member4Cookie = await loginAs(member4.email);
  }, 30000);

  afterAll(async () => {
    await disconnectDB();
  });

  describe('Workstream A: Unified Membership, Reports, OAuth & Safe Migration', () => {
    it('counts mixed, legacy, and custom memberships without duplication and honors SUSPENDED/LEFT overrides in annual reports', async () => {
      const mixedClub = await Club.create({
        campusId: campusA._id,
        workspaceOwnerId: ownerA._id,
        name: 'Mixed Architecture Club',
        code: 'MAC1',
        slug: 'mixed-architecture-club',
        category: 'TECHNICAL',
        status: 'ACTIVE',
        structureMode: 'CUSTOM',
        activeTermId: termACurrent._id,
      });

      // ownerA has BOTH legacy + normalized ACTIVE (must count once!)
      await Membership.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        userId: ownerA._id,
        academicTermId: termACurrent._id,
        clubRole: 'PRESIDENT',
        status: 'ACTIVE',
      });
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        userId: ownerA._id,
        status: 'ACTIVE',
      });

      // member1 has ONLY normalized ClubMembership (ACTIVE)
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        userId: member1._id,
        status: 'ACTIVE',
      });

      // member2 has stale ACTIVE legacy Membership, but normalized ClubMembership is LEFT -> must NOT count
      await Membership.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        userId: member2._id,
        academicTermId: termACurrent._id,
        clubRole: 'GENERAL_MEMBER',
        status: 'ACTIVE',
      });
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        userId: member2._id,
        status: 'LEFT',
        leftAt: new Date(),
      });

      const reportRes = await request(app)
        .get(`/api/v1/clubs/${mixedClub._id}/reports/annual`)
        .set('Cookie', ownerACookie);
      expect(reportRes.status).toBe(200);
      expect(reportRes.body.data.summary.activeRosterCount).toBe(2);

      // Quick-create endpoint bootstraps CUSTOM club with normalized ClubMembership + activeTermId
      const quickRes = await request(app)
        .post('/api/v1/clubs')
        .set('Cookie', adminACookie)
        .send({
          name: 'Quick Bootstrapped Society',
          code: 'QBS1',
          category: 'ACADEMIC',
          description: 'Created via quick-create modal',
        });
      expect(quickRes.status).toBe(201);
      const createdClub = quickRes.body.data.club;
      expect(createdClub.structureMode).toBe('CUSTOM');
      expect(createdClub.activeTermId).toBe(termACurrent._id.toString());

      const ownerNorm = await ClubMembership.findOne({
        clubId: createdClub._id,
        userId: adminA._id,
      }).lean();
      expect(ownerNorm).toBeTruthy();
      expect(ownerNorm.status).toBe('ACTIVE');

      // Custom positions do NOT map to elevated legacy roles in normalized roster
      const customPos = await ClubPosition.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        name: 'Archivist',
        slug: 'archivist',
        permissions: ['knowledge.view'],
      });
      const m1Cm = await ClubMembership.findOne({ clubId: mixedClub._id, userId: member1._id });
      await ClubPositionAssignment.create({
        campusId: campusA._id,
        clubId: mixedClub._id,
        membershipId: m1Cm._id,
        userId: member1._id,
        positionId: customPos._id,
        academicTermId: termACurrent._id,
        status: 'ACTIVE',
      });

      const membersRes = await request(app)
        .get(`/api/v1/clubs/${mixedClub._id}/members`)
        .set('Cookie', ownerACookie);
      expect(membersRes.status).toBe(200);
      const member1Row = membersRes.body.data.members.find(
        (m) => m.userId?._id === member1._id.toString()
      );
      expect(member1Row.clubRole).toBeNull();
      expect(
        member1Row.assignedPositions.some((a) => a.positionId?.name === 'Archivist')
      ).toBe(true);
    });

    it('resolves OAuth login destinations consistently for custom-only, legacy-only, multi-club, and zero-club users', async () => {
      const legacyClub = await Club.create({
        campusId: campusA._id,
        name: 'OAuth Legacy Club',
        code: 'OALC',
        slug: 'oauth-legacy-club',
        category: 'CULTURAL',
        status: 'ACTIVE',
        structureMode: 'LEGACY',
        activeTermId: termACurrent._id,
      });
      const customClub = await Club.create({
        campusId: campusA._id,
        name: 'OAuth Custom Club',
        code: 'OACC',
        slug: 'oauth-custom-club',
        category: 'TECHNICAL',
        status: 'ACTIVE',
        structureMode: 'CUSTOM',
        activeTermId: termACurrent._id,
      });

      const oauthCustomOnlyUser = await User.create({
        campusId: campusA._id,
        fullName: 'OAuth Custom User',
        email: 'oauth.custom@alphatech.edu',
        campusRole: 'STUDENT',
        isActive: true,
      });
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: customClub._id,
        userId: oauthCustomOnlyUser._id,
        status: 'ACTIVE',
      });

      const runOAuth = async (email, fullName, sub) => {
        let redirectLocation = null;
        await handleFederatedLogin(
          {},
          {
            cookie: () => {},
            redirect: (loc) => {
              redirectLocation = loc;
            },
          },
          { provider: 'GOOGLE', providerUserId: sub, email, fullName }
        );
        return redirectLocation;
      };

      // Custom-only user (zero legacy Membership rows!) routes straight to customClub
      const customRedirect = await runOAuth(
        oauthCustomOnlyUser.email,
        oauthCustomOnlyUser.fullName,
        'sub-custom-only-1'
      );
      expect(customRedirect).toContain(`/clubs/${customClub._id}`);

      // Legacy-only user routes to legacyClub
      const oauthLegacyUser = await User.create({
        campusId: campusA._id,
        fullName: 'OAuth Legacy User',
        email: 'oauth.legacy@alphatech.edu',
        campusRole: 'STUDENT',
        isActive: true,
      });
      await Membership.create({
        campusId: campusA._id,
        clubId: legacyClub._id,
        userId: oauthLegacyUser._id,
        academicTermId: termACurrent._id,
        clubRole: 'CORE_TEAM',
        status: 'ACTIVE',
      });
      const legacyRedirect = await runOAuth(
        oauthLegacyUser.email,
        oauthLegacyUser.fullName,
        'sub-legacy-only-1'
      );
      expect(legacyRedirect).toContain(`/clubs/${legacyClub._id}`);

      // Multi-club honors active lastActiveClubId
      await User.findByIdAndUpdate(oauthCustomOnlyUser._id, {
        $set: { lastActiveClubId: legacyClub._id },
      });
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: legacyClub._id,
        userId: oauthCustomOnlyUser._id,
        status: 'ACTIVE',
      });
      const multiRedirect = await runOAuth(
        oauthCustomOnlyUser.email,
        oauthCustomOnlyUser.fullName,
        'sub-custom-only-1'
      );
      expect(multiRedirect).toContain(`/clubs/${legacyClub._id}`);

      // Departed / LEFT club does not hijack redirect (falls back to remaining customClub)
      await ClubMembership.updateOne(
        { clubId: legacyClub._id, userId: oauthCustomOnlyUser._id },
        { $set: { status: 'LEFT' } }
      );
      const fallbackRedirect = await runOAuth(
        oauthCustomOnlyUser.email,
        oauthCustomOnlyUser.fullName,
        'sub-custom-only-1'
      );
      expect(fallbackRedirect).toContain(`/clubs/${customClub._id}`);

      // Zero active club memberships -> /my-work
      const zeroRedirect = await runOAuth(member4.email, member4.fullName, 'sub-zero-clubs-1');
      expect(zeroRedirect).toContain('/my-work');
    });

    it('runs migration in dry-run by default without mutations and safely migrates with conflict detection when applied', async () => {
      const legacyOnlyClub = await Club.create({
        campusId: campusA._id,
        name: 'Migratable Legacy Club',
        code: 'MLC1',
        slug: 'migratable-legacy-club',
        category: 'SOCIAL',
        status: 'ACTIVE',
        structureMode: 'LEGACY',
        activeTermId: termACurrent._id,
      });

      // Normal active member (member1)
      await Membership.create({
        campusId: campusA._id,
        clubId: legacyOnlyClub._id,
        userId: member1._id,
        academicTermId: termACurrent._id,
        clubRole: 'PRESIDENT',
        status: 'ACTIVE',
      });

      // member2 has LEFT ClubMembership + stale ACTIVE legacy -> STATUS_CONFLICT (must NOT resurrect)
      await ClubMembership.create({
        campusId: campusA._id,
        clubId: legacyOnlyClub._id,
        userId: member2._id,
        status: 'LEFT',
      });
      await Membership.create({
        campusId: campusA._id,
        clubId: legacyOnlyClub._id,
        userId: member2._id,
        academicTermId: termACurrent._id,
        clubRole: 'GENERAL_MEMBER',
        status: 'ACTIVE',
      });

      // member3 has conflicting active roles in the same current term -> CONFLICTING_ACTIVE_ROLES
      await Membership.create({
        campusId: campusA._id,
        clubId: legacyOnlyClub._id,
        userId: member3._id,
        academicTermId: termACurrent._id,
        clubRole: 'SECRETARY',
        status: 'ACTIVE',
      });
      await Membership.create({
        campusId: campusA._id,
        clubId: legacyOnlyClub._id,
        userId: member3._id,
        academicTermId: termAPast._id,
        clubRole: 'CORE_TEAM',
        status: 'ACTIVE',
      });

      // 1. Default dry-run must make ZERO writes
      const dryReport = await migrateAllLegacyClubs({ clubId: legacyOnlyClub._id });
      expect(dryReport.mode).toBe('dry-run');
      expect(dryReport.conflicts.some((c) => c.type === 'STATUS_CONFLICT')).toBe(true);
      expect(dryReport.conflicts.some((c) => c.type === 'CONFLICTING_ACTIVE_ROLES')).toBe(true);
      expect(
        await ClubMembership.countDocuments({ clubId: legacyOnlyClub._id, userId: member1._id })
      ).toBe(0);
      expect(await ClubPosition.countDocuments({ clubId: legacyOnlyClub._id })).toBe(0);

      // 2. Apply mode migrates clean member1, skips conflicts, preserves legacy Membership rows
      const applyReport = await migrateAllLegacyClubs({
        clubId: legacyOnlyClub._id,
        apply: true,
        actorId: adminA._id,
      });
      expect(applyReport.mode).toBe('apply');
      expect(applyReport.clubResults[0].migratedMembers).toBe(1);
      expect(applyReport.conflicts.some((c) => c.type === 'STATUS_CONFLICT')).toBe(true);
      expect(applyReport.conflicts.some((c) => c.type === 'CONFLICTING_ACTIVE_ROLES')).toBe(true);

      const migratedM1 = await ClubMembership.findOne({
        clubId: legacyOnlyClub._id,
        userId: member1._id,
      }).lean();
      expect(migratedM1?.status).toBe('ACTIVE');

      const preservedM2 = await ClubMembership.findOne({
        clubId: legacyOnlyClub._id,
        userId: member2._id,
      }).lean();
      expect(preservedM2?.status).toBe('LEFT');

      // Legacy Membership rows preserved untouched
      expect(await Membership.countDocuments({ clubId: legacyOnlyClub._id })).toBe(4);

      // 3. Idempotent re-run creates 0 duplicates
      const positionsBefore = await ClubPosition.countDocuments({ clubId: legacyOnlyClub._id });
      const assignsBefore = await ClubPositionAssignment.countDocuments({ clubId: legacyOnlyClub._id });
      await migrateAllLegacyClubs({
        clubId: legacyOnlyClub._id,
        apply: true,
        actorId: adminA._id,
      });
      expect(await ClubPosition.countDocuments({ clubId: legacyOnlyClub._id })).toBe(positionsBefore);
      expect(await ClubPositionAssignment.countDocuments({ clubId: legacyOnlyClub._id })).toBe(
        assignsBefore
      );
    });
  });

  describe('Workstream B: Campus Club Moderation & Platform Campus Provisioning', () => {
    it('enforces strict campus-admin authorization, club lifecycle state transitions, history preservation on archive, and audit logs', async () => {
      // Create club in PENDING_REVIEW via student wizard activation (campus requires approval)
      const draftRes = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', ownerACookie)
        .send({ name: 'Pending Robotics Guild', code: 'PRG1', category: 'TECHNICAL' });
      expect(draftRes.status).toBe(201);
      const pendingClubId = draftRes.body.data.club._id;

      const actRes = await request(app)
        .post(`/api/v1/clubs/${pendingClubId}/wizard/activate`)
        .set('Cookie', ownerACookie)
        .send({ invitations: [] });
      expect(actRes.status).toBe(200);
      expect(actRes.body.data.club.status).toBe('PENDING_REVIEW');

      // Seed institutional history on this club to verify archive preserves all records
      const memRow = await ClubMembership.findOne({ clubId: pendingClubId, userId: ownerA._id });
      const posRow = await ClubPosition.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        name: 'Founder',
        slug: 'founder',
        permissions: ['club.view_overview'],
      });
      await ClubPositionAssignment.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        membershipId: memRow._id,
        userId: ownerA._id,
        positionId: posRow._id,
        status: 'ACTIVE',
      });
      await Event.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        academicTermId: termACurrent._id,
        leadOrganizerId: ownerA._id,
        title: 'Founding Demo',
        eventType: 'MEETUP',
        startDate: new Date(),
        endDate: new Date(),
        createdById: ownerA._id,
      });
      await Decision.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        academicTermId: termACurrent._id,
        recordedById: ownerA._id,
        title: 'Adopt constitution',
        summary: 'Initial governance charter ratified',
      });
      await KnowledgeItem.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        academicTermId: termACurrent._id,
        title: 'Onboarding Playbook',
        category: 'SOP',
        content: 'Initial SOP',
        authorId: ownerA._id,
      });
      await Handover.create({
        campusId: campusA._id,
        clubId: pendingClubId,
        outgoingLeaderId: ownerA._id,
        incomingLeaderId: member1._id,
        fromTermId: termAPast._id,
        toTermId: termACurrent._id,
        status: 'DRAFT',
      });

      // Authorization checks: student, owner, faculty, and cross-campus admin all blocked
      for (const badCookie of [member1Cookie, ownerACookie, facultyACookie, adminBCookie]) {
        const listDenied = await request(app)
          .get(`/api/v1/campuses/${campusA._id}/governance/clubs`)
          .set('Cookie', badCookie);
        expect([403, 404]).toContain(listDenied.status);

        const approveDenied = await request(app)
          .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/approve`)
          .set('Cookie', badCookie)
          .send({});
        expect([403, 404]).toContain(approveDenied.status);
      }

      // Authorized Campus Admin lists PENDING_REVIEW queue & inspects detail
      const queueRes = await request(app)
        .get(`/api/v1/campuses/${campusA._id}/governance/clubs?status=PENDING_REVIEW`)
        .set('Cookie', adminACookie);
      expect(queueRes.status).toBe(200);
      expect(queueRes.body.data.clubs.some((c) => c._id === pendingClubId)).toBe(true);

      const detailRes = await request(app)
        .get(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}`)
        .set('Cookie', adminACookie);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.stats.activeMemberCount).toBe(1);

      // Reject requires reason -> 400 when missing, works when provided -> INACTIVE
      const draft2 = await Club.create({
        campusId: campusA._id,
        workspaceOwnerId: ownerA._id,
        name: 'Rejectable Club',
        code: 'REJC',
        slug: 'rejectable-club',
        category: 'CULTURAL',
        status: 'PENDING_REVIEW',
      });
      const noReasonReject = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${draft2._id}/reject`)
        .set('Cookie', adminACookie)
        .send({ reason: 'x' });
      expect(noReasonReject.status).toBe(400);

      const okReject = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${draft2._id}/reject`)
        .set('Cookie', adminACookie)
        .send({ reason: 'Missing faculty sponsor details' });
      expect(okReject.status).toBe(200);
      expect(okReject.body.data.status).toBe('INACTIVE');

      // Approve -> ACTIVE, Probation -> PROBATION, Reinstate -> ACTIVE, Inactivate -> INACTIVE, Archive -> ARCHIVED
      const okApprove = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/approve`)
        .set('Cookie', adminACookie)
        .send({ reason: 'Verified charter' });
      expect(okApprove.status).toBe(200);
      expect(okApprove.body.data.status).toBe('ACTIVE');

      const probRes = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/probation`)
        .set('Cookie', adminACookie)
        .send({ reason: 'Late safety form' });
      expect(probRes.status).toBe(200);
      expect(probRes.body.data.status).toBe('PROBATION');

      const reinstateRes = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/reinstate`)
        .set('Cookie', adminACookie)
        .send({ reason: 'Safety form filed' });
      expect(reinstateRes.status).toBe(200);
      expect(reinstateRes.body.data.status).toBe('ACTIVE');

      const archiveRes = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/archive`)
        .set('Cookie', adminACookie)
        .send({ reason: 'Concluded chapter' });
      expect(archiveRes.status).toBe(200);
      expect(archiveRes.body.data.status).toBe('ARCHIVED');
      expect(archiveRes.body.data.club.archivedAt).toBeTruthy();

      // Invalid transition from ARCHIVED -> 409
      const badReinstate = await request(app)
        .post(`/api/v1/campuses/${campusA._id}/governance/clubs/${pendingClubId}/reinstate`)
        .set('Cookie', adminACookie)
        .send({});
      expect(badReinstate.status).toBe(409);
      expect(badReinstate.body.error.code).toBe('INVALID_STATUS_TRANSITION');

      // Archived club excluded from active public listing, yet all history preserved intact
      const publicList = await request(app).get('/api/v1/clubs').set('Cookie', ownerACookie);
      expect(publicList.status).toBe(200);
      expect(publicList.body.data.clubs.some((c) => c._id === pendingClubId)).toBe(false);

      expect(await ClubMembership.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(await ClubPositionAssignment.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(await Event.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(await Decision.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(await KnowledgeItem.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(await Handover.countDocuments({ clubId: pendingClubId })).toBe(1);
      expect(
        await AuditLog.countDocuments({
          clubId: pendingClubId,
          action: {
            $in: [
              'CLUB_APPROVED',
              'CLUB_PLACED_ON_PROBATION',
              'CLUB_REINSTATED',
              'CLUB_ARCHIVED',
            ],
          },
        })
      ).toBe(4);
    });

    it('restricts CampusRequest provisioning queue to PLATFORM_ADMIN and provisions campuses atomically under concurrency', async () => {
      const camReq1 = await CampusRequest.create({
        userId: member1._id,
        email: member1.email,
        universityName: 'Gamma Polytechnic Institute',
        domain: 'gammapoly.edu',
        city: 'Boston',
        notes: 'Engineering clubs campus',
        status: 'SUBMITTED',
      });

      const camReqDupDomain = await CampusRequest.create({
        userId: member2._id,
        email: member2.email,
        universityName: 'Duplicate Alpha Branch',
        domain: campusA.domain,
        status: 'SUBMITTED',
      });

      const camReqReject = await CampusRequest.create({
        userId: member3._id,
        email: member3.email,
        universityName: 'Unverified Personal Domain',
        domain: 'gmail.com',
        status: 'SUBMITTED',
      });

      // Campus Admin & Student must receive 403 FORBIDDEN_PLATFORM_ADMIN
      for (const cookie of [adminACookie, member1Cookie]) {
        const deniedList = await request(app)
          .get('/api/v1/governance/campus-requests')
          .set('Cookie', cookie);
        expect(deniedList.status).toBe(403);
        expect(deniedList.body.error.code).toBe('FORBIDDEN_PLATFORM_ADMIN');

        const deniedApprove = await request(app)
          .post(`/api/v1/governance/campus-requests/${camReq1._id}/approve`)
          .set('Cookie', cookie)
          .send({});
        expect(deniedApprove.status).toBe(403);
      }

      // Platform Admin inspects queue and detail
      const listRes = await request(app)
        .get('/api/v1/governance/campus-requests?status=SUBMITTED')
        .set('Cookie', platformAdminCookie);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.requests.some((r) => r._id === camReq1._id.toString())).toBe(true);

      const detRes = await request(app)
        .get(`/api/v1/governance/campus-requests/${camReq1._id}`)
        .set('Cookie', platformAdminCookie);
      expect(detRes.status).toBe(200);
      expect(detRes.body.data.request.domain).toBe('gammapoly.edu');

      // Domain/slug conflict -> 409 CAMPUS_CONFLICT without creating duplicate Campus
      const conflictRes = await request(app)
        .post(`/api/v1/governance/campus-requests/${camReqDupDomain._id}/approve`)
        .set('Cookie', platformAdminCookie)
        .send({});
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.error.code).toBe('CAMPUS_CONFLICT');
      expect(await Campus.countDocuments({ domain: campusA.domain })).toBe(1);

      // Concurrent approval race on camReq1 -> exactly one 200 and one 409, creating only 1 Campus
      const [ap1, ap2] = await Promise.all([
        request(app)
          .post(`/api/v1/governance/campus-requests/${camReq1._id}/approve`)
          .set('Cookie', platformAdminCookie)
          .send({ reviewNotes: 'Verified registrar' }),
        request(app)
          .post(`/api/v1/governance/campus-requests/${camReq1._id}/approve`)
          .set('Cookie', platformAdminCookie)
          .send({ reviewNotes: 'Parallel retry' }),
      ]);
      const approveStatuses = [ap1.status, ap2.status].sort();
      expect(approveStatuses).toEqual([200, 409]);
      expect(await Campus.countDocuments({ domain: 'gammapoly.edu' })).toBe(1);

      const provisionedCampus = await Campus.findOne({ domain: 'gammapoly.edu' }).lean();
      const updatedReq1 = await CampusRequest.findById(camReq1._id).lean();
      expect(updatedReq1.status).toBe('PROVISIONED');
      expect(updatedReq1.provisionedCampusId.toString()).toBe(provisionedCampus._id.toString());

      // Rejecting already provisioned -> 409; rejecting valid pending request -> 200
      const reReject = await request(app)
        .post(`/api/v1/governance/campus-requests/${camReq1._id}/reject`)
        .set('Cookie', platformAdminCookie)
        .send({ reason: 'Too late' });
      expect(reReject.status).toBe(409);

      const okReject = await request(app)
        .post(`/api/v1/governance/campus-requests/${camReqReject._id}/reject`)
        .set('Cookie', platformAdminCookie)
        .send({ reason: 'Consumer webmail domain is ineligible' });
      expect(okReject.status).toBe(200);
      expect(okReject.body.data.request.status).toBe('REJECTED');
      expect(okReject.body.data.request.rejectionReason).toBe(
        'Consumer webmail domain is ineligible'
      );
      expect(
        await AuditLog.countDocuments({
          targetType: 'CampusRequest',
          action: { $in: ['CAMPUS_REQUEST_APPROVED', 'CAMPUS_REQUEST_REJECTED'] },
        })
      ).toBe(2);
    });
  });

  describe('Workstream C & D: Concurrency Safety & Member Lifecycle', () => {
    let concClub;
    let maxOnePos;
    let multiPos;
    let posCycleA;
    let posCycleB;

    beforeAll(async () => {
      concClub = await Club.create({
        campusId: campusA._id,
        workspaceOwnerId: ownerA._id,
        name: 'Concurrency & Lifecycle Club',
        code: 'CONC1',
        slug: 'concurrency-lifecycle-club',
        category: 'TECHNICAL',
        status: 'ACTIVE',
        structureMode: 'CUSTOM',
        visibility: 'PUBLIC_CAMPUS',
        joinPolicy: 'REQUEST_APPROVAL',
        activeTermId: termACurrent._id,
      });

      await ClubMembership.create([
        { campusId: campusA._id, clubId: concClub._id, userId: ownerA._id, status: 'ACTIVE' },
        { campusId: campusA._id, clubId: concClub._id, userId: member1._id, status: 'ACTIVE' },
        { campusId: campusA._id, clubId: concClub._id, userId: member2._id, status: 'ACTIVE' },
        { campusId: campusA._id, clubId: concClub._id, userId: member3._id, status: 'ACTIVE' },
      ]);

      maxOnePos = await ClubPosition.create({
        campusId: campusA._id,
        clubId: concClub._id,
        name: 'Single Seat Treasurer',
        slug: 'single-seat-treasurer',
        maxHolders: 1,
        permissions: ['events.view', 'members.view'],
      });

      multiPos = await ClubPosition.create({
        campusId: campusA._id,
        clubId: concClub._id,
        name: 'General Steward',
        slug: 'general-steward',
        maxHolders: 5,
        permissions: ['members.manage', 'members.view'],
      });

      posCycleA = await ClubPosition.create({
        campusId: campusA._id,
        clubId: concClub._id,
        name: 'Chair Alpha',
        slug: 'chair-alpha',
        permissions: ['events.view'],
      });

      posCycleB = await ClubPosition.create({
        campusId: campusA._id,
        clubId: concClub._id,
        name: 'Chair Beta',
        slug: 'chair-beta',
        permissions: ['events.view'],
      });
    });

    it('enforces maxHolders: 1 under simultaneous assignPositionToMember requests', async () => {
      const results = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: member1._id.toString(), positionId: maxOnePos._id.toString() }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: member2._id.toString(), positionId: maxOnePos._id.toString() }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: member3._id.toString(), positionId: maxOnePos._id.toString() }),
      ]);

      const successes = results.filter((r) => r.status === 201);
      const conflicts = results.filter((r) => r.status === 409);
      expect(successes).toHaveLength(1);
      expect(conflicts).toHaveLength(2);
      expect(
        await ClubPositionAssignment.countDocuments({
          clubId: concClub._id,
          positionId: maxOnePos._id,
          status: 'ACTIVE',
        })
      ).toBe(1);
    });

    it('prevents duplicate concurrent active position assignments, duplicate pending invites, and duplicate pending join requests', async () => {
      // 1. Concurrent same-user same-position assignment -> 1x 201, rest 409
      const [dupA, dupB] = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: member1._id.toString(), positionId: multiPos._id.toString() }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/assignments`)
          .set('Cookie', ownerACookie)
          .send({ userId: member1._id.toString(), positionId: multiPos._id.toString() }),
      ]);
      expect([dupA.status, dupB.status].sort()).toEqual([201, 409]);
      expect(
        await ClubPositionAssignment.countDocuments({
          clubId: concClub._id,
          userId: member1._id,
          positionId: multiPos._id,
          status: 'ACTIVE',
        })
      ).toBe(1);

      // 2. Concurrent pending invitation creation -> 1x 201, 1x 409
      const [invA, invB] = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/invitations`)
          .set('Cookie', ownerACookie)
          .send({ email: member4.email, intendedPositionIds: [maxOnePos._id.toString()] }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/invitations`)
          .set('Cookie', ownerACookie)
          .send({ email: member4.email, intendedPositionIds: [maxOnePos._id.toString()] }),
      ]);
      expect([invA.status, invB.status].sort()).toEqual([201, 409]);
      expect(
        await ClubInvitation.countDocuments({
          clubId: concClub._id,
          email: member4.email,
          status: 'PENDING',
        })
      ).toBe(1);

      const createdInvite = [invA, invB].find((r) => r.status === 201);
      const rawToken = createdInvite.body.data.inviteToken;

      // Accepting invitation when maxOnePos is ALREADY full must fail 409 and rollback membership + keep invitation PENDING
      const fullAccept = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', member4Cookie)
        .send({ token: rawToken });
      expect(fullAccept.status).toBe(409);
      expect(fullAccept.body.error.code).toBe('HOLDER_LIMIT_REACHED');
      expect(await ClubMembership.countDocuments({ clubId: concClub._id, userId: member4._id })).toBe(0);
      const stillPendingInv = await ClubInvitation.findOne({
        clubId: concClub._id,
        email: member4.email,
      }).lean();
      expect(stillPendingInv.status).toBe('PENDING');

      // 3. Concurrent duplicate join requests from member4 -> 1x 201, 1x 409
      const [jrA, jrB] = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/join-requests`)
          .set('Cookie', member4Cookie)
          .send({ message: 'Attempt 1' }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/join-requests`)
          .set('Cookie', member4Cookie)
          .send({ message: 'Attempt 2' }),
      ]);
      expect([jrA.status, jrB.status].sort()).toEqual([201, 409]);
      expect(
        await ClubJoinRequest.countDocuments({
          clubId: concClub._id,
          userId: member4._id,
          status: 'PENDING',
        })
      ).toBe(1);

      const jrId = [jrA, jrB].find((r) => r.status === 201).body.data.joinRequest._id;

      // Concurrent review approvals -> exactly one 200 and one 409
      const [rev1, rev2] = await Promise.all([
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/join-requests/${jrId}/review`)
          .set('Cookie', ownerACookie)
          .send({ decision: 'APPROVED' }),
        request(app)
          .post(`/api/v1/clubs/${concClub._id}/join-requests/${jrId}/review`)
          .set('Cookie', ownerACookie)
          .send({ decision: 'APPROVED' }),
      ]);
      expect([rev1.status, rev2.status].sort()).toEqual([200, 409]);
      expect(
        await ClubMembership.countDocuments({ clubId: concClub._id, userId: member4._id, status: 'ACTIVE' })
      ).toBe(1);
    });

    it('enforces single-use invitation acceptance race & prevents concurrent opposing parentPositionId hierarchy cycles', async () => {
      // Single-use invitation race for a fresh invite with open slot (multiPos)
      const invMember4Open = await request(app)
        .post(`/api/v1/clubs/${concClub._id}/invitations`)
        .set('Cookie', ownerACookie)
        .send({ email: adminA.email, intendedPositionIds: [multiPos._id.toString()] });
      expect(invMember4Open.status).toBe(201);
      const token = invMember4Open.body.data.inviteToken;

      const [acc1, acc2] = await Promise.all([
        request(app).post('/api/v1/invitations/accept').set('Cookie', adminACookie).send({ token }),
        request(app).post('/api/v1/invitations/accept').set('Cookie', adminACookie).send({ token }),
      ]);
      expect([acc1.status, acc2.status].sort()).toEqual([200, 409]);

      // Opposing parentPositionId race: posCycleA -> posCycleB vs posCycleB -> posCycleA
      const [pRes1, pRes2] = await Promise.all([
        request(app)
          .patch(`/api/v1/clubs/${concClub._id}/positions/${posCycleA._id}`)
          .set('Cookie', ownerACookie)
          .send({ parentPositionId: posCycleB._id.toString() }),
        request(app)
          .patch(`/api/v1/clubs/${concClub._id}/positions/${posCycleB._id}`)
          .set('Cookie', ownerACookie)
          .send({ parentPositionId: posCycleA._id.toString() }),
      ]);

      const okCount = [pRes1, pRes2].filter((r) => r.status === 200).length;
      expect(okCount).toBeLessThanOrEqual(1);

      const [aDoc, bDoc] = await Promise.all([
        ClubPosition.findById(posCycleA._id).lean(),
        ClubPosition.findById(posCycleB._id).lean(),
      ]);
      const hasCycle =
        aDoc?.parentPositionId?.toString() === posCycleB._id.toString() &&
        bDoc?.parentPositionId?.toString() === posCycleA._id.toString();
      expect(hasCycle).toBe(false);
    });

    it('handles voluntary leaveClub and owner-protected authorized removeMember while preserving history', async () => {
      // Sole workspaceOwnerId cannot leave without transferring ownership -> 409
      const ownerLeave = await request(app)
        .post(`/api/v1/clubs/${concClub._id}/leave`)
        .set('Cookie', ownerACookie)
        .send({ reason: 'Trying to leave' });
      expect(ownerLeave.status).toBe(409);

      // member2 leaves voluntarily -> 200, status LEFT, assignments ENDED
      await ClubPositionAssignment.create({
        campusId: campusA._id,
        clubId: concClub._id,
        membershipId: (await ClubMembership.findOne({ clubId: concClub._id, userId: member2._id }))._id,
        userId: member2._id,
        positionId: posCycleB._id,
        status: 'ACTIVE',
      });
      const memberLeave = await request(app)
        .post(`/api/v1/clubs/${concClub._id}/leave`)
        .set('Cookie', member2Cookie)
        .send({ reason: 'Graduating this term' });
      expect(memberLeave.status).toBe(200);
      const m2After = await ClubMembership.findOne({
        clubId: concClub._id,
        userId: member2._id,
      }).lean();
      expect(m2After.status).toBe('LEFT');
      expect(m2After.leftReason).toBe('Graduating this term');
      expect(
        await ClubPositionAssignment.countDocuments({
          clubId: concClub._id,
          userId: member2._id,
          status: 'ACTIVE',
        })
      ).toBe(0);
      expect(
        await ClubPositionAssignment.countDocuments({
          clubId: concClub._id,
          userId: member2._id,
          status: 'ENDED',
        })
      ).toBeGreaterThanOrEqual(1);

      // Unauthorized member4 cannot remove member3 -> 403
      const unauthRemove = await request(app)
        .delete(`/api/v1/clubs/${concClub._id}/members/${member3._id}`)
        .set('Cookie', member4Cookie);
      expect(unauthRemove.status).toBe(403);

      // member1 (has General Steward with members.manage) cannot remove self via DELETE -> 400
      const selfRemove = await request(app)
        .delete(`/api/v1/clubs/${concClub._id}/members/${member1._id}`)
        .set('Cookie', member1Cookie);
      expect(selfRemove.status).toBe(400);

      // Removing a user not belonging to this club -> 404
      const foreignUser = await User.findById(adminB._id).lean();
      const crossClubRemove = await request(app)
        .delete(`/api/v1/clubs/${concClub._id}/members/${foreignUser._id}`)
        .set('Cookie', ownerACookie);
      expect(crossClubRemove.status).toBe(404);

      // Owner removes member3 with reason -> 200, history preserved as INACTIVE + removedById + AuditLog
      const okRemove = await request(app)
        .delete(`/api/v1/clubs/${concClub._id}/members/${member3._id}`)
        .set('Cookie', ownerACookie)
        .send({ reason: 'Inactive this semester' });
      expect(okRemove.status).toBe(200);

      const m3After = await ClubMembership.findOne({
        clubId: concClub._id,
        userId: member3._id,
      }).lean();
      expect(m3After.status).toBe('LEFT');
      expect(m3After.removedById.toString()).toBe(ownerA._id.toString());
      expect(
        await AuditLog.countDocuments({
          clubId: concClub._id,
          action: { $in: ['MEMBER_LEFT', 'MEMBER_REMOVED'] },
        })
      ).toBeGreaterThanOrEqual(2);
    });
  });
});
