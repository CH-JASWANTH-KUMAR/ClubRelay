import { Event, Club, Membership, ClubMembership, Handover, Contact, KnowledgeItem } from '../models/index.js';
import { resolveClubActiveTerm } from '../services/rbacService.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';

export async function getAnnualReport(req, res, next) {
  try {
    const clubId = req.club._id;
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50 });

    const club = await Club.findById(clubId)
      .populate('facultyCoordinatorId', 'fullName email department')
      .populate('activeTermId', 'name startDate endDate isCurrent');

    if (!club) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Club not found.' },
      });
    }

    const [allEvents, legacyMembers, customMembers, contacts, knowledgeCount, handovers, activeTerm] =
      await Promise.all([
        Event.find({ clubId }).sort({ startDate: 1, _id: 1 }),
        Membership.find({ clubId, status: 'ACTIVE' }).populate('userId', 'fullName email'),
        ClubMembership.find({ clubId, status: 'ACTIVE' }).populate('userId', 'fullName email'),
        Contact.find({ clubId }),
        KnowledgeItem.countDocuments({ clubId, isArchived: false }),
        Handover.find({ clubId }).sort({ createdAt: -1, _id: -1 }),
        resolveClubActiveTerm(club),
      ]);

    // Combine custom and legacy active members deduplicated by userId
    const memberByUser = new Map();
    for (const m of customMembers) {
      if (m.userId?._id) memberByUser.set(m.userId._id.toString(), m);
    }
    for (const lm of legacyMembers) {
      if (lm.userId?._id && !memberByUser.has(lm.userId._id.toString())) {
        memberByUser.set(lm.userId._id.toString(), lm);
      }
    }
    const members = Array.from(memberByUser.values());

    // Compute metrics over the full club dataset, then paginate the events register slice
    const completedEvents = allEvents.filter((e) => e.status === 'COMPLETED');
    const totalAttendees = completedEvents.reduce((acc, curr) => acc + (curr.actualAttendance || 0), 0);
    const totalAllocatedBudget = allEvents.reduce((acc, curr) => acc + (curr.estimatedBudget || 0), 0);
    const totalActualBudget = completedEvents.reduce((acc, curr) => acc + (curr.actualBudget || 0), 0);

    const events = allEvents.slice(skip, skip + limit);
    const pagination = buildPaginationMeta({ page, limit, total: allEvents.length });

    const latestHandover = handovers[0] || null;
    const resolvedTerm = activeTerm || (club.activeTermId?.name ? club.activeTermId : null);

    return res.json({
      success: true,
      data: {
        club,
        academicYear: resolvedTerm?.name || null,
        academicTerm: resolvedTerm
          ? {
              _id: resolvedTerm._id,
              name: resolvedTerm.name,
              startDate: resolvedTerm.startDate || null,
              endDate: resolvedTerm.endDate || null,
            }
          : null,
        summary: {
          totalEventsPlanned: allEvents.length,
          eventsCompleted: completedEvents.length,
          totalAttendeesReached: totalAttendees,
          totalAllocatedBudget,
          totalActualBudget,
          activeRosterCount: members.length,
          sponsorVendorContactsCount: contacts.length,
          preservedKnowledgeDocsCount: knowledgeCount,
          handoverCompletionPercentage: latestHandover ? latestHandover.completionPercentage : 0,
          handoverStatus: latestHandover ? latestHandover.status : 'NOT_INITIATED',
        },
        events,
        pagination,
        members,
        contacts,
        latestHandover,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function exportCsv(req, res, next) {
  try {
    const clubId = req.club._id;

    const events = await Event.find({ clubId }).sort({ startDate: 1 });

    const headers = [
      'Event Title',
      'Event Type',
      'Status',
      'Start Date',
      'End Date',
      'Venue',
      'Expected Attendance',
      'Actual Attendance',
      'Estimated Budget ($)',
      'Actual Budget ($)',
    ];

    const rows = events.map((e) => [
      `"${e.title.replace(/"/g, '""')}"`,
      e.eventType,
      e.status,
      e.startDate.toISOString().split('T')[0],
      e.endDate.toISOString().split('T')[0],
      `"${(e.venueName || '').replace(/"/g, '""')}"`,
      e.expectedAttendance || 0,
      e.actualAttendance || 0,
      e.estimatedBudget || 0,
      e.actualBudget || 0,
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="clubrelay-annual-report-${clubId}.csv"`);
    return res.send(csvContent);
  } catch (err) {
    next(err);
  }
}
