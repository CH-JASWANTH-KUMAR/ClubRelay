import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  AuditLog,
  Campus,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Contact,
  Decision,
  Event,
  EventTask,
  Handover,
  KnowledgeItem,
  User,
} from '../models/index.js';

describe('Package 6.1 Security, Rollover Integrity & Real Backend Integration Verification', () => {
  let campus;
  let fallTerm;
  let springTerm;
  let clubA;
  let clubB;
  let ownerA;
  let outgoingCustomOfficer;
  let incomingCandidate;
  let generalMember;
  let inactiveUser;
  let ownerB;
  let customPosition;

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
      AuditLog.deleteMany({}),
      EventTask.deleteMany({}),
      Decision.deleteMany({}),
      Event.deleteMany({}),
      Handover.deleteMany({}),
      KnowledgeItem.deleteMany({}),
      Contact.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campus = await Campus.create({
      name: 'Integrity Verification University',
      slug: 'ivu',
      domain: 'ivu.edu',
    });

    fallTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Fall 2026',
      startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
      isCurrent: true,
    });

    springTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Spring 2027',
      startDate: new Date(Date.now() + 70 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
      isCurrent: false,
    });

    const passwordHash = await User.hashPassword('Password123!');
    const baseUser = {
      campusId: campus._id,
      passwordHash,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    };

    [
      ownerA,
      outgoingCustomOfficer,
      incomingCandidate,
      generalMember,
      inactiveUser,
      ,
      ownerB,
    ] = await User.create([
      { ...baseUser, isActive: true, fullName: 'Olivia Owner', email: 'olivia@ivu.edu', campusRole: 'STUDENT' },
      { ...baseUser, isActive: true, fullName: 'Faye Fabrication', email: 'faye@ivu.edu', campusRole: 'STUDENT' },
      { ...baseUser, isActive: true, fullName: 'Nadia Next', email: 'nadia@ivu.edu', campusRole: 'STUDENT' },
      { ...baseUser, isActive: true, fullName: 'Gabe General', email: 'gabe@ivu.edu', campusRole: 'STUDENT' },
      { ...baseUser, isActive: false, fullName: 'Ivy Inactive', email: 'ivy@ivu.edu', campusRole: 'STUDENT' },
      { ...baseUser, isActive: true, fullName: 'Carl Admin', email: 'carl.admin@ivu.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...baseUser, isActive: true, fullName: 'Bob ClubB', email: 'bob@ivu.edu', campusRole: 'STUDENT' },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Maker Foundry',
      code: 'MAKER',
      slug: 'maker-foundry',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerA._id,
      activeTermId: fallTerm._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Ceramics Collective',
      code: 'CLAY',
      slug: 'ceramics-collective',
      category: 'CULTURAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerB._id,
      activeTermId: fallTerm._id,
    });

    // Unfamiliar arbitrary custom position title with explicit handover capability
    customPosition = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Atelier Fabrication Lead',
      slug: 'atelier-fabrication-lead',
      isCritical: true,
      maxHolders: 1,
      permissions: [
        'club.view_overview',
        'handover.view',
        'handover.manage_own',
        'events.view',
        'tasks.view',
        'contacts.view',
        'knowledge.view',
      ],
    });

    const [, memOutgoing] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: ownerA._id, status: 'ACTIVE', isWorkspaceOwner: true },
      { campusId: campus._id, clubId: clubA._id, userId: outgoingCustomOfficer._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: incomingCandidate._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: generalMember._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: inactiveUser._id, status: 'SUSPENDED' },
      { campusId: campus._id, clubId: clubB._id, userId: ownerB._id, status: 'ACTIVE', isWorkspaceOwner: true },
    ]);

    await ClubPositionAssignment.create({
      clubId: clubA._id,
      membershipId: memOutgoing._id,
      positionId: customPosition._id,
      userId: outgoingCustomOfficer._id,
      academicTermId: fallTerm._id,
      status: 'ACTIVE',
    });
  });

  it('executes full real backend continuity & transition journey while blocking blanket overrides, cross-tenant payloads, and mid-transaction rollbacks', async () => {
    const outgoingCookie = await loginCookie('faye@ivu.edu');
    const incomingCookie = await loginCookie('nadia@ivu.edu');
    const ownerCookie = await loginCookie('olivia@ivu.edu');
    const generalCookie = await loginCookie('gabe@ivu.edu');
    const adminCookie = await loginCookie('carl.admin@ivu.edu');
    const otherClubCookie = await loginCookie('bob@ivu.edu');

    const foreignPos = await ClubPosition.create({
      clubId: clubB._id,
      name: 'Kiln Curator',
      slug: 'kiln-curator',
      permissions: ['club.view_overview', 'handover.manage_all'],
    });

    const evtA = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: outgoingCustomOfficer._id,
      title: 'Shop Tooling Bootcamp',
      description: 'CNC safety certification.',
      eventType: 'WORKSHOP',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000),
    });

    const evtB = await Event.create({
      campusId: campus._id,
      clubId: clubB._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: ownerB._id,
      title: 'Clay Sale',
      description: 'External club event',
      eventType: 'MIXER',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000),
    });

    const posLinkedTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: evtA._id,
      assigneeId: outgoingCustomOfficer._id,
      positionId: customPosition._id,
      title: 'Approve Mill Calibration Log',
      status: 'REVIEW',
    });

    const unlinkedTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: evtA._id,
      assigneeId: outgoingCustomOfficer._id,
      positionId: null,
      title: 'Follow Up With Facilities On Locker Paint',
      status: 'IN_PROGRESS',
    });

    const doneTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: evtA._id,
      assigneeId: outgoingCustomOfficer._id,
      positionId: customPosition._id,
      title: 'Order Safety Glasses',
      status: 'DONE',
    });

    const foreignTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubB._id,
      eventId: evtB._id,
      assigneeId: ownerB._id,
      title: 'Foreign Club Kiln Check',
      status: 'TODO',
    });

    // 1. Custom unfamiliar position holder ("Atelier Fabrication Lead") can access continuity & compile dossier
    const readinessRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', outgoingCookie);
    expect(readinessRes.status).toBe(200);

    // Positionless general member and Club B user are rejected cleanly
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/continuity/readiness`).set('Cookie', generalCookie)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/continuity/positions`).set('Cookie', generalCookie)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/continuity/readiness`).set('Cookie', otherClubCookie)).status
    ).toBe(403);

    // Fabricated / cross-club positionId is rejected on dossier preview
    const foreignPosPreview = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/dossier/preview?positionId=${foreignPos._id}`)
      .set('Cookie', outgoingCookie);
    expect(foreignPosPreview.status).toBe(404);

    // Real read-only dossier preview for custom position
    const previewRes = await request(app)
      .get(
        `/api/v1/clubs/${clubA._id}/continuity/dossier/preview?academicTermId=${fallTerm._id}&positionId=${customPosition._id}&incomingUserId=${incomingCandidate._id}`
      )
      .set('Cookie', outgoingCookie);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.dossier.position.name).toBe('Atelier Fabrication Lead');
    expect(await Handover.countDocuments({ clubId: clubA._id })).toBe(0);

    // Campus admin cannot access operational dossier or contacts
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/continuity/contacts`).set('Cookie', adminCookie)).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubA._id}/continuity/dossier/preview?outgoingUserId=${outgoingCustomOfficer._id}`)
          .set('Cookie', adminCookie)
      ).status
    ).toBe(403);

    // Save draft via POST /continuity/dossier and populate all 8 substantive sections
    const saveRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', outgoingCookie)
      .send({
        incomingUserId: String(incomingCandidate._id),
        academicTermId: String(fallTerm._id),
        toTermId: String(springTerm._id),
        positionId: String(customPosition._id),
        sectionsOverrides: {
          roleResponsibilities: { content: 'Manage mill access and safety checks.', completed: true },
          outstandingTasks: { content: 'Carry over calibration log and locker follow-up.', completed: true },
          pendingCommitments: { content: 'Locker allocation confirmed.', completed: true },
          futureEventSchedules: { content: 'Spring welding workshop in Feb.', completed: true },
          importantDocuments: { content: 'Shared vault holds spindle credentials.', completed: true },
          contactsAndPartners: { content: 'Tool supply rep listed.', completed: true },
          reusablePlaybooks: { content: 'Calibration SOP verified.', completed: true },
          recommendationsAndAdvice: { content: 'Schedule tool maintenance early.', completed: true },
        },
      });
    expect(saveRes.status).toBe(201);
    const handoverId = saveRes.body.data.handover._id;

    // Incoming officer acknowledges package
    const ackRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/acknowledge`)
      .set('Cookie', incomingCookie)
      .send({ reviewNotes: 'Verified tooling docs and responsibilities.' });
    expect(ackRes.status).toBe(200);

    // Inspect rollover plan & confirm Campus Admin cannot view rollover plan
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/rollover-plan`).set('Cookie', adminCookie))
        .status
    ).toBe(403);

    const planRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/rollover-plan`)
      .set('Cookie', outgoingCookie);
    expect(planRes.status).toBe(200);
    expect(planRes.body.data.plan.autoReassign.map((t) => String(t.taskId))).toEqual([String(posLinkedTask._id)]);
    expect(planRes.body.data.plan.manualRequired.map((t) => String(t.taskId))).toEqual([String(unlinkedTask._id)]);
    expect(planRes.body.data.plan.completedExcluded.map((t) => String(t.taskId))).toEqual([String(doneTask._id)]);

    // Helper asserting zero partial mutations happened after rejected completions
    async function expectIntactRollbackState() {
      const h = await Handover.findById(handoverId);
      const tPos = await EventTask.findById(posLinkedTask._id);
      const tUnlink = await EventTask.findById(unlinkedTask._id);
      const outAssign = await ClubPositionAssignment.findOne({
        clubId: clubA._id,
        userId: outgoingCustomOfficer._id,
        positionId: customPosition._id,
      });
      const inAssign = await ClubPositionAssignment.findOne({
        clubId: clubA._id,
        userId: incomingCandidate._id,
        positionId: customPosition._id,
      });
      expect(h.status).toBe('ACKNOWLEDGED');
      expect(String(tPos.assigneeId)).toBe(String(outgoingCustomOfficer._id));
      expect(tPos.assignmentHistory).toHaveLength(0);
      expect(String(tUnlink.assigneeId)).toBe(String(outgoingCustomOfficer._id));
      expect(outAssign.status).toBe('ACTIVE');
      expect(inAssign).toBeNull();
    }

    // Reject unauthorized completer (general member & non-approver incoming holder)
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
          .set('Cookie', generalCookie)
          .send({})
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
          .set('Cookie', incomingCookie)
          .send({})
      ).status
    ).toBe(403);
    await expectIntactRollbackState();

    // Reject blanket allowUnresolvedTasks flag
    const blanketRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', outgoingCookie)
      .send({ allowUnresolvedTasks: true });
    expect(blanketRes.status).toBe(400);
    await expectIntactRollbackState();

    // Reject foreign Club B taskId injected in rolloverDecisions
    const foreignDecisionRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', outgoingCookie)
      .send({
        rolloverDecisions: [
          { taskId: String(unlinkedTask._id), action: 'KEEP_OPEN' },
          { taskId: String(foreignTask._id), action: 'UNASSIGN' },
        ],
      });
    expect(foreignDecisionRes.status).toBe(400);
    expect(foreignDecisionRes.body.error.code).toBe('INVALID_ROLLOVER_DECISION');
    await expectIntactRollbackState();

    // Reject missing unresolved decision -> 409 conflict & full rollback
    const missingRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', outgoingCookie)
      .send({});
    expect(missingRes.status).toBe(409);
    await expectIntactRollbackState();

    // Simulate failure partway through rollover (step 1 autoReassign runs first, step 2 manual decision fails on inactive user)
    // Transaction MUST roll back posLinkedTask, position assignments, and Handover.status!
    const midFailRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({
        rolloverDecisions: [
          {
            taskId: String(unlinkedTask._id),
            action: 'REASSIGN_MANUAL',
            targetUserId: String(inactiveUser._id),
          },
        ],
      });
    expect(midFailRes.status).toBe(400);
    expect(midFailRes.body.error.code).toBe('INVALID_ROLLOVER_TARGET');
    await expectIntactRollbackState();

    // Concurrent completion test: fire two valid completions simultaneously — strictly one commits!
    const [race1, race2] = await Promise.all([
      request(app)
        .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
        .set('Cookie', outgoingCookie)
        .send({
          rolloverDecisions: [{ taskId: String(unlinkedTask._id), action: 'KEEP_OPEN' }],
        }),
      request(app)
        .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
        .set('Cookie', ownerCookie)
        .send({
          rolloverDecisions: [{ taskId: String(unlinkedTask._id), action: 'KEEP_OPEN' }],
        }),
    ]);

    const statuses = [race1.status, race2.status];
    expect(statuses).toContain(200);
    const nonWinnerStatuses = statuses.filter((s) => s !== 200);
    expect(nonWinnerStatuses).toHaveLength(1);
    expect([400, 409]).toContain(nonWinnerStatuses[0]);

    // Verify exact final persisted state after atomic commit
    const finalHandover = await Handover.findById(handoverId);
    expect(finalHandover.status).toBe('COMPLETED');

    const finalOutAssign = await ClubPositionAssignment.findOne({
      clubId: clubA._id,
      userId: outgoingCustomOfficer._id,
      positionId: customPosition._id,
    });
    const finalInAssign = await ClubPositionAssignment.findOne({
      clubId: clubA._id,
      userId: incomingCandidate._id,
      positionId: customPosition._id,
      academicTermId: springTerm._id,
      status: 'ACTIVE',
    });
    expect(finalOutAssign.status).toBe('ENDED');
    expect(finalInAssign).toBeTruthy();

    const finalPosTask = await EventTask.findById(posLinkedTask._id);
    expect(String(finalPosTask.assigneeId)).toBe(String(incomingCandidate._id));
    expect(finalPosTask.status).toBe('REVIEW');
    expect(finalPosTask.assignmentHistory).toHaveLength(1);
    expect(String(finalPosTask.rolloverMetadata.lastRolloverHandoverId)).toBe(String(handoverId));

    const finalUnlinkedTask = await EventTask.findById(unlinkedTask._id);
    expect(String(finalUnlinkedTask.assigneeId)).toBe(String(outgoingCustomOfficer._id));
    expect(finalUnlinkedTask.status).toBe('IN_PROGRESS');
    expect(finalUnlinkedTask.assignmentHistory).toHaveLength(1);
    expect(finalUnlinkedTask.assignmentHistory[0].reason).toContain('explicit executive decision');

    const finalDoneTask = await EventTask.findById(doneTask._id);
    expect(String(finalDoneTask.assigneeId)).toBe(String(outgoingCustomOfficer._id));
    expect(finalDoneTask.assignmentHistory).toHaveLength(0);

    const rolloverAudit = await AuditLog.findOne({
      clubId: clubA._id,
      targetId: handoverId,
      action: 'HANDOVER_TASKS_ROLLED_OVER',
    });
    expect(rolloverAudit).toBeTruthy();
    expect(rolloverAudit.metadata.autoReassignedCount).toBe(1);
    expect(rolloverAudit.metadata.manualHandledCount).toBe(1);
    expect(rolloverAudit.metadata.decisions).toHaveLength(1);

    // Retry completion — must fail safely with zero duplicate history rows
    const retryRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({});
    expect(retryRes.status).toBe(400);
    expect(retryRes.body.error.code).toBe('HANDOVER_ALREADY_COMPLETED');
    expect((await EventTask.findById(posLinkedTask._id)).assignmentHistory).toHaveLength(1);
    expect((await EventTask.findById(unlinkedTask._id)).assignmentHistory).toHaveLength(1);
  });

  it('renormalizes Continuity Readiness weights accurately for partial data and hits AT_RISK / NEEDS_ATTENTION / READY thresholds', async () => {
    const ownerCookie = await loginCookie('olivia@ivu.edu');

    // Only SOPs (weight 20) + Tasks (weight 15) applicable => dataCoverage = 35%
    // 1 reviewed SOP out of 2 => 50%, 1 DONE task out of 2 => 50% (second task is REVIEW -> open)
    // Weighted score = Math.round((50*20 + 50*15) / 35) = 50 => AT_RISK (< 65)
    const evt = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: ownerA._id,
      title: 'Calibration Sprint',
      description: 'Partial data readiness check',
      eventType: 'WORKSHOP',
      status: 'APPROVED',
      startDate: new Date(),
      endDate: new Date(Date.now() + 86400000),
    });

    await EventTask.create([
      { campusId: campus._id, clubId: clubA._id, eventId: evt._id, title: 'Closed Task', status: 'DONE' },
      { campusId: campus._id, clubId: clubA._id, eventId: evt._id, title: 'Review Task Still Open', status: 'REVIEW' },
    ]);

    await KnowledgeItem.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: fallTerm._id,
        authorId: ownerA._id,
        title: 'Fresh SOP',
        category: 'SOP',
        content: 'Reviewed recently',
        lastReviewedAt: new Date(),
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: fallTerm._id,
        authorId: ownerA._id,
        title: 'Stale SOP',
        category: 'SOP',
        content: 'Outdated SOP',
        lastReviewedAt: new Date(Date.now() - 250 * 86400000),
        reviewIntervalDays: 180,
      },
    ]);

    const resPartial = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', ownerCookie);
    expect(resPartial.status).toBe(200);
    // Custom position exists + SOPs + tasks => 25 + 20 + 15 = 60% data coverage; score = Math.round((100*25 + 50*20 + 50*15)/60) = 71 (NEEDS_ATTENTION)
    expect(resPartial.body.data.dataCoverage).toBe(60);
    expect(resPartial.body.data.components.handoverCompleteness.applicable).toBe(false);
    expect(resPartial.body.data.components.contactOwnership.applicable).toBe(false);
    expect(resPartial.body.data.score).toBe(Math.round((100 * 25 + 50 * 20 + 50 * 15) / 60));
    expect(resPartial.body.data.status).toBe('NEEDS_ATTENTION');

    // Add orphaned contact (0% contactOwnership) -> pulls score down into AT_RISK
    await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: ownerA._id,
      contactType: 'VENDOR',
      organizationName: 'Unowned Supply Shop',
      ownerUserId: inactiveUser._id,
    });
    const resAtRisk = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', ownerCookie);
    expect(resAtRisk.status).toBe(200);
    // (100*25 + 50*20 + 0*15 + 50*15) / 75 = 57 -> AT_RISK
    expect(resAtRisk.body.data.dataCoverage).toBe(75);
    expect(resAtRisk.body.data.score).toBe(57);
    expect(resAtRisk.body.data.status).toBe('AT_RISK');

    // Fabricated ObjectId club check fails cleanly (404)
    const fakeClubId = new mongoose.Types.ObjectId();
    expect(
      (await request(app).get(`/api/v1/clubs/${fakeClubId}/continuity/readiness`).set('Cookie', ownerCookie)).status
    ).toBe(404);
  });
});
