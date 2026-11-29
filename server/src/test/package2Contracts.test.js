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
  ClubPosition,
  ClubMembership,
  ClubPositionAssignment,
  Event,
  EventTask,
  Handover,
} from '../models/index.js';

describe('Package 2 Workflow Contracts, Dynamic Terms & Baseline Pagination', () => {
  let campus;
  let termAlphaA;
  let termAlphaB;
  let termBeta;
  let clubA;
  let clubB;
  let clubNoTerm;

  let leadCookie;
  let memberCookie;
  let assigneeCookie;
  let otherClubCookie;

  let leadUser;
  let memberUser;
  let assigneeUser;
  let otherUser;

  async function loginAs(email, password = 'Password123!') {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test_secret_package2_contracts_min_32_chars!';
    await connectDB();
    await mongoose.connection.dropDatabase();

    campus = await Campus.create({
      name: 'Delta Institute',
      slug: 'delta-inst',
      domain: 'deltau.edu',
      settings: { allowSelfRegistration: true, allowStudentClubCreation: true },
    });

    const passwordHash = await User.hashPassword('Password123!');

    [leadUser, memberUser, assigneeUser, otherUser] = await Promise.all([
      User.create({
        fullName: 'Lead Organizer',
        email: 'lead@deltau.edu',
        passwordHash,
        campusId: campus._id,
        campusRole: 'STUDENT',
        isActive: true,
      }),
      User.create({
        fullName: 'General Member',
        email: 'member@deltau.edu',
        passwordHash,
        campusId: campus._id,
        campusRole: 'STUDENT',
        isActive: true,
      }),
      User.create({
        fullName: 'Task Assignee',
        email: 'assignee@deltau.edu',
        passwordHash,
        campusId: campus._id,
        campusRole: 'STUDENT',
        isActive: true,
      }),
      User.create({
        fullName: 'Other Club Officer',
        email: 'other@deltau.edu',
        passwordHash,
        campusId: campus._id,
        campusRole: 'STUDENT',
        isActive: true,
      }),
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Cloud Engineering Guild',
      code: 'CEG',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      workspaceOwnerId: leadUser._id,
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Bioinformatics Forum',
      code: 'BIO',
      category: 'ACADEMIC',
      structureMode: 'CUSTOM',
      workspaceOwnerId: otherUser._id,
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
    });

    clubNoTerm = await Club.create({
      campusId: null,
      name: 'Independent Robotics Lab',
      code: 'IRL',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      workspaceOwnerId: leadUser._id,
      status: 'ACTIVE',
      visibility: 'PRIVATE',
    });

    termAlphaA = await AcademicTerm.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Fall 2026',
      startDate: new Date('2026-08-15'),
      endDate: new Date('2026-12-20'),
      isCurrent: true,
    });
    termAlphaB = await AcademicTerm.create({
      campusId: campus._id,
      clubId: clubA._id,
      name: 'Spring 2027',
      startDate: new Date('2027-01-10'),
      endDate: new Date('2027-05-20'),
      isCurrent: false,
    });
    termBeta = await AcademicTerm.create({
      campusId: campus._id,
      clubId: clubB._id,
      name: 'Winter 2027-Quarter',
      startDate: new Date('2027-01-05'),
      endDate: new Date('2027-03-30'),
      isCurrent: true,
    });

    await Club.findByIdAndUpdate(clubA._id, { activeTermId: termAlphaA._id });
    await Club.findByIdAndUpdate(clubB._id, { activeTermId: termBeta._id });

    const [posLead, posMember, posAssignee] = await Promise.all([
      ClubPosition.create({
        campusId: campus._id,
        clubId: clubA._id,
        name: 'President',
        slug: 'president',
        permissions: [
          'club.view_overview',
          'events.view',
          'events.create',
          'events.edit',
          'events.submit_for_approval',
          'tasks.view',
          'tasks.manage',
          'reports.view',
          'handover.view',
          'handover.manage_all',
        ],
      }),
      ClubPosition.create({
        campusId: campus._id,
        clubId: clubA._id,
        name: 'Member',
        slug: 'member',
        permissions: ['club.view_overview', 'events.view', 'tasks.view', 'reports.view'],
      }),
      ClubPosition.create({
        campusId: campus._id,
        clubId: clubA._id,
        name: 'Volunteer',
        slug: 'volunteer',
        permissions: ['club.view_overview', 'events.view', 'tasks.view', 'tasks.update_own'],
      }),
    ]);

    const memLead = await ClubMembership.create({
      campusId: campus._id,
      clubId: clubA._id,
      userId: leadUser._id,
      academicTermId: termAlphaA._id,
      status: 'ACTIVE',
    });
    const memMember = await ClubMembership.create({
      campusId: campus._id,
      clubId: clubA._id,
      userId: memberUser._id,
      academicTermId: termAlphaA._id,
      status: 'ACTIVE',
    });
    const memAssignee = await ClubMembership.create({
      campusId: campus._id,
      clubId: clubA._id,
      userId: assigneeUser._id,
      academicTermId: termAlphaA._id,
      status: 'ACTIVE',
    });
    await Promise.all([
      ClubMembership.create({
        campusId: campus._id,
        clubId: clubB._id,
        userId: otherUser._id,
        academicTermId: termBeta._id,
        status: 'ACTIVE',
      }),
      ClubMembership.create({
        campusId: null,
        clubId: clubNoTerm._id,
        userId: leadUser._id,
        status: 'ACTIVE',
      }),
      ClubPositionAssignment.create({
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: memLead._id,
        userId: leadUser._id,
        positionId: posLead._id,
        academicTermId: termAlphaA._id,
        status: 'ACTIVE',
      }),
      ClubPositionAssignment.create({
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: memMember._id,
        userId: memberUser._id,
        positionId: posMember._id,
        academicTermId: termAlphaA._id,
        status: 'ACTIVE',
      }),
      ClubPositionAssignment.create({
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: memAssignee._id,
        userId: assigneeUser._id,
        positionId: posAssignee._id,
        academicTermId: termAlphaA._id,
        status: 'ACTIVE',
      }),
    ]);

    leadCookie = await loginAs('lead@deltau.edu');
    memberCookie = await loginAs('member@deltau.edu');
    assigneeCookie = await loginAs('assignee@deltau.edu');
    otherClubCookie = await loginAs('other@deltau.edu');
  });

  afterAll(async () => {
    await disconnectDB();
  });

  it('P2-01 & P2-02: enforces backend eventType enums, supports /submit proposal, and enforces capability boundaries', async () => {
    // Removed legacy frontend values must fail strict validation
    for (const invalidType of ['SPEAKER_SESSION', 'CULTURAL_FEST', 'EXECUTIVE_MEETING']) {
      const badRes = await request(app)
        .post(`/api/v1/clubs/${clubA._id}/events`)
        .set('Cookie', leadCookie)
        .send({
          title: `Invalid ${invalidType}`,
          eventType: invalidType,
          startDate: '2026-10-01T10:00:00Z',
          endDate: '2026-10-01T12:00:00Z',
        });
      expect(badRes.status).toBe(400);
    }

    // Valid aligned eventType succeeds
    const validRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/events`)
      .set('Cookie', leadCookie)
      .send({
        title: 'Distributed Systems Lecture',
        eventType: 'GUEST_LECTURE',
        startDate: '2026-10-10T14:00:00Z',
        endDate: '2026-10-10T16:00:00Z',
      });
    expect(validRes.status).toBe(201);
    const eventId = validRes.body.data.event._id;

    // Member without events.submit_for_approval / events.edit gets 403
    const forbiddenSubmit = await request(app)
      .post(`/api/v1/events/${eventId}/submit`)
      .set('Cookie', memberCookie)
      .send({ submissionNotes: 'Unauthorized attempt' });
    expect(forbiddenSubmit.status).toBe(403);

    // Authorized owner submits via /submit
    const submitRes = await request(app)
      .post(`/api/v1/events/${eventId}/submit`)
      .set('Cookie', leadCookie)
      .send({ submissionNotes: 'Ready for review' });
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.event.status).toBe('PROPOSED');
    expect(submitRes.body.data.approval.decision).toBe('PENDING');

    // Resubmitting non-DRAFT event is rejected cleanly with 400
    const duplicateSubmit = await request(app)
      .post(`/api/v1/events/${eventId}/submit`)
      .set('Cookie', leadCookie)
      .send({ submissionNotes: 'Second click' });
    expect(duplicateSubmit.status).toBe(400);
  });

  it('P2-03: allows canonical REVIEW task status across create, update, and MyWork while preserving Package 1 assignee restrictions', async () => {
    const evtRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/events`)
      .set('Cookie', leadCookie)
      .send({
        title: 'Kanban Review Event',
        eventType: 'WORKSHOP',
        startDate: '2026-10-20T09:00:00Z',
        endDate: '2026-10-20T12:00:00Z',
      });
    expect(evtRes.status).toBe(201);
    const eventId = evtRes.body.data.event._id;

    const createTaskRes = await request(app)
      .post(`/api/v1/events/${eventId}/tasks`)
      .set('Cookie', leadCookie)
      .send({
        title: 'Audit Budget Sheet',
        priority: 'HIGH',
        assigneeId: assigneeUser._id.toString(),
      });
    expect(createTaskRes.status).toBe(201);
    const taskId = createTaskRes.body.data.task._id;

    // Assignee with tasks.update_own can move their own task to REVIEW
    const moveReviewRes = await request(app)
      .put(`/api/v1/tasks/${taskId}`)
      .set('Cookie', assigneeCookie)
      .send({ status: 'REVIEW' });
    expect(moveReviewRes.status).toBe(200);
    expect(moveReviewRes.body.data.task.status).toBe('REVIEW');

    // Assignee still CANNOT edit non-status metadata
    const blockedMetaEdit = await request(app)
      .put(`/api/v1/tasks/${taskId}`)
      .set('Cookie', assigneeCookie)
      .send({ title: 'Bypassed Title' });
    expect(blockedMetaEdit.status).toBe(403);

    // Non-assignee member CANNOT update status
    const forbiddenNonAssignee = await request(app)
      .put(`/api/v1/tasks/${taskId}`)
      .set('Cookie', memberCookie)
      .send({ status: 'DONE' });
    expect(forbiddenNonAssignee.status).toBe(403);

    // MyWork filters and returns REVIEW task cleanly
    const myWorkRes = await request(app)
      .get('/api/v1/tasks/my-work?status=REVIEW')
      .set('Cookie', assigneeCookie);
    expect(myWorkRes.status).toBe(200);
    expect(myWorkRes.body.data.tasks.some((t) => t._id === taskId && t.status === 'REVIEW')).toBe(true);
  });

  it('Dynamic Academic Terms: annual report reflects distinct club active terms and returns null when unconfigured (never 2025-2026)', async () => {
    const [repA, repB, repNoTerm] = await Promise.all([
      request(app).get(`/api/v1/clubs/${clubA._id}/reports/annual`).set('Cookie', leadCookie),
      request(app).get(`/api/v1/clubs/${clubB._id}/reports/annual`).set('Cookie', otherClubCookie),
      request(app).get(`/api/v1/clubs/${clubNoTerm._id}/reports/annual`).set('Cookie', leadCookie),
    ]);

    expect(repA.status).toBe(200);
    expect(repA.body.data.academicYear).toBe('Fall 2026');
    expect(repA.body.data.academicTerm?.name).toBe('Fall 2026');

    expect(repB.status).toBe(200);
    expect(repB.body.data.academicYear).toBe('Winter 2027-Quarter');
    expect(repB.body.data.academicTerm?.name).toBe('Winter 2027-Quarter');

    expect(repNoTerm.status).toBe(200);
    expect(repNoTerm.body.data.academicYear).toBeNull();
    expect(repNoTerm.body.data.academicTerm).toBeNull();
  });

  it('Baseline Pagination: enforces non-overlapping deterministic pages, max cap 100, invalid query fallback, and tenant boundaries', async () => {
    // Seed 5 events in clubA + 1 in clubB (already has 0/1) to verify tenant filtering & page 2 slice
    await Event.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: termAlphaA._id,
        leadOrganizerId: leadUser._id,
        title: 'Paginated Event 1',
        eventType: 'MEETUP',
        startDate: new Date('2026-09-01T10:00:00Z'),
        endDate: new Date('2026-09-01T11:00:00Z'),
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: termAlphaA._id,
        leadOrganizerId: leadUser._id,
        title: 'Paginated Event 2',
        eventType: 'COMPETITION',
        startDate: new Date('2026-09-02T10:00:00Z'),
        endDate: new Date('2026-09-02T11:00:00Z'),
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: termAlphaA._id,
        leadOrganizerId: leadUser._id,
        title: 'Paginated Event 3',
        eventType: 'MIXER',
        startDate: new Date('2026-09-03T10:00:00Z'),
        endDate: new Date('2026-09-03T11:00:00Z'),
      },
      {
        campusId: campus._id,
        clubId: clubB._id,
        academicTermId: termBeta._id,
        leadOrganizerId: otherUser._id,
        title: 'Sibling Club Event Must Not Leak',
        eventType: 'OTHER',
        startDate: new Date('2026-09-04T10:00:00Z'),
        endDate: new Date('2026-09-04T11:00:00Z'),
      },
    ]);

    const page1 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/events?page=1&limit=2`)
      .set('Cookie', leadCookie);
    const page2 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/events?page=2&limit=2`)
      .set('Cookie', leadCookie);
    const clampedRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/events?page=-3&limit=999`)
      .set('Cookie', leadCookie);

    expect(page1.status).toBe(200);
    expect(page1.body.data.events).toHaveLength(2);
    expect(page1.body.data.pagination.total).toBeGreaterThanOrEqual(5);
    expect(page1.body.data.pagination.page).toBe(1);
    expect(page1.body.data.pagination.hasNextPage).toBe(true);
    expect(page1.body.data.pagination.hasPrevPage).toBe(false);

    expect(page2.status).toBe(200);
    expect(page2.body.data.events).toHaveLength(2);
    const p1Ids = new Set(page1.body.data.events.map((e) => e._id));
    for (const item of page2.body.data.events) {
      expect(p1Ids.has(item._id)).toBe(false);
      expect(item.title).not.toBe('Sibling Club Event Must Not Leak');
    }

    // Invalid negative page & oversized limit clamped safely
    expect(clampedRes.status).toBe(200);
    expect(clampedRes.body.data.pagination.page).toBe(1);
    expect(clampedRes.body.data.pagination.limit).toBe(100);

    // Handover pagination boundary test
    await Handover.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        fromTermId: termAlphaA._id,
        toTermId: termAlphaB._id,
        outgoingLeaderId: leadUser._id,
        incomingLeaderId: memberUser._id,
        roleHandover: 'PRESIDENT',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        fromTermId: termAlphaA._id,
        toTermId: termAlphaB._id,
        outgoingLeaderId: leadUser._id,
        incomingLeaderId: assigneeUser._id,
        roleHandover: 'SECRETARY',
      },
      {
        campusId: campus._id,
        clubId: clubB._id,
        fromTermId: termBeta._id,
        toTermId: termAlphaB._id,
        outgoingLeaderId: otherUser._id,
        incomingLeaderId: memberUser._id,
        roleHandover: 'PRESIDENT',
      },
    ]);

    const hoPage1 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/handovers?page=1&limit=1`)
      .set('Cookie', leadCookie);
    const hoPage2 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/handovers?page=2&limit=1`)
      .set('Cookie', leadCookie);
    expect(hoPage1.status).toBe(200);
    expect(hoPage1.body.data.handovers).toHaveLength(1);
    expect(hoPage1.body.data.pagination.total).toBe(2);
    expect(hoPage1.body.data.pagination.totalPages).toBe(2);
    expect(hoPage2.body.data.handovers[0]._id).not.toBe(hoPage1.body.data.handovers[0]._id);

    // Event tasks pagination on a dedicated fresh event + Report events pagination
    const dedicatedTaskEvent = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: termAlphaA._id,
      leadOrganizerId: leadUser._id,
      title: 'Dedicated Pagination Tasks Event',
      eventType: 'WORKSHOP',
      startDate: new Date('2026-09-10T10:00:00Z'),
      endDate: new Date('2026-09-10T12:00:00Z'),
    });
    const paginatedEventId = dedicatedTaskEvent._id;
    await EventTask.create([
      { campusId: campus._id, clubId: clubA._id, eventId: paginatedEventId, title: 'Task Page A', status: 'TODO' },
      { campusId: campus._id, clubId: clubA._id, eventId: paginatedEventId, title: 'Task Page B', status: 'REVIEW' },
      { campusId: campus._id, clubId: clubA._id, eventId: paginatedEventId, title: 'Task Page C', status: 'DONE' },
    ]);

    const tasksP2 = await request(app)
      .get(`/api/v1/events/${paginatedEventId}/tasks?page=2&limit=2`)
      .set('Cookie', leadCookie);
    expect(tasksP2.status).toBe(200);
    expect(tasksP2.body.data.tasks).toHaveLength(1);
    expect(tasksP2.body.data.pagination.total).toBe(3);

    const reportP2 = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/reports/annual?page=2&limit=2`)
      .set('Cookie', leadCookie);
    expect(reportP2.status).toBe(200);
    expect(reportP2.body.data.events).toHaveLength(2);
    expect(reportP2.body.data.pagination.page).toBe(2);
    expect(reportP2.body.data.summary.totalEventsPlanned).toBeGreaterThanOrEqual(5);
  });
});
