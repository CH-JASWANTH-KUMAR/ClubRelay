import { z } from 'zod';
import {
  Event,
  EventTask,
  EventTemplate,
  EventRegistration,
  Approval,
  Notification,
  AuditLog,
} from '../models/index.js';
import {
  evaluateEventAudienceEligibility,
  getEventRegistrationSummary,
  notifyRegistrantsOfEventCancellation,
} from '../services/eventOperationsService.js';
import { resolveClubAccess, resolveClubActiveTerm } from '../services/rbacService.js';
import { markParentAttachmentsDeletePending } from '../services/attachmentCleanupService.js';
import { withSerializableTransaction } from '../services/membershipService.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';

const createEventSchema = z
  .object({
    title: z.string().min(3),
    description: z.string().optional(),
    eventType: z.enum(['WORKSHOP', 'HACKATHON', 'GUEST_LECTURE', 'MEETUP', 'COMPETITION', 'MIXER', 'OTHER']),
    startDate: z.string(),
    endDate: z.string(),
    venueName: z.string().optional(),
    venueCapacity: z.number().optional(),
    estimatedBudget: z.number().optional(),
    expectedAttendance: z.number().optional(),
    tags: z.array(z.string()).optional(),
    templateId: z.string().optional(),
  })
  .strict();

const updateEventSchema = z
  .object({
    title: z.string().min(3).optional(),
    description: z.string().optional(),
    eventType: z.enum(['WORKSHOP', 'HACKATHON', 'GUEST_LECTURE', 'MEETUP', 'COMPETITION', 'MIXER', 'OTHER']).optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    venueName: z.string().optional(),
    venueCapacity: z.number().optional(),
    estimatedBudget: z.number().optional(),
    expectedAttendance: z.number().optional(),
    tags: z.array(z.string()).optional(),
    status: z.enum(['DRAFT', 'PROPOSED', 'APPROVED', 'PLANNING', 'IN_PROGRESS', 'COMPLETED', 'ARCHIVED']).optional(),
  })
  .strict();

const retrospectiveSchema = z
  .object({
    actualAttendance: z.number().min(0),
    actualBudget: z.number().min(0),
    summary: z.string().min(5),
    whatWentWell: z.string(),
    whatCouldImprove: z.string(),
    keyMetrics: z.string().optional(),
    sponsorSatisfaction: z.string().optional(),
  })
  .strict();

export async function listClubEvents(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = {
      clubId: req.club._id,
    };

    if (req.query.status) {
      filter.status = req.query.status;
    }

    const [events, total] = await Promise.all([
      Event.find(filter)
        .populate('leadOrganizerId', 'fullName email avatarUrl')
        .populate('academicTermId', 'name')
        .sort({ startDate: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Event.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        events,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createEvent(req, res, next) {
  try {
    const data = createEventSchema.parse(req.body);
    const club = req.club;
    const clubCampusId = club.campusId || null;

    // Resolve club-authoritative active academic term (never shares campusId: null across orgs)
    const currentTerm = await resolveClubActiveTerm(club);
    if (!currentTerm) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_ACTIVE_ACADEMIC_TERM',
          message: 'No active academic term is configured for this organization.',
        },
      });
    }

    const event = await Event.create({
      campusId: clubCampusId,
      clubId: club._id,
      academicTermId: currentTerm._id,
      leadOrganizerId: req.user._id,
      title: data.title,
      description: data.description || '',
      eventType: data.eventType,
      status: 'DRAFT',
      startDate: new Date(data.startDate),
      endDate: new Date(data.endDate),
      venueName: data.venueName || '',
      venueCapacity: data.venueCapacity || 0,
      estimatedBudget: data.estimatedBudget || 0,
      expectedAttendance: data.expectedAttendance || 0,
      tags: data.tags || [],
    });

    // If template was selected, instantiate default tasks automatically!
    if (data.templateId) {
      const template = await EventTemplate.findById(data.templateId);
      if (template && template.defaultTasks?.length > 0) {
        const taskDocs = template.defaultTasks.map((t) => {
          const dueDate = new Date(event.startDate.getTime() - t.leadDaysBefore * 24 * 3600 * 1000);
          return {
            campusId: clubCampusId,
            clubId: club._id,
            eventId: event._id,
            title: t.title,
            description: t.description,
            priority: t.priority,
            status: 'TODO',
            dueDate,
          };
        });
        await EventTask.insertMany(taskDocs);
      }
    }

    await AuditLog.create({
      campusId: clubCampusId,
      clubId: club._id,
      actorId: req.user._id,
      action: 'EVENT_CREATED',
      targetType: 'Event',
      targetId: event._id,
      metadata: { title: event.title, eventType: event.eventType },
    });

    return res.status(201).json({
      success: true,
      data: { event },
    });
  } catch (err) {
    next(err);
  }
}

export async function getEvent(req, res, next) {
  try {
    const event = await Event.findById(req.params.eventId)
      .populate('leadOrganizerId', 'fullName email avatarUrl department')
      .populate('clubId', 'name code category facultyCoordinatorId campusId workspaceOwnerId activeTermId structureMode')
      .populate('academicTermId', 'name isCurrent')
      .populate('projectId', 'title status');

    if (!event || !event.clubId) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const club = event.clubId;
    const access = await resolveClubAccess(req.user, club, {
      allowCampusAdmin: true,
      allowAssignedFaculty: true,
    });

    const canViewAsClubMember = access.allowed && access.capabilities.has('events.view');
    let canViewAsAudience = false;

    if (!canViewAsClubMember && event.registrationConfig?.enabled) {
      const eligibility = await evaluateEventAudienceEligibility(req.user, event, club);
      const existingReg = await EventRegistration.exists({
        eventId: event._id,
        clubId: club._id,
        userId: req.user._id,
      });
      if (eligibility.eligible || Boolean(existingReg)) {
        canViewAsAudience = true;
      }
    }

    if (!canViewAsClubMember && !canViewAsAudience) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Access denied: You are not authorized to view this event.',
        },
      });
    }

    const [tasks, approvals, registrationSummary, myRegistration] = await Promise.all([
      canViewAsClubMember
        ? EventTask.find({ eventId: event._id })
            .populate('assigneeId', 'fullName email avatarUrl')
            .sort({ dueDate: 1 })
        : Promise.resolve([]),
      canViewAsClubMember
        ? Approval.find({ eventId: event._id })
            .populate('reviewerId', 'fullName email avatarUrl')
            .sort({ decidedAt: -1 })
        : Promise.resolve([]),
      getEventRegistrationSummary(event),
      EventRegistration.findOne({
        eventId: event._id,
        clubId: club._id,
        userId: req.user._id,
        isActiveRegistration: true,
      })
        .select('-ticketDigest')
        .lean(),
    ]);

    return res.json({
      success: true,
      data: {
        event,
        tasks,
        approvals,
        registrationSummary,
        myRegistration: myRegistration || null,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateEvent(req, res, next) {
  try {
    const data = updateEventSchema.parse(req.body);

    const event = await Event.findById(req.params.eventId);

    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId, { allowCampusAdmin: false });
    if (!access.allowed) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_EVENT_UPDATE',
          message: 'Access denied: You are not an active member of this organization.',
        },
      });
    }

    const isLeadOrganizer =
      access.isActiveMember && event.leadOrganizerId?.toString() === req.user._id.toString();
    const canEditEvents = access.capabilities.has('events.edit');

    if (!isLeadOrganizer && !canEditEvents) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_EVENT_UPDATE',
          message: 'Requires explicit events.edit capability or event lead organizer role.',
        },
      });
    }

    // Retrospective and Completed/Archived protections
    if ((event.status === 'COMPLETED' || event.status === 'ARCHIVED') && !data.status) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EVENT_LOCKED',
          message: `Cannot edit details of an event in '${event.status}' state. Completed events are immutable.`,
        },
      });
    }

    const previousStatus = event.status;
    // State Transition System
    if (data.status && data.status !== event.status) {
      const current = event.status;
      const target = data.status;

      let allowed = false;

      if (current === 'APPROVED' && target === 'PLANNING') {
        allowed = true; // Board advances approved event into active planning
      } else if (current === 'PLANNING' && target === 'IN_PROGRESS') {
        allowed = true; // Board starts event execution
      } else if (target === 'ARCHIVED' && canEditEvents && current !== 'COMPLETED') {
        allowed = true; // Cancellation or administrative archive
      } else if (target === 'COMPLETED') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_COMPLETION_FLOW',
            message: 'Events cannot be marked as COMPLETED directly. You must record an Event Retrospective to finalize completion.',
          },
        });
      } else if (target === 'PROPOSED') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_SUBMISSION_FLOW',
            message: 'To submit an event for proposal, use the formal proposal submission endpoint (/events/:eventId/submit).',
          },
        });
      } else if (target === 'APPROVED') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_APPROVAL_FLOW',
            message: 'Events cannot be self-approved. Approval must be granted by the assigned faculty coordinator.',
          },
        });
      }

      if (!allowed) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_STATE_TRANSITION',
            message: `Illegal transition from '${current}' to '${target}'. Event lifecycle rules: Draft → Proposed → Approved → Planning → In Progress → Completed.`,
          },
        });
      }

      event.status = target;
    }

    // Apply allowed scalar metadata updates
    if (data.title !== undefined) event.title = data.title;
    if (data.description !== undefined) event.description = data.description;
    if (data.eventType !== undefined) event.eventType = data.eventType;
    if (data.startDate !== undefined) event.startDate = new Date(data.startDate);
    if (data.endDate !== undefined) event.endDate = new Date(data.endDate);
    if (data.venueName !== undefined) event.venueName = data.venueName;
    if (data.venueCapacity !== undefined) event.venueCapacity = data.venueCapacity;
    if (data.estimatedBudget !== undefined) event.estimatedBudget = data.estimatedBudget;
    if (data.expectedAttendance !== undefined) event.expectedAttendance = data.expectedAttendance;
    if (data.tags !== undefined) event.tags = data.tags;

    await event.save();

    if (previousStatus !== 'ARCHIVED' && event.status === 'ARCHIVED') {
      try {
        await notifyRegistrantsOfEventCancellation(event);
      } catch (commErr) {
        console.error('[Event Cancellation Comms] Non-fatal dispatch error:', commErr);
      }
    }

    const clubCampusId = access.club?.campusId || null;
    await AuditLog.create({
      campusId: clubCampusId,
      clubId: event.clubId,
      actorId: req.user._id,
      action: 'EVENT_UPDATED',
      targetType: 'Event',
      targetId: event._id,
      metadata: { status: event.status, title: event.title },
    });

    const populated = await Event.findById(event._id)
      .populate('leadOrganizerId', 'fullName email avatarUrl')
      .populate('clubId', 'name code facultyCoordinatorId');

    return res.json({
      success: true,
      data: { event: populated },
    });
  } catch (err) {
    next(err);
  }
}

export async function submitProposal(req, res, next) {
  try {
    const event = await Event.findById(req.params.eventId).populate('clubId');

    if (!event || !event.clubId) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId._id || event.clubId, {
      allowCampusAdmin: false,
    });
    const isLeadOrganizer =
      access.isActiveMember && event.leadOrganizerId?.toString() === req.user._id.toString();
    const canSubmit =
      access.allowed &&
      (isLeadOrganizer ||
        access.capabilities.has('events.submit_for_approval') ||
        access.capabilities.has('events.edit'));

    if (!canSubmit) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_PROPOSAL_SUBMIT',
          message: 'Requires events.submit_for_approval or events.edit capability, or event lead organizer role.',
        },
      });
    }

    // Only DRAFT events can be proposed
    if (event.status !== 'DRAFT') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_EVENT_STATE',
          message: `Cannot submit proposal: Event is already in '${event.status}' state. Only 'DRAFT' events can be submitted for review.`,
        },
      });
    }

    // Find faculty coordinator
    const facultyId = event.clubId.facultyCoordinatorId;
    const clubCampusId = event.clubId.campusId || null;

    const notes =
      typeof req.body?.submissionNotes === 'string' && req.body.submissionNotes.trim()
        ? req.body.submissionNotes.trim()
        : 'Event submitted for formal faculty review.';

    const approval = await Approval.create({
      campusId: clubCampusId,
      clubId: event.clubId._id,
      eventId: event._id,
      reviewerId: facultyId || null,
      decision: 'PENDING',
      comments: notes,
      revisionNumber: 1,
    });

    event.status = 'PROPOSED';
    await event.save();

    if (facultyId) {
      await Notification.create({
        campusId: clubCampusId,
        userId: facultyId,
        title: 'New Event Proposal Submitted',
        message: `${event.clubId.name} submitted "${event.title}" for review.`,
        type: 'APPROVAL',
        link: `/faculty/approvals`,
      });
    }

    await AuditLog.create({
      campusId: clubCampusId,
      clubId: event.clubId._id,
      actorId: req.user._id,
      action: 'PROPOSAL_SUBMITTED',
      targetType: 'Event',
      targetId: event._id,
    });

    return res.json({
      success: true,
      data: { event, approval },
      message: 'Proposal successfully submitted to faculty advisor.',
    });
  } catch (err) {
    next(err);
  }
}

export async function saveRetrospective(req, res, next) {
  try {
    const data = retrospectiveSchema.parse(req.body);

    const event = await Event.findById(req.params.eventId);

    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId, { allowCampusAdmin: false });
    const isLeadOrganizer =
      access.isActiveMember && event.leadOrganizerId?.toString() === req.user._id.toString();
    const canEditEvents = access.allowed && access.capabilities.has('events.edit');

    if (!access.allowed || (!isLeadOrganizer && !canEditEvents)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_RETROSPECTIVE',
          message: 'Requires events.edit capability or event lead organizer role to record retrospectives.',
        },
      });
    }

    // State machine check: Must be IN_PROGRESS (first time) or COMPLETED (editing retrospective)
    if (event.status !== 'IN_PROGRESS' && event.status !== 'COMPLETED') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_EVENT_STATE',
          message: `Cannot save retrospective for event in '${event.status}' state. Retrospectives can only be recorded when the event is 'IN_PROGRESS' or 'COMPLETED'.`,
        },
      });
    }

    event.actualAttendance = data.actualAttendance;
    event.actualBudget = data.actualBudget;
    event.status = 'COMPLETED';
    event.retrospective = {
      summary: data.summary,
      whatWentWell: data.whatWentWell,
      whatCouldImprove: data.whatCouldImprove,
      keyMetrics: data.keyMetrics || '',
      sponsorSatisfaction: data.sponsorSatisfaction || '',
      completedAt: event.retrospective?.completedAt || new Date(),
    };

    await event.save();

    await AuditLog.create({
      campusId: access.club?.campusId || null,
      clubId: event.clubId,
      actorId: req.user._id,
      action: 'EVENT_COMPLETED_RETROSPECTIVE',
      targetType: 'Event',
      targetId: event._id,
      metadata: { actualAttendance: event.actualAttendance, actualBudget: event.actualBudget },
    });

    return res.json({
      success: true,
      data: { event },
      message: 'Event retrospective saved successfully. Event marked as completed.',
    });
  } catch (err) {
    next(err);
  }
}

export async function listEventTemplates(req, res, next) {
  try {
    const templates = await EventTemplate.find().sort({ name: 1 });
    return res.json({
      success: true,
      data: { templates },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteEvent(req, res, next) {
  try {
    const event = await Event.findById(req.params.eventId);
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in your workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId, { allowCampusAdmin: false });
    if (!access.allowed || !access.capabilities.has('events.delete')) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_EVENT_DELETE',
          message: 'Requires explicit events.delete capability inside this organization.',
        },
      });
    }

    if (event.status !== 'DRAFT') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EVENT_NOT_DRAFT',
          message: 'Only DRAFT events may be permanently deleted.',
        },
      });
    }

    await withSerializableTransaction(async (session) => {
      await markParentAttachmentsDeletePending({
        clubId: event.clubId,
        parentType: 'EVENT',
        parentId: event._id,
        deletedById: req.user._id,
        session,
      });
      await EventTask.deleteMany({ eventId: event._id, clubId: event.clubId }, { session });
      await Event.deleteOne({ _id: event._id, clubId: event.clubId }, { session });
      await AuditLog.create(
        [
          {
            campusId: access.club?.campusId || null,
            clubId: event.clubId,
            actorId: req.user._id,
            action: 'EVENT_DELETED',
            targetType: 'Event',
            targetId: event._id,
            metadata: { title: event.title },
          },
        ],
        { session }
      );
    });

    return res.json({
      success: true,
      message: 'Draft event removed and linked attachments scheduled for storage cleanup.',
    });
  } catch (err) {
    next(err);
  }
}
