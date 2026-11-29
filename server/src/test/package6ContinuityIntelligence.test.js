import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import {
  AcademicTerm,
  Campus,
  Club,
  ClubDepartment,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Contact,
  Event,
  EventTask,
  Handover,
  KnowledgeItem,
  User,
} from '../models/index.js';

describe('Package 6 Wave 1: Continuity Readiness, Completeness, SPOF/Critical Alerts & Orphaned Contacts', () => {
  let campus;
  let currentTerm;
  let nextTerm;
  let clubA;
  let clubB;
  let ownerA;
  let officerA;
  let backupA;
  let memberA;
  let ownerB;
  let memOwner;
  let memOfficer;
  let memBackup;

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
      EventTask.deleteMany({}),
      Event.deleteMany({}),
      Handover.deleteMany({}),
      KnowledgeItem.deleteMany({}),
      Contact.deleteMany({}),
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
      name: 'Continuity Test University',
      slug: 'ctu',
      domain: 'ctu.edu',
    });

    currentTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Fall 2026',
      startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      isCurrent: true,
    });

    nextTerm = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: 'Spring 2027',
      startDate: new Date(Date.now() + 95 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 210 * 24 * 60 * 60 * 1000),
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

    [ownerA, officerA, backupA, memberA, , ownerB] = await User.create([
      { ...baseUser, fullName: 'Olivia Owner', email: 'olivia@ctu.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Oscar Officer', email: 'oscar@ctu.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Bella Backup', email: 'bella@ctu.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Milo Member', email: 'milo@ctu.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Carl Admin', email: 'admin@ctu.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...baseUser, fullName: 'Owen Other', email: 'owen@ctu.edu', campusRole: 'STUDENT' },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Aero Robotics',
      code: 'AERO',
      slug: 'aero-robotics',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerA._id,
      activeTermId: currentTerm._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Civic Debate',
      code: 'CIVIC',
      slug: 'civic-debate',
      category: 'ACADEMIC',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: ownerB._id,
      activeTermId: currentTerm._id,
    });

    [memOwner, memOfficer, memBackup] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: ownerA._id, status: 'ACTIVE', isWorkspaceOwner: true },
      { campusId: campus._id, clubId: clubA._id, userId: officerA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: backupA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: memberA._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, userId: ownerB._id, status: 'ACTIVE', isWorkspaceOwner: true },
    ]);
  });

  it('returns INSUFFICIENT_DATA on an empty club workspace and accurate weighted score (treating REVIEW as open) once populated', async () => {
    const ownerCookie = await loginCookie('olivia@ctu.edu');

    // Empty club workspace should not report fake healthy score
    const emptyRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', ownerCookie);
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.data.status).toBe('INSUFFICIENT_DATA');
    expect(emptyRes.body.data.score).toBeNull();
    expect(emptyRes.body.data.dataCoverage).toBe(0);

    // Populate custom governance roles (non-President/Secretary titles), SOPs, Contacts, EventTasks (with REVIEW)
    const stewardPos = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Operations Steward',
      slug: 'operations-steward',
      isCritical: true,
      maxHolders: 1,
      permissions: ['club.view_overview', 'handover.manage_own'],
    });
    const coordinatorPos = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Lab Logistics Coordinator',
      slug: 'lab-logistics-coordinator',
      isCritical: false,
      maxHolders: 2,
      permissions: ['club.view_overview'],
    });

    await ClubPositionAssignment.create([
      {
        clubId: clubA._id,
        membershipId: memOfficer._id,
        positionId: stewardPos._id,
        userId: officerA._id,
        academicTermId: currentTerm._id,
        status: 'ACTIVE',
      },
      {
        clubId: clubA._id,
        membershipId: memBackup._id,
        positionId: coordinatorPos._id,
        userId: backupA._id,
        academicTermId: currentTerm._id,
        status: 'ACTIVE',
      },
    ]);

    // 1 substantive completed handover for stewardPos
    await Handover.create({
      campusId: campus._id,
      clubId: clubA._id,
      fromTermId: currentTerm._id,
      toTermId: nextTerm._id,
      outgoingLeaderId: officerA._id,
      incomingLeaderId: backupA._id,
      positionId: stewardPos._id,
      positionTitle: 'Operations Steward',
      roleHandover: 'CUSTOM_POSITION',
      status: 'COMPLETED',
      sections: {
        roleResponsibilities: { content: 'Coordinate weekly flight safety audits and hangar access keys cleanly.', completed: true },
        outstandingTasks: { content: 'Verify battery charger replacement invoice prior to finals week.', completed: true },
        pendingCommitments: { content: 'Lab 204 keycard renewal confirmed with engineering office.', completed: true },
        futureEventSchedules: { content: 'Winter buildathon reserved for first weekend of February.', completed: true },
        importantDocuments: { content: 'Vault access migrated in 1Password shared group.', links: [{ label: 'Hangar SOP', url: 'https://ctu.edu/sop' }], completed: true },
        contactsAndPartners: { content: 'Primary battery supplier details attached in directory.', completed: true },
        reusablePlaybooks: { content: 'Linked Flight Check SOP for next term board.', completed: true },
        recommendationsAndAdvice: { content: 'Order spare propellers six weeks before showcase.', completed: true },
      },
      completionPercentage: 100,
    });

    // 1 reviewed SOP + 1 unreviewed SOP => 50% SOP score
    await KnowledgeItem.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: currentTerm._id,
        authorId: officerA._id,
        title: 'Flight Safety SOP',
        category: 'SOP',
        content: 'Detailed pre-flight checklist and FAA compliance steps.',
        lastReviewedAt: new Date(),
        lastReviewedById: ownerA._id,
        reviewIntervalDays: 180,
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        academicTermId: currentTerm._id,
        authorId: officerA._id,
        title: 'Cleanroom Permit Guide',
        category: 'PROCESS',
        content: 'How to submit cleanroom badge requests.',
        lastReviewedAt: null,
      },
    ]);

    // 1 covered contact with backup -> 100% contact ownership
    await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: ownerA._id,
      contactType: 'VENDOR',
      organizationName: 'Precision Propellers Co.',
      ownerUserId: officerA._id,
      backupUserId: backupA._id,
    });

    // Event with 1 DONE task and 1 REVIEW task (REVIEW must be counted OPEN, not closed -> 50% closure!)
    const evt = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: currentTerm._id,
      leadOrganizerId: ownerA._id,
      title: 'Telemetry Flight Workshop',
      description: 'Hands-on telemetry calibration.',
      eventType: 'WORKSHOP',
      status: 'APPROVED',
      startDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000),
    });

    await EventTask.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        eventId: evt._id,
        assigneeId: officerA._id,
        title: 'Reserve Hangar',
        status: 'DONE',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        eventId: evt._id,
        assigneeId: officerA._id,
        title: 'Inspect ESC Firmware',
        status: 'REVIEW',
      },
    ]);

    const res = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness?academicTermId=${currentTerm._id}`)
      .set('Cookie', ownerCookie);

    expect(res.status).toBe(200);
    const report = res.body.data;
    expect(report.dataCoverage).toBe(100);
    expect(report.components.positionCoverage.score).toBe(100);
    expect(report.components.handoverCompleteness.score).toBeGreaterThanOrEqual(80);
    expect(report.components.sopReviewCoverage.score).toBe(50);
    expect(report.components.contactOwnership.score).toBe(100);
    expect(report.components.taskClosure.score).toBe(50);
    expect(report.score).toBeGreaterThanOrEqual(75);
    expect(report.score).toBeLessThan(95);
    expect(['READY', 'NEEDS_ATTENTION']).toContain(report.status);
  });

  it('distinguishes superficial COMPLETED handovers from substantive completeness in Position Tracker', async () => {
    const ownerCookie = await loginCookie('olivia@ctu.edu');

    const shallowPos = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Finance Steward',
      slug: 'finance-steward',
      isCritical: true,
      permissions: ['club.view_overview'],
    });
    const deepPos = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Design Steward',
      slug: 'design-steward',
      isCritical: false,
      permissions: ['club.view_overview'],
    });

    await ClubPositionAssignment.create([
      { clubId: clubA._id, membershipId: memOfficer._id, positionId: shallowPos._id, userId: officerA._id, academicTermId: currentTerm._id, status: 'ACTIVE' },
      { clubId: clubA._id, membershipId: memBackup._id, positionId: deepPos._id, userId: backupA._id, academicTermId: currentTerm._id, status: 'ACTIVE' },
    ]);

    await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: ownerA._id,
      contactType: 'SPONSOR',
      organizationName: 'Campus Printing Express',
      ownerUserId: officerA._id,
      backupUserId: backupA._id,
    });
    await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: currentTerm._id,
      authorId: ownerA._id,
      title: 'Brand Kit SOP',
      category: 'SOP',
      content: 'Fonts and vector assets live in the brand repo.',
      lastReviewedAt: new Date(),
    });

    // Marked COMPLETED & all completed flags true, BUT empty/trivial strings!
    await Handover.create({
      campusId: campus._id,
      clubId: clubA._id,
      fromTermId: currentTerm._id,
      toTermId: nextTerm._id,
      outgoingLeaderId: officerA._id,
      incomingLeaderId: backupA._id,
      positionId: shallowPos._id,
      positionTitle: 'Finance Steward',
      roleHandover: 'CUSTOM_POSITION',
      status: 'COMPLETED',
      completionPercentage: 100,
      sections: {
        roleResponsibilities: { content: 'n/a', completed: true },
        outstandingTasks: { content: 'done', completed: true },
        pendingCommitments: { content: '', completed: true },
        futureEventSchedules: { content: '', completed: true },
        importantDocuments: { content: '', completed: true },
        contactsAndPartners: { content: '', completed: true },
        reusablePlaybooks: { content: '', completed: true },
        recommendationsAndAdvice: { content: '', completed: true },
      },
    });

    const contact = await Contact.findOne({ clubId: clubA._id });
    const playbook = await KnowledgeItem.findOne({ clubId: clubA._id });

    await Handover.create({
      campusId: campus._id,
      clubId: clubA._id,
      fromTermId: currentTerm._id,
      toTermId: nextTerm._id,
      outgoingLeaderId: backupA._id,
      incomingLeaderId: ownerA._id,
      positionId: deepPos._id,
      positionTitle: 'Design Steward',
      roleHandover: 'CUSTOM_POSITION',
      status: 'COMPLETED',
      completionPercentage: 100,
      sections: {
        roleResponsibilities: { content: 'Own design systems, event posters, and stage signage review.', completed: true },
        outstandingTasks: { content: 'Finalize spring orientation banner exports by March.', taskList: [{ task: 'Export banners', status: 'IN_PROGRESS', deadline: '2027-02-15' }], completed: true },
        pendingCommitments: { content: 'Print quote approved with Campus Printing Express.', commitments: [{ title: 'Print run', party: 'Campus Printing Express', notes: 'Net 15' }], completed: true },
        futureEventSchedules: { content: 'Spring Expo booth banners needed two weeks ahead.', schedules: [{ eventTitle: 'Spring Expo', tentativeDate: '2027-03-01', venue: 'Quad' }], completed: true },
        importantDocuments: { content: 'Figma files organized under ClubRelay folder.', links: [{ label: 'Figma Team', url: 'https://figma.com/team' }], completed: true },
        contactsAndPartners: { content: 'Coordinate directly with Campus Printing Express lead.', contactIds: [contact._id], completed: true },
        reusablePlaybooks: { content: 'Follow Brand Kit SOP strictly for external sponsorships.', playbookIds: [playbook._id], completed: true },
        recommendationsAndAdvice: { content: 'Start sponsor logo collection early before midterms.', completed: true },
      },
    });

    const res = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/positions`)
      .set('Cookie', ownerCookie);

    expect(res.status).toBe(200);
    const items = res.body.data.positions;
    const shallow = items.find((p) => p.positionName === 'Finance Steward');
    const deep = items.find((p) => p.positionName === 'Design Steward');

    expect(shallow.handover?.status).toBe('COMPLETED');
    expect(shallow.completenessPercentage).toBeLessThan(35);
    expect(shallow.transitionState).toBe('INCOMPLETE_HANDOVER');

    expect(deep.handover?.status).toBe('COMPLETED');
    expect(deep.completenessPercentage).toBe(100);
    expect(deep.transitionState).toBe('FULLY_READY');
  });

  it('detects bus-factor SPOFs, vacant/expiring critical positions (respecting isCritical flag), and orphaned contacts with tenant & role boundaries', async () => {
    const ownerCookie = await loginCookie('olivia@ctu.edu');
    const adminCookie = await loginCookie('admin@ctu.edu');
    const otherClubCookie = await loginCookie('owen@ctu.edu');
    const memberCookie = await loginCookie('milo@ctu.edu');

    // Critical vacant position, critical expiring within 30 days without successor, and NON-critical vacant position
    const vacantCritical = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Treasury Signatory',
      slug: 'treasury-signatory',
      isCritical: true,
      maxHolders: 1,
      permissions: ['club.view_overview'],
    });
    const expiringCritical = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Safety Compliance Lead',
      slug: 'safety-compliance-lead',
      isCritical: true,
      maxHolders: 1,
      permissions: ['club.view_overview'],
    });
    await ClubPosition.create({
      clubId: clubA._id,
      name: 'Photography Helper',
      slug: 'photography-helper',
      isCritical: false,
      permissions: ['club.view_overview'],
    });

    await ClubPositionAssignment.create({
      clubId: clubA._id,
      membershipId: memOfficer._id,
      positionId: expiringCritical._id,
      userId: officerA._id,
      academicTermId: currentTerm._id,
      status: 'ACTIVE',
      effectiveTo: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
    });

    // Contact without backup & orphaned contact owned by departing user
    const departedUser = await User.create({
      campusId: campus._id,
      fullName: 'Grace Graduated',
      email: 'grace@ctu.edu',
      campusRole: 'STUDENT',
      passwordHash: await User.hashPassword('Password123!'),
      isActive: false,
    });

    const noBackupContact = await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: ownerA._id,
      contactType: 'VENDOR',
      organizationName: 'Single Point Catering',
      email: 'catering@secret-vendor.com',
      ownerUserId: officerA._id,
      backupUserId: null,
    });

    await Contact.create({
      campusId: campus._id,
      clubId: clubA._id,
      createdById: ownerA._id,
      contactType: 'SPONSOR',
      organizationName: 'Orphaned Alumni Fund',
      email: 'fund@alumni.org',
      ownerUserId: departedUser._id,
    });

    // Single-author SOP
    await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: currentTerm._id,
      authorId: officerA._id,
      title: 'Laser Cutter Calibration SOP',
      category: 'SOP',
      content: 'Optical alignment steps known only to Oscar.',
      ownerPositionId: expiringCritical._id,
      lastReviewedAt: new Date(Date.now() - 250 * 24 * 60 * 60 * 1000),
      reviewIntervalDays: 180,
    });

    // 1. Verify alerts feed for Club A Owner
    const alertRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/alerts`)
      .set('Cookie', ownerCookie);
    expect(alertRes.status).toBe(200);
    const alerts = alertRes.body.data.alerts;

    expect(alerts.some((a) => a.category === 'VACANT_CRITICAL_ROLE' && a.positionName === 'Treasury Signatory')).toBe(true);
    expect(alerts.some((a) => a.category === 'VACANT_CRITICAL_ROLE' && a.positionName === 'Safety Compliance Lead')).toBe(true);
    // Non-critical vacant position must NOT trigger VACANT_CRITICAL_ROLE
    expect(alerts.some((a) => a.positionName === 'Photography Helper')).toBe(false);
    expect(alerts.some((a) => a.category === 'BUS_FACTOR' && a.positionName === 'Safety Compliance Lead')).toBe(true);
    expect(alerts.some((a) => a.category === 'ORPHANED_CONTACT' && a.contactName === 'Orphaned Alumni Fund')).toBe(true);
    expect(alerts.some((a) => a.category === 'BUS_FACTOR' && a.contactName === 'Single Point Catering')).toBe(true);
    expect(alerts.some((a) => a.category === 'BUS_FACTOR' && a.subType === 'SINGLE_AUTHOR_SOP' && a.documentTitle === 'Laser Cutter Calibration SOP')).toBe(true);

    // 2. Verify Directory ownership filters + cross-club owner rejection
    const orphanedRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/contacts?ownershipFilter=ORPHANED`)
      .set('Cookie', ownerCookie);
    expect(orphanedRes.status).toBe(200);
    expect(orphanedRes.body.data.contacts.map((c) => c.organizationName)).toEqual(['Orphaned Alumni Fund']);

    // Assign ownerA operational Directory Editor position (explicit RBAC capability)
    const contactsLeadPos = await ClubPosition.create({
      clubId: clubA._id,
      name: 'Partner Directory Lead',
      slug: 'partner-directory-lead',
      isCritical: false,
      permissions: ['club.view_overview', 'contacts.view', 'contacts.edit'],
    });
    await ClubPositionAssignment.create({
      clubId: clubA._id,
      membershipId: memOwner._id,
      positionId: contactsLeadPos._id,
      userId: ownerA._id,
      academicTermId: currentTerm._id,
      status: 'ACTIVE',
    });

    // Cross-club contact owner validation must fail
    const badOwnerRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/contacts/${noBackupContact._id}`)
      .set('Cookie', ownerCookie)
      .send({ ownerUserId: String(ownerB._id), backupUserId: String(backupA._id) });
    expect(badOwnerRes.status).toBe(400);

    // Valid same-club owner + backup reassignment removes NO_BACKUP alert
    const goodOwnerRes = await request(app)
      .put(`/api/v1/clubs/${clubA._id}/contacts/${noBackupContact._id}`)
      .set('Cookie', ownerCookie)
      .send({
        ownerUserId: String(officerA._id),
        backupUserId: String(backupA._id),
        linkedPositionId: String(vacantCritical._id),
      });
    expect(goodOwnerRes.status).toBe(200);
    expect(String(goodOwnerRes.body.data.contact.backupUserId._id)).toBe(String(backupA._id));

    const refreshedAlerts = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/alerts`)
      .set('Cookie', ownerCookie);
    expect(refreshedAlerts.status).toBe(200);
    expect(
      refreshedAlerts.body.data.alerts.some(
        (a) => a.category === 'BUS_FACTOR' && a.contactName === 'Single Point Catering'
      )
    ).toBe(false);

    // 3. Verify Security & Tenant Isolation
    // Plain member lacking continuity/report capabilities is denied
    const memberDenied = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/readiness`)
      .set('Cookie', memberCookie);
    expect(memberDenied.status).toBe(403);

    // Club B owner cannot inspect Club A continuity endpoints
    const crossClubRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/alerts`)
      .set('Cookie', otherClubCookie);
    expect(crossClubRes.status).toBe(403);

    // Campus Admin can view high-level alerts without operational contact emails AND cannot access /continuity/contacts
    const adminAlertsRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/alerts`)
      .set('Cookie', adminCookie);
    expect(adminAlertsRes.status).toBe(200);
    expect(JSON.stringify(adminAlertsRes.body)).not.toContain('catering@secret-vendor.com');
    expect(JSON.stringify(adminAlertsRes.body)).not.toContain('fund@alumni.org');

    const adminContactsDenied = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/continuity/contacts`)
      .set('Cookie', adminCookie);
    expect(adminContactsDenied.status).toBe(403);

    // Confirm no email leaks when contact-view denied; also clean vacant check passes cleanly
    expect(vacantCritical.isCritical).toBe(true);
  });
});
