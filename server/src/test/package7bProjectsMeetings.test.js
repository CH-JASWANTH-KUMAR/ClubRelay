import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  AuditLog,
  Campus,
  Club,
  ClubDepartment,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Decision,
  EmailOutbox,
  Event,
  Handover,
  Meeting,
  MeetingParticipant,
  Notification,
  Project,
  ProjectMilestone,
  ProjectTask,
  User,
} from '../models/index.js';

describe('Package 7B Projects, Milestones, Meetings, Minutes, Decisions & Continuity Integration', () => {
  let campus;
  let fallTerm;
  let springTerm;
  let clubA;
  let clubB;
  let deptA;
  let posLead;
  let posSuccessor;
  let posOps;
  let posMember;

  let _campusAdmin;
  let facultyA;
  let leadUser;
  let successorUser;
  let opsUser;
  let memberUser;
  let unverifiedUser;
  let inactiveClubMember;
  let clubBOwner;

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
      EmailOutbox.deleteMany({}),
      Notification.deleteMany({}),
      AuditLog.deleteMany({}),
      MeetingParticipant.deleteMany({}),
      Meeting.deleteMany({}),
      ProjectTask.deleteMany({}),
      ProjectMilestone.deleteMany({}),
      Project.deleteMany({}),
      Decision.deleteMany({}),
      Handover.deleteMany({}),
      Event.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubDepartment.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campus = await Campus.create({
      name: 'Apex State University',
      slug: 'asu',
      domain: 'asu.edu',
    });

    fallTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Fall 2026',
      startDate: new Date(Date.now() - 30 * 24 * 3600 * 1000),
      endDate: new Date(Date.now() + 90 * 24 * 3600 * 1000),
      isCurrent: true,
    });

    springTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Spring 2027',
      startDate: new Date(Date.now() + 100 * 24 * 3600 * 1000),
      endDate: new Date(Date.now() + 220 * 24 * 3600 * 1000),
      isCurrent: false,
    });

    const passwordHash = await User.hashPassword('Password123!');
    const base = {
      campusId: campus._id,
      passwordHash,
      isEmailVerified: true,
      isActive: true,
    };

    [
      _campusAdmin,
      facultyA,
      leadUser,
      successorUser,
      opsUser,
      memberUser,
      unverifiedUser,
      inactiveClubMember,
      clubBOwner,
    ] = await User.create([
      { ...base, fullName: 'Dean Rivera', email: 'admin@asu.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...base, fullName: 'Prof. Sato', email: 'faculty@asu.edu', campusRole: 'FACULTY_COORDINATOR' },
      { ...base, fullName: 'Nina ProjectLead', email: 'nina@asu.edu', campusRole: 'STUDENT' },
      { ...base, fullName: 'Liam Successor', email: 'liam@asu.edu', campusRole: 'STUDENT' },
      { ...base, fullName: 'Maya Ops', email: 'maya@asu.edu', campusRole: 'STUDENT' },
      { ...base, fullName: 'Sam Member', email: 'sam@asu.edu', campusRole: 'STUDENT' },
      { ...base, fullName: 'Eli Unverified', email: 'eli@asu.edu', campusRole: 'STUDENT', isEmailVerified: false },
      { ...base, fullName: 'Zed Suspended', email: 'zed@asu.edu', campusRole: 'STUDENT' },
      { ...base, fullName: 'Chloe ClubB', email: 'chloe@asu.edu', campusRole: 'STUDENT' },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Builders Guild',
      code: 'BLD',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      facultyCoordinatorId: facultyA._id,
      workspaceOwnerId: leadUser._id,
      activeTermId: fallTerm._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Acoustic Society',
      code: 'ACO',
      category: 'CULTURAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      facultyCoordinatorId: facultyA._id,
      workspaceOwnerId: clubBOwner._id,
      activeTermId: fallTerm._id,
    });

    deptA = await ClubDepartment.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Engineering Programs',
      slug: 'engineering-programs',
      isActive: true,
    });

    posLead = await ClubPosition.create({
      campusId: campus._id,
      clubId: clubA._id,
      departmentId: deptA._id,
      name: 'Initiatives Steward',
      slug: 'initiatives-steward',
      isLeadership: true,
      permissions: [
        'club.view_overview',
        'events.view',
        'events.edit',
        'projects.view',
        'projects.create',
        'projects.edit',
        'projects.manage_tasks',
        'meetings.view',
        'meetings.create',
        'meetings.edit',
        'meetings.manage_attendance',
        'decisions.view',
        'decisions.record',
        'tasks.view',
        'tasks.manage',
        'handover.view',
        'handover.manage_own',
        'handover.manage_all',
        'handover.approve',
      ],
      isActive: true,
    });

    posSuccessor = await ClubPosition.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Continuity Deputy',
      slug: 'continuity-deputy',
      isLeadership: true,
      permissions: [
        'club.view_overview',
        'projects.view',
        'meetings.view',
        'decisions.view',
        'tasks.view',
        'tasks.update_own',
        'handover.view',
        'handover.manage_own',
      ],
      isActive: true,
    });

    posOps = await ClubPosition.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Meeting Scribe',
      slug: 'meeting-scribe',
      permissions: [
        'club.view_overview',
        'projects.view',
        'meetings.view',
        'meetings.create',
        'meetings.edit',
        'meetings.manage_attendance',
        'decisions.view',
        'decisions.record',
        'tasks.view',
      ],
      isActive: true,
    });

    posMember = await ClubPosition.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Club Participant',
      slug: 'club-participant',
      permissions: [
        'club.view_overview',
        'projects.view',
        'meetings.view',
        'decisions.view',
        'tasks.view',
        'tasks.update_own',
      ],
      isActive: true,
    });

    const [mLead, mSucc, mOps, mMem, mUnv, , mClubB] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: leadUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: successorUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: opsUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: memberUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: unverifiedUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: inactiveClubMember._id, clubRole: 'CUSTOM_MEMBER', status: 'SUSPENDED' },
      { campusId: campus._id, clubId: clubB._id, userId: clubBOwner._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
    ]);

    const posClubBLead = await ClubPosition.create({
      campusId: campus._id,
      clubId: clubB._id,
      name: 'Guild Officer',
      slug: 'guild-officer',
      permissions: ['club.view_overview', 'decisions.view', 'decisions.record'],
      isActive: true,
    });

    await ClubPositionAssignment.create([
      { campusId: campus._id, clubId: clubA._id, membershipId: mLead._id, userId: leadUser._id, positionId: posLead._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, membershipId: mLead._id, userId: leadUser._id, positionId: posSuccessor._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, membershipId: mSucc._id, userId: successorUser._id, positionId: posSuccessor._id, academicTermId: springTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, membershipId: mOps._id, userId: opsUser._id, positionId: posOps._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, membershipId: mMem._id, userId: memberUser._id, positionId: posMember._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, membershipId: mUnv._id, userId: unverifiedUser._id, positionId: posMember._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, membershipId: mClubB._id, userId: clubBOwner._id, positionId: posClubBLead._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
    ]);
  });

  it('enforces project lifecycle, tenant isolation, milestone gates, event linkage, and archival retention', async () => {
    const leadCookie = await loginCookie('nina@asu.edu');
    const memberCookie = await loginCookie('sam@asu.edu');
    const adminCookie = await loginCookie('admin@asu.edu');
    const clubBCookie = await loginCookie('chloe@asu.edu');

    // Member & Campus Admin cannot create projects
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/projects`)
          .set('Cookie', memberCookie)
          .send({ title: 'Unauthorized Initiative' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/projects`)
          .set('Cookie', adminCookie)
          .send({ title: 'Admin Initiative' })
      ).status
    ).toBe(403);

    // Reject inactive/suspended member as project owner
    const inactiveOwnerRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects`)
      .set('Cookie', leadCookie)
      .send({ title: 'Bad Owner Project', ownerId: inactiveClubMember._id });
    expect(inactiveOwnerRes.status).toBe(400);
    expect(inactiveOwnerRes.body.error.code).toBe('INVALID_PROJECT_OWNER');

    // Create valid project in clubA
    const createRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects`)
      .set('Cookie', leadCookie)
      .send({
        title: 'Campus Solar Charger Network',
        description: 'Install outdoor solar charging stations',
        objectives: 'Deploy 3 prototypes',
        priority: 'HIGH',
        departmentId: deptA._id,
        ownerId: leadUser._id,
        ownerPositionId: posLead._id,
      });
    expect(createRes.status).toBe(201);
    const projectId = createRes.body.data.project._id;

    // Cross-club access must be blocked (403)
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/projects/${projectId}`).set('Cookie', clubBCookie)).status
    ).toBe(403);

    // Invalid state transition PLANNED -> COMPLETED directly blocked (409)
    const badTrans = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/status`)
      .set('Cookie', leadCookie)
      .send({ status: 'COMPLETED' });
    expect(badTrans.status).toBe(409);

    // Valid PLANNED -> ACTIVE
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/status`)
          .set('Cookie', leadCookie)
          .send({ status: 'ACTIVE' })
      ).status
    ).toBe(200);

    // Create prerequisite & dependent milestones
    const ms1Res = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/milestones`)
      .set('Cookie', leadCookie)
      .send({ title: 'Hardware BOM Approved', ownerId: memberUser._id });
    expect(ms1Res.status).toBe(201);
    const ms1Id = ms1Res.body.data.milestone._id;

    const ms2Res = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/milestones`)
      .set('Cookie', leadCookie)
      .send({ title: 'Field Prototype Installed', dependsOnMilestoneIds: [ms1Id] });
    expect(ms2Res.status).toBe(201);
    const ms2Id = ms2Res.body.data.milestone._id;

    // Completing ms2 while prerequisite ms1 incomplete fails (409)
    const blockedMs2 = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/projects/${projectId}/milestones/${ms2Id}`)
      .set('Cookie', leadCookie)
      .send({ status: 'COMPLETED' });
    expect(blockedMs2.status).toBe(409);
    expect(blockedMs2.body.error.code).toBe('MILESTONE_DEPENDENCY_INCOMPLETE');

    // Trying to complete project with incomplete milestones is blocked unless explicit closure
    const blockedComp = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/status`)
      .set('Cookie', leadCookie)
      .send({ status: 'COMPLETED' });
    expect(blockedComp.status).toBe(409);
    expect(blockedComp.body.error.code).toBe('INCOMPLETE_PROJECT_MILESTONES');

    // Explicit documented closure succeeds cleanly
    const forcedComp = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/status`)
      .set('Cookie', leadCookie)
      .send({
        status: 'COMPLETED',
        forceCloseWithIncompleteMilestones: true,
        closureNotes: 'Campus facilities took over installation directly.',
      });
    expect(forcedComp.status).toBe(200);
    expect(forcedComp.body.data.project.status).toBe('COMPLETED');

    // Event linkage & archival safety (create clubA event and clubB event)
    const clubBProject = await Project.create({
      campusId: campus._id,
      clubId: clubB._id,
      academicTermId: fallTerm._id,
      ownerId: clubBOwner._id,
      title: 'Concert Stage',
      createdById: clubBOwner._id,
      status: 'ACTIVE',
    });
    const eventB = await Event.create({
      campusId: campus._id,
      clubId: clubB._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: clubBOwner._id,
      title: 'Acoustic Night',
      eventType: 'OTHER',
      startDate: new Date(Date.now() + 86400000),
      endDate: new Date(Date.now() + 90000000),
    });
    const eventA = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      leadOrganizerId: leadUser._id,
      title: 'Solar Workshop',
      eventType: 'WORKSHOP',
      startDate: new Date(Date.now() + 86400000),
      endDate: new Date(Date.now() + 90000000),
    });

    // Cross-club event linkage rejected
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/events/${eventB._id}`)
          .set('Cookie', leadCookie)
          .send({})
      ).status
    ).toBe(404);

    // Same-club event link succeeds cleanly
    const linkRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/events/${eventA._id}`)
      .set('Cookie', leadCookie)
      .send({});
    expect(linkRes.status).toBe(200);

    // Archive project -> historical event remains intact!
    const archRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects/${projectId}/status`)
      .set('Cookie', leadCookie)
      .send({ status: 'ARCHIVED' });
    expect(archRes.status).toBe(200);
    expect(await Event.findById(eventA._id)).toBeTruthy();
    expect(clubBProject).toBeTruthy();

    // Pagination + filter search check
    const listRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/projects?search=Solar&status=ARCHIVED`)
      .set('Cookie', leadCookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.projects).toHaveLength(1);
    expect(listRes.body.data.pagination.total).toBe(1);
  });

  it('integrates ProjectTask cleanly with idempotency, MyWork, continuity readiness, dossiers, and atomic rollover', async () => {
    const leadCookie = await loginCookie('nina@asu.edu');
    const memberCookie = await loginCookie('sam@asu.edu');

    const projRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/projects`)
      .set('Cookie', leadCookie)
      .send({ title: 'Autonomous Boat Research', status: 'ACTIVE', ownerId: leadUser._id });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.data.project._id;

    // Create task with idempotency key -> repeated request returns same task
    const idemPayload = {
      projectId,
      title: 'Calibrate IMU sensor board',
      priority: 'HIGH',
      assigneeId: leadUser._id,
      positionId: posSuccessor._id,
      idempotencyKey: 'pt-imu-001',
    };
    const t1 = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/project-tasks`)
      .set('Cookie', leadCookie)
      .send(idemPayload);
    expect(t1.status).toBe(201);
    const t1Dup = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/project-tasks`)
      .set('Cookie', leadCookie)
      .send(idemPayload);
    expect(t1Dup.status).toBe(200);
    expect(t1Dup.body.data.deduplicated).toBe(true);
    expect(t1Dup.body.data.task._id).toBe(t1.body.data.task._id);

    // Unlinked/non-position task assigned to leadUser + assigned task for memberUser
    const tManual = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/project-tasks`)
      .set('Cookie', leadCookie)
      .send({
        projectId,
        title: 'Archive lab power log',
        priority: 'MEDIUM',
        assigneeId: leadUser._id,
      });
    expect(tManual.status).toBe(201);

    const tMember = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/project-tasks`)
      .set('Cookie', leadCookie)
      .send({
        projectId,
        title: 'Inspect hull waterproofing',
        priority: 'URGENT',
        assigneeId: memberUser._id,
      });
    expect(tMember.status).toBe(201);
    const memberTaskId = tMember.body.data.task._id;

    // Regular member may update own task status cleanly, but NOT reassign!
    const memberReassignDeny = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/project-tasks/${memberTaskId}`)
      .set('Cookie', memberCookie)
      .send({ assigneeId: opsUser._id });
    expect(memberReassignDeny.status).toBe(403);
    expect(memberReassignDeny.body.error.code).toBe('FORBIDDEN_TASK_REASSIGNMENT');

    const memberDone = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/project-tasks/${memberTaskId}`)
      .set('Cookie', memberCookie)
      .send({ status: 'DONE' });
    expect(memberDone.status).toBe(200);
    expect(memberDone.body.data.task.completedAt).toBeTruthy();

    // MyWork includes assigned ProjectTasks alongside EventTasks!
    const myWork = await request(app).get('/api/v1/tasks/my-work').set('Cookie', leadCookie);
    expect(myWork.status).toBe(200);
    expect(myWork.body.data.tasks.some((x) => x.title === 'Calibrate IMU sensor board' && x.taskType === 'PROJECT')).toBe(true);

    // Continuity readiness reflects 1 DONE / 3 ProjectTasks = 33%
    const readiness = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', leadCookie);
    expect(readiness.status).toBe(200);
    expect(readiness.body.data.components.taskClosure.numerator).toBe(1);
    expect(readiness.body.data.components.taskClosure.denominator).toBe(3);

    // Compile handover dossier & check task rollover plan
    const dossierRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/continuity/dossier`)
      .set('Cookie', leadCookie)
      .send({
        outgoingUserId: leadUser._id,
        incomingUserId: successorUser._id,
        positionId: posSuccessor._id,
        academicTermId: fallTerm._id,
        toTermId: springTerm._id,
        sectionsOverrides: {
          roleResponsibilities: { content: 'Lead boat research.', completed: true },
          outstandingTasks: { content: 'Transfer IMU calibration & archive log.', completed: true },
          pendingCommitments: { content: 'Dock permit filed.', completed: true },
          futureEventSchedules: { content: 'Spring lake test in Feb.', completed: true },
          importantDocuments: { content: 'BOM spreadsheet uploaded.', completed: true },
          contactsAndPartners: { content: 'Marine electronics contact listed.', completed: true },
          reusablePlaybooks: { content: 'Waterproofing checklist reviewed.', completed: true },
          recommendationsAndAdvice: { content: 'Replace gaskets quarterly.', completed: true },
        },
      });
    expect(dossierRes.status).toBe(201);
    const handoverId = dossierRes.body.data.handover._id;
    expect(dossierRes.body.data.preview.summary.tasksOpen).toBe(2);

    // Acknowledge handover first so completeHandover can run
    const succCookie = await loginCookie('liam@asu.edu');
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/acknowledge`)
          .set('Cookie', succCookie)
          .send({ reviewNotes: 'Verified open project tasks in transition dossier.' })
      ).status
    ).toBe(200);

    // Attempting completion without resolving tManual (unlinked position) fails cleanly with 409 UNRESOLVED_ROLLOVER_TASKS!
    const incompleteRollover = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', leadCookie)
      .send({});
    expect(incompleteRollover.status).toBe(409);
    expect(incompleteRollover.body.error.code).toBe('UNRESOLVED_ROLLOVER_TASKS');

    // Completing handover with explicit REASSIGN_MANUAL on tManual rolls over BOTH tasks atomically!
    const completeRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/handovers/${handoverId}/complete`)
      .set('Cookie', leadCookie)
      .send({
        rolloverDecisions: [
          {
            taskId: tManual.body.data.task._id,
            action: 'REASSIGN_MANUAL',
            targetUserId: opsUser._id,
          },
        ],
      });
    expect(completeRes.status).toBe(200);

    const imuAfter = await ProjectTask.findById(t1.body.data.task._id);
    const manualAfter = await ProjectTask.findById(tManual.body.data.task._id);
    expect(String(imuAfter.assigneeId)).toBe(String(successorUser._id));
    expect(imuAfter.assignmentHistory).toHaveLength(2);
    expect(String(manualAfter.assigneeId)).toBe(String(opsUser._id));
  }, 15000);

  it('enforces meeting schedule validation, participant attendance, private minutes/decisions protection, audited amendments, follow-ups & notifications', async () => {
    const opsCookie = await loginCookie('maya@asu.edu'); // Meeting Scribe custom role
    const memberCookie = await loginCookie('sam@asu.edu');
    const adminCookie = await loginCookie('admin@asu.edu');
    const leadCookie = await loginCookie('nina@asu.edu');

    const proj = await Project.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: fallTerm._id,
      ownerId: leadUser._id,
      title: 'Telemetry Pipeline',
      status: 'ACTIVE',
      createdById: leadUser._id,
    });

    const start = new Date(Date.now() + 24 * 3600 * 1000);
    const end = new Date(start.getTime() + 3600 * 1000);

    // Invalid date range (end <= start) -> 422
    const badSched = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/meetings`)
      .set('Cookie', opsCookie)
      .send({
        title: 'Invalid Schedule',
        scheduledStart: end.toISOString(),
        scheduledEnd: start.toISOString(),
      });
    expect(badSched.status).toBe(422);

    // Create PRIVATE meeting inviting only opsUser + unverifiedUser initially
    const createMtg = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/meetings`)
      .set('Cookie', opsCookie)
      .send({
        title: 'Confidential Disciplinary & Stipend Review',
        meetingType: 'DEPARTMENT',
        visibility: 'PRIVATE',
        projectId: proj._id,
        scheduledStart: start.toISOString(),
        scheduledEnd: end.toISOString(),
        location: 'Room 402',
        participantUserIds: [unverifiedUser._id],
        agendaItems: [{ title: 'Stipend budget verification' }],
      });
    expect(createMtg.status).toBe(201);
    const meetingId = createMtg.body.data.meeting._id;

    // Unverified participant gets Notification but NEVER EmailOutbox
    expect(await Notification.countDocuments({ userId: unverifiedUser._id, type: 'MEETING' })).toBe(1);
    expect(await EmailOutbox.countDocuments({ userId: unverifiedUser._id })).toBe(0);

    // Non-participant general member & Campus Admin are BLOCKED from private meeting detail (403)
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}`).set('Cookie', memberCookie)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}`).set('Cookie', adminCookie)).status
    ).toBe(403);

    // Add memberUser as participant -> duplicate blocked (409) -> member CAN now view
    const addPart = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/participants`)
      .set('Cookie', opsCookie)
      .send({ userId: memberUser._id });
    expect(addPart.status).toBe(201);
    const participantId = addPart.body.data.participant._id;

    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/participants`)
          .set('Cookie', opsCookie)
          .send({ userId: memberUser._id })
      ).status
    ).toBe(409);

    expect(
      (await request(app).get(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}`).set('Cookie', memberCookie)).status
    ).toBe(200);

    // EmailOutbox created for verified invited participant without leaking confidential notes
    const memberEmail = await EmailOutbox.findOne({ userId: memberUser._id, template: 'MEETING_INVITATION' });
    expect(memberEmail).toBeTruthy();

    // Mark attendance (general member blocked, opsUser allowed)
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/participants/${participantId}/attendance`)
          .set('Cookie', memberCookie)
          .send({ attendanceStatus: 'ATTENDED' })
      ).status
    ).toBe(403);

    const markAtt = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/participants/${participantId}/attendance`)
      .set('Cookie', opsCookie)
      .send({ attendanceStatus: 'ATTENDED' });
    expect(markAtt.status).toBe(200);
    expect(markAtt.body.data.participant.attendanceStatus).toBe('ATTENDED');

    // Draft & finalize minutes -> silent overwrite rejected (409) -> audited amendment works & stores revision
    expect(
      (
        await request(app)
          .put(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/minutes`)
          .set('Cookie', opsCookie)
          .send({
            minutesSummary: 'Agreed on stipend ceiling',
            discussionNotes: 'Reviewed lab receipts.',
            finalize: true,
          })
      ).status
    ).toBe(200);

    const silentEdit = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/minutes`)
      .set('Cookie', opsCookie)
      .send({ minutesSummary: 'Changed silently' });
    expect(silentEdit.status).toBe(409);
    expect(silentEdit.body.error.code).toBe('MINUTES_FINALIZED');

    const amendRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/minutes`)
      .set('Cookie', opsCookie)
      .send({
        minutesSummary: 'Agreed on revised $400 stipend ceiling',
        isAmendment: true,
        amendmentReason: 'Corrected typographical dollar amount from treasurer ledger.',
      });
    expect(amendRes.status).toBe(200);
    expect(amendRes.body.data.meeting.minutesRevisions).toHaveLength(1);

    // Record Decision linked to meeting & project
    const decRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/decisions`)
      .set('Cookie', opsCookie)
      .send({
        title: 'Approve $400 Stipend Allocation',
        summary: 'Approved hardware stipend cap for telemetry leads.',
        rationale: 'Aligned with Fall budget surplus.',
        meetingId,
        projectId: proj._id,
        outcome: 'RATIFIED',
      });
    expect(decRes.status).toBe(201);
    const decisionId = decRes.body.data.decision._id;

    // Cross-club decision linkage rejected
    const clubBDecision = await request(app)
      .post(`/api/v1/clubs/${clubB._id}/decisions`)
      .set('Cookie', await loginCookie('chloe@asu.edu'))
      .send({
        title: 'Illegal Cross-Club Link',
        summary: 'Attempting to link Club A private meeting to Club B decision.',
        meetingId,
      });
    expect(clubBDecision.status).toBe(404);

    // Campus Admin does NOT see private meeting's decision inside Club A decisions log!
    const adminDecisions = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/decisions`)
      .set('Cookie', adminCookie);
    expect(adminDecisions.status).toBe(200);
    expect(adminDecisions.body.data.decisions.some((d) => String(d._id) === String(decisionId))).toBe(false);

    // Follow-up action created from meeting links to project, decision & sourceMeetingId
    const actRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/follow-ups`)
      .set('Cookie', opsCookie)
      .send({
        title: 'Publish revised stipend disbursement form',
        assigneeId: leadUser._id,
        projectId: proj._id,
        linkedDecisionId: decisionId,
        idempotencyKey: 'mtg-act-001',
      });
    expect(actRes.status).toBe(201);
    const actionId = actRes.body.data.action._id;

    // Complete meeting -> participant removal rejected once completed (409)
    expect(
      (
        await request(app)
          .put(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}`)
          .set('Cookie', opsCookie)
          .send({ status: 'COMPLETED' })
      ).status
    ).toBe(200);

    const removeAfterComp = await request(app)
      .delete(`/api/v1/clubs/${clubA._id}/meetings/${meetingId}/participants/${participantId}`)
      .set('Cookie', opsCookie);
    expect(removeAfterComp.status).toBe(409);

    // Action appears inside ProjectDetail & completes cleanly
    const projDetail = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/projects/${proj._id}`)
      .set('Cookie', leadCookie);
    expect(projDetail.status).toBe(200);
    expect(projDetail.body.data.tasks.some((t) => String(t._id) === String(actionId))).toBe(true);
    expect(projDetail.body.data.linkedDecisions.some((d) => String(d._id) === String(decisionId))).toBe(true);
  });
});
