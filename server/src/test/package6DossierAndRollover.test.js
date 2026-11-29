import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  Attachment,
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

describe('Package 6 Wave 1: Outgoing Term Dossier, Knowledge Review & Transactional Task Rollover', () => {
  let campus;
  let fallTerm;
  let springTerm;
  let clubA;
  let clubB;
  let ownerA;
  let outgoingA;
  let incomingA;
  let thirdMemberA;
  let ownerB;
  let posLead;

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
      Attachment.deleteMany({}),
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
      name: 'Dossier Rollover University',
      slug: 'dru',
      domain: 'dru.edu',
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
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    };

    [ownerA, outgoingA, incomingA, thirdMemberA, , ownerB] = await User.create([
      { ...baseUser, fullName: 'Olivia Owner', email: 'olivia@dru.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Omar Outgoing', email: 'omar@dru.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Iris Incoming', email: 'iris@dru.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Theo Third', email: 'theo@dru.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Carl Admin', email: 'admin@dru.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...baseUser, fullName: 'Owen Other', email: 'owen@dru.edu', campusRole: 'STUDENT' },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'AI Builders Guild',
      code: 'AIBG',
      slug: 'ai-builders',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerA._id,
      activeTermId: fallTerm._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Poetry Union',
      code: 'POET',
      slug: 'poetry-union',
      category: 'CULTURAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerB._id,
      activeTermId: fallTerm._id,
    });

    posLead = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Programs Director',
      slug: 'programs-director',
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
        'knowledge.edit',
      ],
    });

    const [, memOutgoing] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: ownerA._id, status: 'ACTIVE', isWorkspaceOwner: true },
      { campusId: campus._id, clubId: clubA._id, userId: outgoingA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: incomingA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: thirdMemberA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, userId: ownerB._id, status: 'ACTIVE', isWorkspaceOwner: true },
    ]);

    await ClubPositionAssignment.create({
      clubId: clubA._id,
      membershipId: memOutgoing._id,
      positionId: posLead._id,
      userId: outgoingA._id,
      academicTermId: fallTerm._id,
      status: 'ACTIVE',
    });
  });

  it('compiles strictly read-only outgoing term dossier without cross-club leaks, saves idempotently, and enforces review timestamp integrity', async () => {
    const outgoingCookie = await loginCookie('omar@dru.edu');
    const ownerCookie = await loginCookie('olivia@dru.edu');
    const adminCookie = await loginCookie('admin@dru.edu');

    const eventA = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: outgoingA._id,
      title: 'Fall AI Summit',
      description: 'Annual technical symposium.',
      eventType: 'HACKATHON',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
    });

    const eventB = await Event.create({
      campusId: campus._id,
      clubId: clubB._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: ownerB._id,
      title: 'Secret Poetry Gala Club B',
      description: 'Foreign club data that must never leak.',
      eventType: 'MIXER',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
    });

    await EventTask.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        eventId: eventA._id,
        assigneeId: outgoingA._id,
        positionId: posLead._id,
        title: 'Confirm Auditorium AV Keys',
        status: 'REVIEW',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        eventId: eventA._id,
        assigneeId: outgoingA._id,
        positionId: posLead._id,
        title: 'Archived Old Check',
        status: 'DONE',
      },
    ]);

    await Decision.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      recordedById: outgoingA._id,
      title: 'Move Hackathon Budgets to Tier-2 Catering',
      summary: 'Switch hackathon catering to Tier-2 vendor saving $450/term.',
      rationale: 'Saves $450 per term with equal dietary options.',
      category: 'BUDGET',
      decisionDate: new Date(),
    });

    const sopA = await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      authorId: outgoingA._id,
      ownerPositionId: posLead._id,
      title: 'Summit Check-In Playbook',
      category: 'EVENT_PLAYBOOK',
      content: 'QR desk layout & mentor check-in.',
    });

    // Reject spoofed lastReviewedAt on PUT
    const spoofRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/knowledge/${sopA._id}`)
      .set('Cookie', outgoingCookie)
      .send({
        changeSummary: 'Try spoofing review date',
        lastReviewedAt: '2030-01-01T00:00:00.000Z',
        expectedVersion: sopA.version,
      });
    expect(spoofRes.status).toBe(400);

    // Server-stamped review endpoint works cleanly
    const reviewRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/knowledge/${sopA._id}/review`)
      .set('Cookie', outgoingCookie);
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.data.item.lastReviewedAt).toBeTruthy();

    const contactA = await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: outgoingA._id,
      contactType: 'SPONSOR',
      organizationName: 'Acme Compute Cloud',
      ownerUserId: outgoingA._id,
      backupUserId: incomingA._id,
      linkedPositionId: posLead._id,
    });
    const foreignContact = await Contact.create({
      campusId: campus._id,
      clubId: clubB._id,
      createdById: ownerB._id,
      contactType: 'VENDOR',
      organizationName: 'Club B Secret Printer',
    });

    // 1 available attachment + 1 pending attachment (pending must be excluded!)
    await Attachment.create([
      {
        clubId: clubA._id,
        campusId: campus._id,
        parentType: 'EVENT',
        parentId: eventA._id,
        uploadedById: outgoingA._id,
        bucket: 'clubrelay-test',
        objectKey: 'clubs/a/summit-floorplan.pdf',
        safeFileName: 'summit-floorplan.pdf',
        originalName: 'summit-floorplan.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        status: 'AVAILABLE',
      },
      {
        clubId: clubA._id,
        campusId: campus._id,
        parentType: 'EVENT',
        parentId: eventA._id,
        uploadedById: outgoingA._id,
        bucket: 'clubrelay-test',
        objectKey: 'clubs/a/pending.pdf',
        safeFileName: 'unconfirmed-pending.pdf',
        originalName: 'unconfirmed-pending.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: 'PENDING_UPLOAD',
      },
      {
        clubId: clubB._id,
        campusId: campus._id,
        parentType: 'EVENT',
        parentId: eventB._id,
        uploadedById: ownerB._id,
        bucket: 'clubrelay-test',
        objectKey: 'clubs/b/secret.pdf',
        safeFileName: 'club-b-secret.pdf',
        originalName: 'club-b-secret.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: 'AVAILABLE',
      },
    ]);

    // 1. Campus Admin cannot preview or generate club outgoing dossier
    const adminPreviewDenied = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/dossier/preview?outgoingUserId=${outgoingA._id}`)
      .set('Cookie', adminCookie);
    expect(adminPreviewDenied.status).toBe(403);

    // 2. Outgoing user can preview dossier — verify ZERO database writes happened
    const previewRes = await request(app)
      .get(
        `/api/v1/clubs/${clubA._id}/continuity/dossier/preview?academicTermId=${fallTerm._id}&positionId=${posLead._id}&incomingUserId=${incomingA._id}`
      )
      .set('Cookie', outgoingCookie);

    expect(previewRes.status).toBe(200);
    const dossier = previewRes.body.data.dossier;
    expect(dossier.summary.eventsCount).toBe(1);
    expect(dossier.summary.decisionsCount).toBe(1);
    expect(dossier.summary.tasksOpen).toBe(1); // REVIEW included, DONE excluded
    expect(dossier.summary.attachmentsCount).toBe(1); // Only AVAILABLE club A attachment
    expect(JSON.stringify(dossier)).not.toContain('Secret Poetry Gala Club B');
    expect(JSON.stringify(dossier)).not.toContain('unconfirmed-pending.pdf');
    expect(JSON.stringify(dossier)).not.toContain('club-b-secret.pdf');
    expect(dossier.suggestedSections.outstandingTasks.taskList[0].status).toBe('REVIEW');
    expect(await Handover.countDocuments({ clubId: clubA._id })).toBe(0);

    // 3. Reject cross-club contact reference during draft save
    const crossContactSave = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', ownerCookie)
      .send({
        outgoingUserId: String(outgoingA._id),
        incomingUserId: String(incomingA._id),
        academicTermId: String(fallTerm._id),
        toTermId: String(springTerm._id),
        positionId: String(posLead._id),
        sectionsOverrides: {
          contactsAndPartners: { contactIds: [String(foreignContact._id)] },
        },
      });
    expect(crossContactSave.status).toBe(400);

    // 4. Save valid draft & verify idempotency on second call
    const firstSave = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', outgoingCookie)
      .send({
        incomingUserId: String(incomingA._id),
        academicTermId: String(fallTerm._id),
        toTermId: String(springTerm._id),
        positionId: String(posLead._id),
        sectionsOverrides: {
          contactsAndPartners: { contactIds: [String(contactA._id)], content: 'Call Acme Rep before Nov 1.' },
          recommendationsAndAdvice: { content: 'Keep two weeks lead time for auditorium bookings.', completed: true },
        },
      });
    expect(firstSave.status).toBe(201);
    const createdId = firstSave.body.data.handover._id;

    const secondSave = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', outgoingCookie)
      .send({
        incomingUserId: String(incomingA._id),
        academicTermId: String(fallTerm._id),
        toTermId: String(springTerm._id),
        positionId: String(posLead._id),
        sectionsOverrides: {
          recommendationsAndAdvice: { content: 'Updated closing advice for next board.', completed: true },
        },
      });
    expect(secondSave.status).toBe(200);
    expect(secondSave.body.data.handover._id).toBe(createdId);
    expect(await Handover.countDocuments({ clubId: clubA._id })).toBe(1);
  });

  it('executes transactional task rollover on completeHandover, blocks unconfirmed ambiguous tasks atomically, preserves REVIEW status, and stays idempotent', async () => {
    const ownerCookie = await loginCookie('olivia@dru.edu');
    const incomingCookie = await loginCookie('iris@dru.edu');
    const otherClubCookie = await loginCookie('owen@dru.edu');

    const eventA = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: outgoingA._id,
      title: 'Winter Robotics Expo',
      description: 'Robot demos and judging.',
      eventType: 'COMPETITION',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
    });

    const autoTaskReview = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: eventA._id,
      assigneeId: outgoingA._id,
      positionId: posLead._id,
      title: 'Review Judge Scoring Sheet',
      status: 'REVIEW',
    });

    const doneTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: eventA._id,
      assigneeId: outgoingA._id,
      positionId: posLead._id,
      title: 'Completed Table Reservation',
      status: 'DONE',
    });

    // Task without positionId -> ambiguous, must require manual decision
    const ambiguousTask = await EventTask.create({
      campusId: campus._id,
      clubId: clubA._id,
      eventId: eventA._id,
      assigneeId: outgoingA._id,
      positionId: null,
      title: 'Personal Liaison Follow-up',
      status: 'IN_PROGRESS',
    });

    // Save & Acknowledge handover
    const draftRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', ownerCookie)
      .send({
        outgoingUserId: String(outgoingA._id),
        incomingUserId: String(incomingA._id),
        academicTermId: String(fallTerm._id),
        toTermId: String(springTerm._id),
        positionId: String(posLead._id),
      });
    expect(draftRes.status).toBe(201);
    const handoverId = draftRes.body.data.handover._id;

    // Cross-club cannot read rollover-plan
    const crossPlanRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/rollover-plan`)
      .set('Cookie', otherClubCookie);
    expect(crossPlanRes.status).toBe(403);

    // Rollover plan inspection
    const planRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/rollover-plan`)
      .set('Cookie', ownerCookie);
    expect(planRes.status).toBe(200);
    expect(planRes.body.data.plan.autoReassign.map((t) => String(t.taskId))).toEqual([String(autoTaskReview._id)]);
    expect(planRes.body.data.plan.manualRequired.map((t) => String(t.taskId))).toEqual([String(ambiguousTask._id)]);
    expect(planRes.body.data.plan.completedExcluded.map((t) => String(t.taskId))).toEqual([String(doneTask._id)]);

    // Mark all 8 handover sections completed & acknowledge
    const fullHandover = await Handover.findById(handoverId);
    for (const key of Object.keys(fullHandover.sections.toObject())) {
      fullHandover.sections[key].completed = true;
      if (!fullHandover.sections[key].content) {
        fullHandover.sections[key].content = 'Detailed handover record ready for review.';
      }
    }
    fullHandover.completionPercentage = 100;
    await fullHandover.save();

    const ackRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/acknowledge`)
      .set('Cookie', incomingCookie)
      .send({ reviewNotes: 'Reviewed and confirmed access.' });
    expect(ackRes.status).toBe(200);

    // 0. Blanket allowUnresolvedTasks bypass MUST be rejected strictly by schema validation
    const bypassAttempt = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({ allowUnresolvedTasks: true });
    expect(bypassAttempt.status).toBe(400);
    expect(bypassAttempt.body.error.code).toBe('VALIDATION_ERROR');
    expect((await Handover.findById(handoverId)).status).toBe('ACKNOWLEDGED');

    // 1. Completing WITHOUT decision for ambiguousTask -> 409 AND atomic rollback (autoTask & handover remain untouched!)
    const blockedComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({});
    expect(blockedComplete.status).toBe(409);
    expect(blockedComplete.body.error.code).toBe('UNRESOLVED_ROLLOVER_TASKS');

    const handoverAfterRollback = await Handover.findById(handoverId);
    expect(handoverAfterRollback.status).toBe('ACKNOWLEDGED');
    const autoTaskAfterRollback = await EventTask.findById(autoTaskReview._id);
    expect(String(autoTaskAfterRollback.assigneeId)).toBe(String(outgoingA._id));

    // 2. Completing with cross-club manual targetUserId -> 400 AND atomic rollback
    const crossTargetRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({
        rolloverDecisions: [
          {
            taskId: String(ambiguousTask._id),
            action: 'REASSIGN_MANUAL',
            targetUserId: String(ownerB._id),
          },
        ],
      });
    expect(crossTargetRes.status).toBe(400);
    expect(crossTargetRes.body.error.code).toBe('INVALID_ROLLOVER_TARGET');
    expect((await Handover.findById(handoverId)).status).toBe('ACKNOWLEDGED');

    // 3. Completing with valid explicit decision for ambiguousTask -> 200 atomic commit!
    const validComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({
        rolloverDecisions: [
          {
            taskId: String(ambiguousTask._id),
            action: 'REASSIGN_MANUAL',
            targetUserId: String(thirdMemberA._id),
          },
        ],
      });
    expect(validComplete.status).toBe(200);
    expect(validComplete.body.data.rolloverSummary.autoReassignedCount).toBe(1);
    expect(validComplete.body.data.rolloverSummary.manualDecisions).toHaveLength(1);

    // Verify DB task states after rollover
    const updatedAutoTask = await EventTask.findById(autoTaskReview._id);
    expect(String(updatedAutoTask.assigneeId)).toBe(String(incomingA._id));
    expect(updatedAutoTask.status).toBe('REVIEW'); // Status preserved!
    expect(String(updatedAutoTask.rolloverMetadata.lastRolloverHandoverId)).toBe(String(handoverId));
    expect(updatedAutoTask.assignmentHistory).toHaveLength(1);

    const updatedAmbiguous = await EventTask.findById(ambiguousTask._id);
    expect(String(updatedAmbiguous.assigneeId)).toBe(String(thirdMemberA._id));
    expect(updatedAmbiguous.status).toBe('IN_PROGRESS');

    const updatedDone = await EventTask.findById(doneTask._id);
    expect(String(updatedDone.assigneeId)).toBe(String(outgoingA._id)); // DONE excluded from transfer!

    // 4. Re-completing stays idempotent and does not duplicate assignmentHistory
    const dupComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', ownerCookie)
      .send({});
    expect(dupComplete.status).toBe(400);
    expect(dupComplete.body.error.code).toBe('HANDOVER_ALREADY_COMPLETED');
    expect((await EventTask.findById(autoTaskReview._id)).assignmentHistory).toHaveLength(1);
  });
});
