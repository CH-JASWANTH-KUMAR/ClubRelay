import mongoose from 'mongoose';
import { z } from 'zod';
import { Event, EventRegistration } from '../models/index.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';
import {
  resolveEventOrganizerAccess,
  evaluateEventAudienceEligibility,
  getEventRegistrationSummary,
  updateEventRegistrationConfig,
  registerUserForEvent,
  cancelAttendeeRegistration,
  issueAttendeeTicket,
  promoteWaitlistedByOrganizer,
  markOrganizerAttendance,
  checkInAttendeeByTicket,
  getOrganizerEventRoster,
  generateEventReportCsv,
} from '../services/eventOperationsService.js';

const configSchema = z
  .object({
    enabled: z.boolean().optional(),
    capacity: z.union([z.number().int().min(0).max(100000), z.null()]).optional(),
    waitlistEnabled: z.boolean().optional(),
    allowCancellation: z.boolean().optional(),
    audiencePolicy: z.enum(['CLUB_MEMBERS', 'CAMPUS_MEMBERS', 'PUBLIC']).optional(),
    registrationOpensAt: z.union([z.string().datetime(), z.null()]).optional(),
    registrationClosesAt: z.union([z.string().datetime(), z.null()]).optional(),
  })
  .strict();

const cancelSchema = z
  .object({
    reason: z.string().max(300).optional(),
  })
  .strict();

const attendanceSchema = z
  .object({
    status: z.enum(['ATTENDED', 'NO_SHOW', 'CONFIRMED']),
    notes: z.string().max(300).optional(),
  })
  .strict();

const ticketCheckInSchema = z
  .object({
    ticketCode: z.string().trim().min(6).max(128),
  })
  .strict();

function isValidObjectId(id) {
  return Boolean(id && mongoose.Types.ObjectId.isValid(id));
}

function sendValidationError(res, zodError) {
  return res.status(422).json({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message: zodError.errors?.[0]?.message || 'Validation failed for request payload.',
      details: (zodError.errors || []).map((e) => ({
        path: e.path.join('.'),
        message: e.message,
      })),
    },
  });
}

async function loadEventAndClub(eventId) {
  if (!isValidObjectId(eventId)) return null;
  const event = await Event.findById(eventId).populate(
    'clubId',
    'name code campusId status visibility facultyCoordinatorId workspaceOwnerId structureMode activeTermId'
  );
  if (!event || !event.clubId) return null;
  return event;
}

/**
 * GET /api/v1/registrations/my
 * Paginated list of the current user's upcoming or past event registrations across authorized events.
 */
export async function listMyRegistrations(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const timeframe = String(req.query.timeframe || 'ALL').toUpperCase();
    const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : 'ALL';

    const match = { userId: req.user._id };
    if (statusFilter !== 'ALL') {
      match.status = statusFilter;
    }

    const now = new Date();
    const rawRows = await EventRegistration.find(match)
      .populate({
        path: 'eventId',
        select: 'title eventType status startDate endDate venueName clubId registrationConfig',
        populate: { path: 'clubId', select: 'name code category' },
      })
      .select('-ticketDigest')
      .sort({ registeredAt: -1, _id: -1 })
      .lean();

    const filtered = rawRows.filter((row) => {
      if (!row.eventId) return false;
      const endTs = row.eventId.endDate ? new Date(row.eventId.endDate) : null;
      const startTs = row.eventId.startDate ? new Date(row.eventId.startDate) : null;
      const compareDate = endTs || startTs;
      const isArchived = row.eventId.status === 'ARCHIVED' || row.eventId.status === 'COMPLETED';
      if (timeframe === 'UPCOMING') {
        return !isArchived && (!compareDate || compareDate >= now);
      }
      if (timeframe === 'PAST') {
        return isArchived || (compareDate && compareDate < now);
      }
      return true;
    });

    const total = filtered.length;
    const paged = filtered.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        registrations: paged,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/registration-config
 */
export async function getRegistrationConfig(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const [{ isOrganizer, isReadOnlyOversight }, existingReg] = await Promise.all([
      resolveEventOrganizerAccess(req.user, event, {
        allowCampusAdmin: true,
        allowAssignedFaculty: true,
      }),
      EventRegistration.findOne({
        eventId: event._id,
        clubId: event.clubId._id,
        userId: req.user._id,
        isActiveRegistration: true,
      })
        .select('-ticketDigest')
        .lean(),
    ]);

    const eligibility = await evaluateEventAudienceEligibility(req.user, event, event.clubId);

    if (!isOrganizer && !isReadOnlyOversight && !existingReg && !eligibility.eligible && !eligibility.isMember) {
      // Allow members even before window opens/closed, reject unrelated outsiders when audience disallows
      if (eligibility.code === 'AUDIENCE_RESTRICTED' || eligibility.code === 'CLUB_NOT_ACTIVE') {
        return res.status(403).json({
          success: false,
          error: { code: eligibility.code, message: eligibility.message },
        });
      }
    }

    const summary = await getEventRegistrationSummary(event);

    return res.json({
      success: true,
      data: {
        registrationConfig: event.registrationConfig || {},
        summary,
        myRegistration: existingReg || null,
        eligibility: {
          eligible: Boolean(eligibility.eligible),
          reasonCode: eligibility.code || null,
          reasonMessage: eligibility.message || null,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/v1/events/:eventId/registration-config
 */
export async function putRegistrationConfig(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendValidationError(res, parsed.error);
    }

    const result = await updateEventRegistrationConfig({
      eventId: req.params.eventId,
      actorUser: req.user,
      configInput: parsed.data,
    });

    return res.json({
      success: true,
      data: {
        registrationConfig: result.event.registrationConfig,
        summary: result.summary,
        promotedCount: result.promotedRegistrations.length,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/register
 */
export async function postEventRegister(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const result = await registerUserForEvent({
      eventId: req.params.eventId,
      user: req.user,
    });

    return res.status(201).json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/my-registration
 */
export async function getMyEventRegistration(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const [activeRegistration, latestRegistration] = await Promise.all([
      EventRegistration.findOne({
        eventId: event._id,
        clubId: event.clubId._id,
        userId: req.user._id,
        isActiveRegistration: true,
      })
        .select('-ticketDigest')
        .lean(),
      EventRegistration.findOne({
        eventId: event._id,
        clubId: event.clubId._id,
        userId: req.user._id,
      })
        .sort({ createdAt: -1 })
        .select('-ticketDigest')
        .lean(),
    ]);

    let fifoPosition = null;
    if (activeRegistration?.status === 'WAITLISTED') {
      fifoPosition = await EventRegistration.countDocuments({
        eventId: event._id,
        clubId: event.clubId._id,
        status: 'WAITLISTED',
        isActiveRegistration: true,
        $or: [
          { waitlistEnteredAt: { $lt: activeRegistration.waitlistEnteredAt } },
          {
            waitlistEnteredAt: activeRegistration.waitlistEnteredAt,
            _id: { $lte: activeRegistration._id },
          },
        ],
      });
    }

    return res.json({
      success: true,
      data: {
        registration: activeRegistration || latestRegistration || null,
        hasTicket: Boolean(activeRegistration?.ticketIssuedAt && activeRegistration?.status === 'CONFIRMED'),
        fifoPosition,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/my-registration/ticket
 */
export async function postIssueMyTicket(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const result = await issueAttendeeTicket({
      eventId: req.params.eventId,
      user: req.user,
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/my-registration/cancel
 */
export async function postCancelMyRegistration(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const parsed = cancelSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return sendValidationError(res, parsed.error);
    }

    const result = await cancelAttendeeRegistration({
      eventId: req.params.eventId,
      user: req.user,
      reason: parsed.data.reason || '',
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/registrations
 */
export async function getEventRoster(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(req.user, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Requires event organizer permissions to inspect registrant PII.',
        },
      });
    }

    const data = await getOrganizerEventRoster({ event, query: req.query });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/waitlist
 */
export async function getEventWaitlist(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(req.user, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Requires event organizer permissions to inspect the waitlist queue.',
        },
      });
    }

    const data = await getOrganizerEventRoster({
      event,
      query: { ...req.query, status: 'WAITLISTED' },
    });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/registrations/:registrationId/promote
 */
export async function postPromoteWaitlistEntry(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId) || !isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Event or registration record not found.' },
      });
    }

    const result = await promoteWaitlistedByOrganizer({
      eventId: req.params.eventId,
      registrationId: req.params.registrationId,
      actorUser: req.user,
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/registrations/:registrationId/attendance
 */
export async function postMarkAttendance(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId) || !isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Event or registration record not found.' },
      });
    }

    const parsed = attendanceSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendValidationError(res, parsed.error);
    }

    const result = await markOrganizerAttendance({
      eventId: req.params.eventId,
      registrationId: req.params.registrationId,
      actorUser: req.user,
      targetStatus: parsed.data.status,
      notes: parsed.data.notes || '',
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/events/:eventId/check-in-ticket
 */
export async function postCheckInTicket(req, res, next) {
  try {
    if (!isValidObjectId(req.params.eventId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const parsed = ticketCheckInSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendValidationError(res, parsed.error);
    }

    const result = await checkInAttendeeByTicket({
      eventId: req.params.eventId,
      actorUser: req.user,
      ticketCode: parsed.data.ticketCode,
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/report
 * Returns aggregate operational metrics. Organizers & read-only oversight (assigned faculty / campus admin) may inspect aggregate metrics without PII.
 */
export async function getEventReport(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const { isOrganizer, isReadOnlyOversight } = await resolveEventOrganizerAccess(req.user, event, {
      allowCampusAdmin: true,
      allowAssignedFaculty: true,
    });

    if (!isOrganizer && !isReadOnlyOversight) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Requires event organizer or oversight permission to view event operational reports.',
        },
      });
    }

    const summary = await getEventRegistrationSummary(event);
    return res.json({
      success: true,
      data: {
        eventId: event._id,
        title: event.title,
        status: event.status,
        canExportCsv: isOrganizer,
        summary,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/events/:eventId/report/export
 * Formula-safe CSV export containing attendee PII — restricted strictly to active event organizers.
 */
export async function exportEventReportCsv(req, res, next) {
  try {
    const event = await loadEventAndClub(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(req.user, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Requires active event organizer permission to export attendee PII.',
        },
      });
    }

    const csv = await generateEventReportCsv({ event, actorUser: req.user });
    const safeSlug = String(event.title || 'event')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeSlug || 'event'}-attendance-report.csv"`
    );
    return res.status(200).send(csv);
  } catch (err) {
    next(err);
  }
}
