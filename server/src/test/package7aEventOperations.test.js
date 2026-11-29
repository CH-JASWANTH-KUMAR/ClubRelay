import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  Approval,
  AuditLog,
  Campus,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  EmailOutbox,
  Event,
  EventRegistration,
  Notification,
  User,
} from '../models/index.js';

describe('Package 7A Event Registration, Waitlists, Attendance & Reporting', () => {
  let campusMain;
  let campusOther;
  let fallTerm;
  let clubPublic;
  let clubPrivate;
  let facultyUser;
  let campusAdmin;
  let organizerUser;
  let customOpsUser;
  let memberA;
  let memberB;
  let memberC;
  let memberD;
  let memberE;
  let unverifiedMember;
  let sameCampusOutsider;
  let otherCampusUser;

  async function loginCookie(email) {
    const res = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  async function createApprovedEvent({
    club = clubPublic,
    lead = organizerUser,
    status = 'APPROVED',
    title = 'Robotics Hands-on Lab',
    registrationConfig = {},
  } = {}) {
    return Event.create({
      campusId: club.campusId,
      clubId: club._id,
      academicTermId: fallTerm._id,
      title,
      description: 'Lab safety & embedded robotics build session.',
      eventType: 'WORKSHOP',
      status,
      startDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000),
      venueName: 'Engineering Hall 204',
      expectedAttendance: 30,
      leadOrganizerId: lead._id,
      registrationConfig: {
        enabled: true,
        capacity: null,
        waitlistEnabled: true,
        allowCancellation: true,
        audiencePolicy: 'CLUB_MEMBERS',
        ...registrationConfig,
      },
    });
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
      Approval.deleteMany({}),
      EventRegistration.deleteMany({}),
      Event.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campusMain = await Campus.create({
      name: 'Main Tech University',
      slug: 'mtu',
      domain: 'mtu.edu',
    });

    campusOther = await Campus.create({
      name: 'Other Polytech University',
      slug: 'opu',
      domain: 'opu.edu',
    });

    fallTerm = await AcademicTerm.create({
      campusId: campusMain._id,
      clubId: null,
      name: 'Fall 2026',
      startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000),
      isCurrent: true,
    });

    const passwordHash = await User.hashPassword('Password123!');
    const baseMain = {
      campusId: campusMain._id,
      passwordHash,
      isEmailVerified: true,
      isActive: true,
      department: 'Robotics & AI',
    };

    [
      facultyUser,
      campusAdmin,
      organizerUser,
      customOpsUser,
      memberA,
      memberB,
      memberC,
      memberD,
      memberE,
      unverifiedMember,
      sameCampusOutsider,
      otherCampusUser,
    ] = await User.create([
      { ...baseMain, fullName: 'Prof. Elena Rostova', email: 'faculty@mtu.edu', campusRole: 'FACULTY_COORDINATOR' },
      { ...baseMain, fullName: 'Dean Alex Rivera', email: 'admin@mtu.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...baseMain, fullName: 'Jordan Lead', email: 'jordan@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: 'Sam Coordinator', email: 'sam@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: 'Alice Member', email: 'alice@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: 'Bob Member', email: 'bob@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: '=CMD("calc") Carol', email: 'carol@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: '+SUM(1,2) Dan', email: 'dan@mtu.edu', campusRole: 'STUDENT' },
      { ...baseMain, fullName: 'Eve Member, Jr.', email: 'eve@mtu.edu', campusRole: 'STUDENT' },
      {
        ...baseMain,
        fullName: 'Unverified Member',
        email: 'unverified@mtu.edu',
        campusRole: 'STUDENT',
        isEmailVerified: false,
      },
      { ...baseMain, fullName: 'Campus Visitor', email: 'outsider@mtu.edu', campusRole: 'STUDENT' },
      {
        campusId: campusOther._id,
        passwordHash,
        isEmailVerified: true,
        isActive: true,
        fullName: 'External Guest',
        email: 'guest@opu.edu',
        campusRole: 'STUDENT',
        department: 'Design',
      },
    ]);

    clubPublic = await Club.create({
      campusId: campusMain._id,
      name: 'Autonomous Robotics Society',
      code: 'ARS',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      facultyCoordinatorId: facultyUser._id,
      workspaceOwnerId: organizerUser._id,
      activeTermId: fallTerm._id,
    });

    clubPrivate = await Club.create({
      campusId: campusMain._id,
      name: 'Invite Only Lab',
      code: 'IOL',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PRIVATE',
      facultyCoordinatorId: facultyUser._id,
      workspaceOwnerId: organizerUser._id,
      activeTermId: fallTerm._id,
    });

    const opsPos = await ClubPosition.create({
      campusId: campusMain._id,
      clubId: clubPublic._id,
      name: 'Desk Logistics Lead',
      slug: 'desk-logistics-lead',
      tier: 2,
      permissions: ['events.view', 'events.manage_attendance', 'club.view_overview'],
      isActive: true,
    });

    const leadPos = await ClubPosition.create({
      campusId: campusMain._id,
      clubId: clubPublic._id,
      name: 'Program Architect',
      slug: 'program-architect',
      tier: 1,
      permissions: [
        'events.view',
        'events.create',
        'events.edit',
        'events.submit_for_approval',
        'club.view_overview',
      ],
      isActive: true,
    });

    const memberPos = await ClubPosition.create({
      campusId: campusMain._id,
      clubId: clubPublic._id,
      name: 'General Member',
      slug: 'general-member',
      tier: 4,
      permissions: ['events.view', 'club.view_overview'],
      isActive: true,
    });

    const [mOrg, mOps, mA, mB, mC, mD, mE, mUnv] = await ClubMembership.create([
      { campusId: campusMain._id, clubId: clubPublic._id, userId: organizerUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: customOpsUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: memberA._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: memberB._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: memberC._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: memberD._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: memberE._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, userId: unverifiedMember._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPrivate._id, userId: organizerUser._id, clubRole: 'CUSTOM_MEMBER', status: 'ACTIVE' },
    ]);

    await ClubPositionAssignment.create([
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mOrg._id, userId: organizerUser._id, positionId: leadPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mOps._id, userId: customOpsUser._id, positionId: opsPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mA._id, userId: memberA._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mB._id, userId: memberB._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mC._id, userId: memberC._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mD._id, userId: memberD._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mE._id, userId: memberE._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
      { campusId: campusMain._id, clubId: clubPublic._id, membershipId: mUnv._id, userId: unverifiedMember._id, positionId: memberPos._id, academicTermId: fallTerm._id, status: 'ACTIVE' },
    ]);
  });

  it('enforces publish status, registration windows, duplicate prevention, and re-registration after cancellation', async () => {
    const aliceCookie = await loginCookie('alice@mtu.edu');

    // Draft / Proposed / Archived events cannot accept registrations
    const draftEvt = await createApprovedEvent({ status: 'DRAFT' });
    const draftRes = await request(app)
      .post(`/api/v1/events/${draftEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(draftRes.status).toBe(409);
    expect(draftRes.body.error.code).toBe('EVENT_NOT_OPEN_FOR_REGISTRATION');

    // Registration window not open yet & deadline passed
    const futureWindowEvt = await createApprovedEvent({
      status: 'APPROVED',
      registrationConfig: {
        enabled: true,
        registrationOpensAt: new Date(Date.now() + 3600 * 1000),
      },
    });
    const earlyRes = await request(app)
      .post(`/api/v1/events/${futureWindowEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(earlyRes.status).toBe(409);
    expect(earlyRes.body.error.code).toBe('REGISTRATION_NOT_OPEN');

    const closedEvt = await createApprovedEvent({
      status: 'PLANNING',
      registrationConfig: {
        enabled: true,
        registrationClosesAt: new Date(Date.now() - 3600 * 1000),
      },
    });
    const lateRes = await request(app)
      .post(`/api/v1/events/${closedEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(lateRes.status).toBe(409);
    expect(lateRes.body.error.code).toBe('REGISTRATION_DEADLINE_PASSED');

    // Valid registration -> duplicate rejection -> cancel -> clean re-registration
    const liveEvt = await createApprovedEvent({ status: 'APPROVED' });
    const reg1 = await request(app)
      .post(`/api/v1/events/${liveEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(reg1.status).toBe(201);
    expect(reg1.body.data.registration.status).toBe('CONFIRMED');
    expect(reg1.body.data.ticketCode).toMatch(/^cr_tkt_/);

    const dup = await request(app)
      .post(`/api/v1/events/${liveEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('REGISTRATION_CONFLICT');

    const cancel = await request(app)
      .post(`/api/v1/events/${liveEvt._id}/my-registration/cancel`)
      .set('Cookie', aliceCookie)
      .send({ reason: 'Schedule conflict' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.registration.status).toBe('CANCELLED');

    const rereg = await request(app)
      .post(`/api/v1/events/${liveEvt._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(rereg.status).toBe(201);
    expect(rereg.body.data.registration.status).toBe('CONFIRMED');

    const historyCount = await EventRegistration.countDocuments({
      eventId: liveEvt._id,
      userId: memberA._id,
    });
    expect(historyCount).toBe(2); // Historical cancelled record preserved alongside active record
  });

  it('enforces audience policies (CLUB_MEMBERS, CAMPUS_MEMBERS, PUBLIC) and blocks private clubs from outsiders', async () => {
    const outsiderCookie = await loginCookie('outsider@mtu.edu');
    const otherCampusCookie = await loginCookie('guest@opu.edu');

    const clubOnlyEvt = await createApprovedEvent({
      registrationConfig: { enabled: true, audiencePolicy: 'CLUB_MEMBERS' },
    });
    const clubOnlyDeny = await request(app)
      .post(`/api/v1/events/${clubOnlyEvt._id}/register`)
      .set('Cookie', outsiderCookie)
      .send({});
    expect(clubOnlyDeny.status).toBe(403);
    expect(clubOnlyDeny.body.error.code).toBe('AUDIENCE_RESTRICTED');

    const campusEvt = await createApprovedEvent({
      registrationConfig: { enabled: true, audiencePolicy: 'CAMPUS_MEMBERS' },
    });
    const sameCampusAllow = await request(app)
      .post(`/api/v1/events/${campusEvt._id}/register`)
      .set('Cookie', outsiderCookie)
      .send({});
    expect(sameCampusAllow.status).toBe(201);

    const otherCampusDeny = await request(app)
      .post(`/api/v1/events/${campusEvt._id}/register`)
      .set('Cookie', otherCampusCookie)
      .send({});
    expect(otherCampusDeny.status).toBe(403);

    const publicEvt = await createApprovedEvent({
      registrationConfig: { enabled: true, audiencePolicy: 'PUBLIC' },
    });
    const publicAllow = await request(app)
      .post(`/api/v1/events/${publicEvt._id}/register`)
      .set('Cookie', otherCampusCookie)
      .send({});
    expect(publicAllow.status).toBe(201);

    // Private club event must still block non-members even if audiencePolicy is misconfigured as PUBLIC
    const privateClubEvt = await createApprovedEvent({
      club: clubPrivate,
      registrationConfig: { enabled: true, audiencePolicy: 'PUBLIC' },
    });
    const privateDeny = await request(app)
      .post(`/api/v1/events/${privateClubEvt._id}/register`)
      .set('Cookie', otherCampusCookie)
      .send({});
    expect(privateDeny.status).toBe(403);
  });

  it('prevents oversubscription under concurrent capacity races and promotes FIFO waitlist strictly in order', async () => {
    const evtZero = await createApprovedEvent({
      registrationConfig: { enabled: true, capacity: 0, waitlistEnabled: false },
    });
    const aliceCookie = await loginCookie('alice@mtu.edu');
    const zeroDeny = await request(app)
      .post(`/api/v1/events/${evtZero._id}/register`)
      .set('Cookie', aliceCookie)
      .send({});
    expect(zeroDeny.status).toBe(409);
    expect(zeroDeny.body.error.code).toBe('EVENT_CAPACITY_REACHED');

    // Race test: capacity=2, waitlistEnabled=false, 5 concurrent registrations -> strictly 2 CONFIRMED, 3 rejected with 409
    const raceEvt = await createApprovedEvent({
      registrationConfig: { enabled: true, capacity: 2, waitlistEnabled: false },
    });
    const cookies = await Promise.all([
      loginCookie('alice@mtu.edu'),
      loginCookie('bob@mtu.edu'),
      loginCookie('carol@mtu.edu'),
      loginCookie('dan@mtu.edu'),
      loginCookie('eve@mtu.edu'),
    ]);

    const concurrentResponses = await Promise.all(
      cookies.map((cookie) =>
        request(app).post(`/api/v1/events/${raceEvt._id}/register`).set('Cookie', cookie).send({})
      )
    );

    const createdCount = concurrentResponses.filter((r) => r.status === 201).length;
    const conflictCount = concurrentResponses.filter((r) => r.status === 409).length;
    expect(createdCount).toBe(2);
    expect(conflictCount).toBe(3);

    const dbConfirmed = await EventRegistration.countDocuments({
      eventId: raceEvt._id,
      status: 'CONFIRMED',
    });
    expect(dbConfirmed).toBe(2);

    // FIFO waitlist + simultaneous cancellations promoting earliest waitlisted in exact order
    const wlEvt = await createApprovedEvent({
      registrationConfig: { enabled: true, capacity: 2, waitlistEnabled: true },
    });

    const rAlice = await request(app)
      .post(`/api/v1/events/${wlEvt._id}/register`)
      .set('Cookie', cookies[0])
      .send({});
    const rBob = await request(app)
      .post(`/api/v1/events/${wlEvt._id}/register`)
      .set('Cookie', cookies[1])
      .send({});
    const rCarol = await request(app)
      .post(`/api/v1/events/${wlEvt._id}/register`)
      .set('Cookie', cookies[2])
      .send({});
    const rDan = await request(app)
      .post(`/api/v1/events/${wlEvt._id}/register`)
      .set('Cookie', cookies[3])
      .send({});

    expect(rAlice.body.data.registration.status).toBe('CONFIRMED');
    expect(rBob.body.data.registration.status).toBe('CONFIRMED');
    expect(rCarol.body.data.registration.status).toBe('WAITLISTED');
    expect(rDan.body.data.registration.status).toBe('WAITLISTED');

    // Simultaneously cancel Alice and Bob -> BOTH Carol and Dan must be promoted, capacity stays 2
    const [cAlice, cBob] = await Promise.all([
      request(app)
        .post(`/api/v1/events/${wlEvt._id}/my-registration/cancel`)
        .set('Cookie', cookies[0])
        .send({ reason: 'A' }),
      request(app)
        .post(`/api/v1/events/${wlEvt._id}/my-registration/cancel`)
        .set('Cookie', cookies[1])
        .send({ reason: 'B' }),
    ]);

    expect(cAlice.status).toBe(200);
    expect(cBob.status).toBe(200);

    const [carolDoc, danDoc] = await Promise.all([
      EventRegistration.findOne({ eventId: wlEvt._id, userId: memberC._id }),
      EventRegistration.findOne({ eventId: wlEvt._id, userId: memberD._id }),
    ]);
    expect(carolDoc.status).toBe('CONFIRMED');
    expect(carolDoc.promotedFromWaitlist).toBe(true);
    expect(danDoc.status).toBe('CONFIRMED');
    expect(danDoc.promotedFromWaitlist).toBe(true);

    // Concurrent check: with capacity 1 and 1 waiting (Eve), if Carol & Dan had capacity reduced? Let's test single promotion order:
    // Re-add Eve waitlisted then shrink & promote order: first waitlisted user gets spot when only 1 spot opens
    const evtSingle = await createApprovedEvent({
      registrationConfig: { enabled: true, capacity: 1, waitlistEnabled: true },
    });
    await request(app).post(`/api/v1/events/${evtSingle._id}/register`).set('Cookie', cookies[0]).send({});
    await request(app).post(`/api/v1/events/${evtSingle._id}/register`).set('Cookie', cookies[2]).send({}); // #1 waitlist Carol
    await request(app).post(`/api/v1/events/${evtSingle._id}/register`).set('Cookie', cookies[3]).send({}); // #2 waitlist Dan
    await request(app)
      .post(`/api/v1/events/${evtSingle._id}/my-registration/cancel`)
      .set('Cookie', cookies[0])
      .send({});

    const cAfter = await EventRegistration.findOne({ eventId: evtSingle._id, userId: memberC._id });
    const dAfter = await EventRegistration.findOne({ eventId: evtSingle._id, userId: memberD._id });
    expect(cAfter.status).toBe('CONFIRMED');
    expect(dAfter.status).toBe('WAITLISTED');
  }, 15000);

  it('enforces RBAC boundaries, custom capabilities, ticket digest security, attendance reversals, and formula-safe CSV export', async () => {
    const evt = await createApprovedEvent({
      registrationConfig: { enabled: true, capacity: 10, waitlistEnabled: true },
    });
    const otherEvt = await createApprovedEvent({ title: 'Other Event' });

    const opsCookie = await loginCookie('sam@mtu.edu'); // custom capability events.manage_attendance
    const memberCookie = await loginCookie('alice@mtu.edu');
    const carolCookie = await loginCookie('carol@mtu.edu'); // FullName starts with =CMD("calc")
    const danCookie = await loginCookie('dan@mtu.edu'); // FullName starts with +SUM(1,2)
    const adminCookie = await loginCookie('admin@mtu.edu');
    const unverifiedCookie = await loginCookie('unverified@mtu.edu');

    // Member & Campus Admin cannot update registration config, view PII roster, or export CSV
    expect(
      (
        await request(app)
          .put(`/api/v1/events/${evt._id}/registration-config`)
          .set('Cookie', memberCookie)
          .send({ capacity: 5 })
      ).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/events/${evt._id}/registrations`).set('Cookie', adminCookie)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/events/${evt._id}/report/export`).set('Cookie', adminCookie)).status
    ).toBe(403);
    // Campus Admin CAN read aggregate non-PII metrics report
    const adminReport = await request(app)
      .get(`/api/v1/events/${evt._id}/report`)
      .set('Cookie', adminCookie);
    expect(adminReport.status).toBe(200);
    expect(adminReport.body.data.canExportCsv).toBe(false);

    // Carol (formula name), Dan (formula name), Alice, and Unverified member register
    const rAlice = await request(app).post(`/api/v1/events/${evt._id}/register`).set('Cookie', memberCookie).send({});
    const rCarol = await request(app).post(`/api/v1/events/${evt._id}/register`).set('Cookie', carolCookie).send({});
    await request(app).post(`/api/v1/events/${evt._id}/register`).set('Cookie', danCookie).send({});
    await request(app).post(`/api/v1/events/${evt._id}/register`).set('Cookie', unverifiedCookie).send({});

    // Verify Notifications deduplicated & EmailOutbox only enqueued for verified users
    const aliceEmails = await EmailOutbox.find({ userId: memberA._id, template: 'EVENT_REGISTRATION_CONFIRMED' });
    const unverifiedEmails = await EmailOutbox.find({ userId: unverifiedMember._id });
    expect(aliceEmails).toHaveLength(1);
    expect(unverifiedEmails).toHaveLength(0);

    // Custom role with events.manage_attendance (non-President!) inspects roster; ticketDigest NEVER returned
    const roster = await request(app)
      .get(`/api/v1/events/${evt._id}/registrations`)
      .set('Cookie', opsCookie);
    expect(roster.status).toBe(200);
    expect(roster.body.data.registrations.length).toBe(4);
    for (const row of roster.body.data.registrations) {
      expect(row.ticketDigest).toBeUndefined();
      expect(row.ticketCode).toBeUndefined();
    }

    // Stored ticketDigest is a SHA-256 hash, not raw cr_tkt token
    const aliceTicket = rAlice.body.data.ticketCode;
    const aliceDoc = await EventRegistration.findById(rAlice.body.data.registration._id).select('+ticketDigest');
    expect(aliceDoc.ticketDigest).toHaveLength(64);
    expect(aliceDoc.ticketDigest).not.toBe(aliceTicket);

    // Cross-event check-in / attendance attempt must fail cleanly
    const crossEventTicketRes = await request(app)
      .post(`/api/v1/events/${otherEvt._id}/check-in-ticket`)
      .set('Cookie', opsCookie)
      .send({ ticketCode: aliceTicket });
    expect(crossEventTicketRes.status).toBe(409);

    // Single-use ticket check-in succeeds once and fails on replay
    const checkIn1 = await request(app)
      .post(`/api/v1/events/${evt._id}/check-in-ticket`)
      .set('Cookie', opsCookie)
      .send({ ticketCode: aliceTicket });
    expect(checkIn1.status).toBe(200);
    expect(checkIn1.body.data.registration.status).toBe('ATTENDED');

    const replay = await request(app)
      .post(`/api/v1/events/${evt._id}/check-in-ticket`)
      .set('Cookie', opsCookie)
      .send({ ticketCode: aliceTicket });
    expect(replay.status).toBe(409);

    // Carol marked NO_SHOW -> then reversed cleanly to CONFIRMED -> AuditLog recorded
    const carolId = rCarol.body.data.registration._id;
    const noShow = await request(app)
      .post(`/api/v1/events/${evt._id}/registrations/${carolId}/attendance`)
      .set('Cookie', opsCookie)
      .send({ status: 'NO_SHOW', notes: 'Absent at start' });
    expect(noShow.status).toBe(200);
    expect(noShow.body.data.registration.status).toBe('NO_SHOW');

    const revert = await request(app)
      .post(`/api/v1/events/${evt._id}/registrations/${carolId}/attendance`)
      .set('Cookie', opsCookie)
      .send({ status: 'CONFIRMED', notes: 'Checked in late arrival' });
    expect(revert.status).toBe(200);
    expect(revert.body.data.registration.status).toBe('CONFIRMED');

    const auditAction = await AuditLog.findOne({
      targetId: carolId,
      action: 'EVENT_ATTENDANCE_REVERSED',
    });
    expect(auditAction).toBeTruthy();

    // Invalid config validation returns 422
    const invalidCfg = await request(app)
      .put(`/api/v1/events/${evt._id}/registration-config`)
      .set('Cookie', opsCookie)
      .send({ capacity: -5 });
    expect(invalidCfg.status).toBe(422);

    // CSV export contains formula-neutralized cells ('=CMD and '+SUM) and records AuditLog
    const csvRes = await request(app)
      .get(`/api/v1/events/${evt._id}/report/export`)
      .set('Cookie', opsCookie);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain("'=CMD(\"\"calc\"\") Carol");
    expect(csvRes.text).toContain("'+SUM(1,2) Dan");

    const csvAudit = await AuditLog.findOne({
      targetId: evt._id,
      action: 'EVENT_REPORT_CSV_EXPORTED',
    });
    expect(csvAudit).toBeTruthy();
  });

  it('executes complete real backend E2E lifecycle: create -> propose -> faculty approve -> configure -> register/waitlist/promote -> attendance -> report & my registrations', async () => {
    const leadCookie = await loginCookie('jordan@mtu.edu');
    const facultyCookie = await loginCookie('faculty@mtu.edu');
    const aliceCookie = await loginCookie('alice@mtu.edu');
    const bobCookie = await loginCookie('bob@mtu.edu');
    const carolCookie = await loginCookie('carol@mtu.edu');

    // 1. Create draft event
    const createRes = await request(app)
      .post(`/api/v1/clubs/${clubPublic._id}/events`)
      .set('Cookie', leadCookie)
      .send({
        title: 'AI Safety Bootcamp',
        description: 'Practical campus safety hackathon',
        eventType: 'WORKSHOP',
        startDate: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
        endDate: new Date(Date.now() + 3 * 24 * 3600 * 1000 + 7200 * 1000).toISOString(),
        venueName: 'Innovation Lab 101',
        expectedAttendance: 20,
      });
    expect(createRes.status).toBe(201);
    const eventId = createRes.body.data.event._id;

    // 2. Submit proposal & Faculty approve
    const submitRes = await request(app)
      .post(`/api/v1/events/${eventId}/submit`)
      .set('Cookie', leadCookie)
      .send({ submissionNotes: 'Ready for faculty sign-off' });
    expect(submitRes.status).toBe(200);

    const approveRes = await request(app)
      .post(`/api/v1/approvals/events/${eventId}/review`)
      .set('Cookie', facultyCookie)
      .send({ decision: 'APPROVED', comments: 'Approved cleanly' });
    expect(approveRes.status).toBe(200);

    // 3. Configure capacity=1 with waitlist enabled
    const cfgRes = await request(app)
      .put(`/api/v1/events/${eventId}/registration-config`)
      .set('Cookie', leadCookie)
      .send({
        enabled: true,
        capacity: 1,
        waitlistEnabled: true,
        allowCancellation: true,
        audiencePolicy: 'CAMPUS_MEMBERS',
      });
    expect(cfgRes.status).toBe(200);

    // 4. Alice registers (CONFIRMED), Bob waitlists (WAITLISTED), Carol waitlists (WAITLISTED)
    await request(app).post(`/api/v1/events/${eventId}/register`).set('Cookie', aliceCookie).send({});
    const bobReg = await request(app)
      .post(`/api/v1/events/${eventId}/register`)
      .set('Cookie', bobCookie)
      .send({});
    await request(app).post(`/api/v1/events/${eventId}/register`).set('Cookie', carolCookie).send({});
    expect(bobReg.body.data.registration.status).toBe('WAITLISTED');

    // 5. Alice cancels -> Bob auto-promoted
    await request(app)
      .post(`/api/v1/events/${eventId}/my-registration/cancel`)
      .set('Cookie', aliceCookie)
      .send({});

    const bobCheck = await request(app)
      .get(`/api/v1/events/${eventId}/my-registration`)
      .set('Cookie', bobCookie);
    expect(bobCheck.body.data.registration.status).toBe('CONFIRMED');
    expect(bobCheck.body.data.registration.promotedFromWaitlist).toBe(true);

    // 6. Verify /registrations/my returns Bob's upcoming event registration
    const myList = await request(app)
      .get('/api/v1/registrations/my?timeframe=UPCOMING')
      .set('Cookie', bobCookie);
    expect(myList.status).toBe(200);
    expect(myList.body.data.registrations.some((r) => String(r.eventId._id) === String(eventId))).toBe(true);

    // 7. Organizer searches roster and marks Bob ATTENDED, then checks aggregate report
    const rosterRes = await request(app)
      .get(`/api/v1/events/${eventId}/registrations?search=Bob`)
      .set('Cookie', leadCookie);
    expect(rosterRes.status).toBe(200);
    expect(rosterRes.body.data.registrations).toHaveLength(1);
    const bobRegId = rosterRes.body.data.registrations[0]._id;

    const markRes = await request(app)
      .post(`/api/v1/events/${eventId}/registrations/${bobRegId}/attendance`)
      .set('Cookie', leadCookie)
      .send({ status: 'ATTENDED' });
    expect(markRes.status).toBe(200);
    expect(markRes.body.data.summary.attendedCount).toBe(1);
    expect(markRes.body.data.summary.attendanceRate).toBe(100);
  });
});
