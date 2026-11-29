import mongoose from 'mongoose';
import { z } from 'zod';
import {
  AuditLog,
  ClubDepartment,
  Decision,
  Meeting,
  MeetingParticipant,
  Project,
  ProjectTask,
} from '../models/index.js';
import { MEETING_STATUS_VALUES, MEETING_TYPE_VALUES } from '../models/Meeting.js';
import { PARTICIPANT_ATTENDANCE_VALUES } from '../models/MeetingParticipant.js';
import {
  createOperationalTask,
  dispatchOperationalComms,
  ensureValidId,
  isActiveClubMemberOrAdvisor,
  makeHttpError,
  MEETING_TRANSITIONS,
  resolveMeetingVisibility,
  toIdStr,
  validateClubTermRef,
} from '../services/projectMeetingService.js';
import { withSerializableTransaction } from '../services/membershipService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const agendaItemInputSchema = z
  .object({
    _id: z.string().optional(),
    title: z.string().trim().min(2).max(160),
    description: z.string().max(1500).optional(),
    presenterId: z.string().nullable().optional(),
    sortOrder: z.number().int().min(0).max(200).optional(),
    completed: z.boolean().optional(),
    outcome: z.string().max(1500).optional(),
  })
  .strict();

const createMeetingSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    purpose: z.string().max(500).optional(),
    description: z.string().max(4000).optional(),
    meetingType: z.enum(MEETING_TYPE_VALUES).optional(),
    visibility: z.enum(['CLUB_MEMBERS', 'PRIVATE']).optional(),
    academicTermId: z.string().optional(),
    projectId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    timezone: z.string().trim().min(2).max(64).optional(),
    location: z.string().max(250).optional(),
    meetingUrl: z.string().max(500).optional(),
    participantUserIds: z.array(z.string()).max(100).optional(),
    agendaItems: z.array(agendaItemInputSchema).max(50).optional(),
  })
  .strict();

const updateMeetingSchema = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    purpose: z.string().max(500).optional(),
    description: z.string().max(4000).optional(),
    meetingType: z.enum(MEETING_TYPE_VALUES).optional(),
    visibility: z.enum(['CLUB_MEMBERS', 'PRIVATE']).optional(),
    projectId: z.string().nullable().optional(),
    scheduledStart: z.string().datetime().optional(),
    scheduledEnd: z.string().datetime().optional(),
    timezone: z.string().trim().min(2).max(64).optional(),
    location: z.string().max(250).optional(),
    meetingUrl: z.string().max(500).optional(),
    status: z.enum(MEETING_STATUS_VALUES).optional(),
    cancellationReason: z.string().max(400).optional(),
  })
  .strict();

const addParticipantSchema = z
  .object({
    userId: z.string(),
    roleLabel: z.string().trim().max(80).optional(),
  })
  .strict();

const markAttendanceSchema = z
  .object({
    attendanceStatus: z.enum(PARTICIPANT_ATTENDANCE_VALUES),
    notes: z.string().max(300).optional(),
  })
  .strict();

const agendaReplaceSchema = z
  .object({
    agendaItems: z.array(agendaItemInputSchema).max(100),
  })
  .strict();

const minutesSchema = z
  .object({
    minutesSummary: z.string().max(8000).optional(),
    discussionNotes: z.string().max(20000).optional(),
    finalize: z.boolean().optional(),
    isAmendment: z.boolean().optional(),
    amendmentReason: z.string().trim().max(500).optional(),
  })
  .strict();

const followUpActionSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().max(3000).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    dueDate: z.string().nullable().optional(),
    projectId: z.string().nullable().optional(),
    linkedDecisionId: z.string().nullable().optional(),
    assigneeId: z.string().nullable().optional(),
    positionId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  })
  .strict();

function assertScheduleValid(startDate, endDate) {
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
    throw makeHttpError(
      422,
      'INVALID_MEETING_SCHEDULE',
      'Meeting scheduledEnd must be a valid timestamp strictly after scheduledStart.'
    );
  }
}

export async function listMeetings(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 15, maxLimit: 100 });
    const filter = { clubId: req.club._id };

    if (req.query.status && req.query.status !== 'ALL') {
      filter.status = String(req.query.status).toUpperCase();
    }
    if (req.query.meetingType && req.query.meetingType !== 'ALL') {
      filter.meetingType = String(req.query.meetingType).toUpperCase();
    }
    if (req.query.projectId && mongoose.Types.ObjectId.isValid(req.query.projectId)) {
      filter.projectId = req.query.projectId;
    }
    if (req.query.academicTermId && mongoose.Types.ObjectId.isValid(req.query.academicTermId)) {
      filter.academicTermId = req.query.academicTermId;
    }

    const search = String(req.query.search || '').trim();
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.title = new RegExp(escaped, 'i');
    }

    const timeframe = String(req.query.timeframe || 'ALL').toUpperCase();
    const now = new Date();
    if (timeframe === 'UPCOMING') {
      filter.status = { $in: ['SCHEDULED', 'IN_PROGRESS'] };
      filter.scheduledEnd = { $gte: now };
    } else if (timeframe === 'PAST') {
      filter.$or = [
        { status: { $in: ['COMPLETED', 'CANCELLED'] } },
        { scheduledEnd: { $lt: now } },
      ];
    }

    const [allMatched, participations] = await Promise.all([
      Meeting.find(filter)
        .populate('organizerId', 'fullName email avatarUrl')
        .populate('projectId', 'title status')
        .populate('academicTermId', 'name isCurrent')
        .sort(timeframe === 'UPCOMING' ? { scheduledStart: 1 } : { scheduledStart: -1 })
        .lean(),
      MeetingParticipant.find({ clubId: req.club._id, userId: req.user._id })
        .select('meetingId')
        .lean(),
    ]);

    const myMeetingIds = new Set(participations.map((p) => toIdStr(p.meetingId)));
    const accessWithUser = { ...req.clubAccess, userId: req.user._id };

    const visibleMeetings = [];
    for (const mtg of allMatched) {
      const pSet = myMeetingIds.has(toIdStr(mtg._id)) ? new Set([toIdStr(req.user._id)]) : null;
      if (await resolveMeetingVisibility(accessWithUser, mtg, pSet)) {
        visibleMeetings.push(mtg);
      }
    }

    const total = visibleMeetings.length;
    const paged = visibleMeetings.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        meetings: paged,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createMeeting(req, res, next) {
  try {
    const data = createMeetingSchema.parse(req.body);
    assertScheduleValid(data.scheduledStart, data.scheduledEnd);

    let term = await validateClubTermRef(req.club, data.academicTermId);
    let linkedProjectId = null;

    if (data.projectId) {
      ensureValidId(data.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
      const project = await Project.findOne({ _id: data.projectId, clubId: req.club._id }).lean();
      if (!project) {
        throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Linked project not found in this club.');
      }
      if (
        data.academicTermId &&
        toIdStr(project.academicTermId) !== toIdStr(term._id)
      ) {
        throw makeHttpError(
          400,
          'PROJECT_TERM_MISMATCH',
          'Meeting academic term must match the linked project term.'
        );
      }
      linkedProjectId = project._id;
      term = await validateClubTermRef(req.club, toIdStr(project.academicTermId));
    }

    let departmentId = null;
    if (data.departmentId) {
      ensureValidId(data.departmentId, 'INVALID_DEPARTMENT', 'Department ID is invalid.');
      const dept = await ClubDepartment.findOne({
        _id: data.departmentId,
        clubId: req.club._id,
        isActive: true,
      })
        .select('_id')
        .lean();
      if (!dept) {
        throw makeHttpError(400, 'INVALID_DEPARTMENT', 'Department not found in this organization.');
      }
      departmentId = dept._id;
    }

    const uniqueUserIds = Array.from(
      new Set([toIdStr(req.user._id), ...(data.participantUserIds || []).map((id) => String(id))])
    );
    const verifiedParticipants = [];
    for (const uid of uniqueUserIds) {
      const check = await isActiveClubMemberOrAdvisor(req.club, uid, {
        allowAssignedFaculty: true,
      });
      if (!check.valid) {
        throw makeHttpError(
          400,
          'INVALID_PARTICIPANT',
          'Every initial meeting participant must be an active member or assigned faculty advisor of this club.'
        );
      }
      verifiedParticipants.push(check.user);
    }

    const sanitizedAgenda = [];
    for (let i = 0; i < (data.agendaItems || []).length; i++) {
      const item = data.agendaItems[i];
      let presenterId = null;
      if (item.presenterId) {
        const pCheck = await isActiveClubMemberOrAdvisor(req.club, item.presenterId, {
          allowAssignedFaculty: true,
        });
        if (!pCheck.valid) {
          throw makeHttpError(400, 'INVALID_PRESENTER', 'Agenda presenter must belong to this club.');
        }
        presenterId = pCheck.user._id;
      }
      sanitizedAgenda.push({
        title: item.title,
        description: item.description || '',
        presenterId,
        sortOrder: item.sortOrder ?? i,
        completed: Boolean(item.completed),
        outcome: item.outcome || '',
      });
    }

    const created = await withSerializableTransaction(async (session) => {
      const [meeting] = await Meeting.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            academicTermId: term._id,
            projectId: linkedProjectId,
            departmentId,
            organizerId: req.user._id,
            title: data.title,
            purpose: data.purpose || '',
            description: data.description || '',
            meetingType: data.meetingType || 'GENERAL',
            visibility: data.visibility || 'CLUB_MEMBERS',
            scheduledStart: new Date(data.scheduledStart),
            scheduledEnd: new Date(data.scheduledEnd),
            timezone: data.timezone || 'UTC',
            location: data.location || '',
            meetingUrl: data.meetingUrl || '',
            status: 'SCHEDULED',
            agendaItems: sanitizedAgenda,
            minutesStatus: 'DRAFT',
            createdById: req.user._id,
            updatedById: req.user._id,
          },
        ],
        { session }
      );

      await MeetingParticipant.insertMany(
        verifiedParticipants.map((u) => ({
          campusId: req.club.campusId || null,
          clubId: req.club._id,
          meetingId: meeting._id,
          userId: u._id,
          roleLabel: toIdStr(u._id) === toIdStr(req.user._id) ? 'Organizer' : 'Participant',
          attendanceStatus: 'INVITED',
          addedById: req.user._id,
        })),
        { session }
      );

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'MEETING_SCHEDULED',
            targetType: 'Meeting',
            targetId: meeting._id,
            metadata: {
              title: meeting.title,
              visibility: meeting.visibility,
              projectId: toIdStr(linkedProjectId),
            },
          },
        ],
        { session }
      );

      return meeting;
    });

    // Notify invited participants (excluding creator) safely outside transaction
    for (const participant of verifiedParticipants) {
      if (toIdStr(participant._id) === toIdStr(req.user._id)) continue;
      await dispatchOperationalComms({
        club: req.club,
        user: participant,
        notificationTitle: `Meeting Invitation: ${created.title}`,
        notificationMessage: `You were invited to "${created.title}" in ${req.club.name}.`,
        notificationType: 'MEETING',
        relativePath: `/clubs/${req.club._id}/meetings/${created._id}`,
        dedupeKey: `mtg_invite:${created._id}:${toIdStr(participant._id)}`,
        emailTemplate: 'MEETING_INVITATION',
        itemTitle: created.title,
        scheduleDate: created.scheduledStart,
      });
    }

    const populated = await Meeting.findById(created._id)
      .populate('organizerId', 'fullName email avatarUrl')
      .populate('projectId', 'title status')
      .populate('academicTermId', 'name isCurrent')
      .lean();

    return res.status(201).json({ success: true, data: { meeting: populated } });
  } catch (err) {
    next(err);
  }
}

export async function getMeetingDetail(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id })
      .populate('organizerId', 'fullName email avatarUrl')
      .populate('projectId', 'title status')
      .populate('academicTermId', 'name isCurrent')
      .populate('minutesFinalizedById', 'fullName')
      .populate('minutesLastEditedById', 'fullName')
      .populate('minutesRevisions.editedById', 'fullName')
      .populate('agendaItems.presenterId', 'fullName')
      .lean();

    if (!meeting) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEETING_NOT_FOUND', message: 'Meeting not found in this organization.' },
      });
    }

    const accessWithUser = { ...req.clubAccess, userId: req.user._id };
    const allowed = await resolveMeetingVisibility(accessWithUser, meeting);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_PRIVATE_MEETING',
          message: 'Private meeting minutes and participant records are restricted to invited participants and meeting organizers.',
        },
      });
    }

    const [participants, decisions, followUpActions] = await Promise.all([
      MeetingParticipant.find({ meetingId: meeting._id, clubId: req.club._id })
        .populate('userId', 'fullName email avatarUrl campusRole')
        .populate('attendanceMarkedById', 'fullName')
        .sort({ createdAt: 1, _id: 1 })
        .lean(),
      Decision.find({ clubId: req.club._id, meetingId: meeting._id })
        .populate('recordedById', 'fullName')
        .populate('ownerId', 'fullName')
        .populate('projectId', 'title')
        .sort({ meetingDate: -1 })
        .lean(),
      ProjectTask.find({ clubId: req.club._id, sourceMeetingId: meeting._id })
        .populate('assigneeId', 'fullName email avatarUrl')
        .populate('positionId', 'name')
        .populate('departmentId', 'name')
        .populate('projectId', 'title status')
        .populate('linkedDecisionId', 'title outcome')
        .sort({ dueDate: 1, _id: 1 })
        .lean(),
    ]);

    const attendanceSummary = {
      totalParticipants: participants.length,
      invited: participants.filter((p) => p.attendanceStatus === 'INVITED').length,
      attended: participants.filter((p) => p.attendanceStatus === 'ATTENDED').length,
      absent: participants.filter((p) => p.attendanceStatus === 'ABSENT').length,
      excused: participants.filter((p) => p.attendanceStatus === 'EXCUSED').length,
    };

    return res.json({
      success: true,
      data: {
        meeting,
        participants,
        attendanceSummary,
        decisions,
        followUpActions,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateMeeting(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const data = updateMeetingSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id });
    if (!meeting) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEETING_NOT_FOUND', message: 'Meeting not found in this organization.' },
      });
    }

    const prevStart = meeting.scheduledStart?.getTime();
    const prevEnd = meeting.scheduledEnd?.getTime();
    const prevLocation = meeting.location;
    const prevStatus = meeting.status;

    if (data.status && data.status !== meeting.status) {
      const allowed = MEETING_TRANSITIONS[meeting.status];
      if (!allowed || !allowed.has(data.status)) {
        throw makeHttpError(
          409,
          'INVALID_MEETING_TRANSITION',
          `Cannot transition meeting from '${meeting.status}' to '${data.status}'.`
        );
      }
      meeting.status = data.status;
      if (data.status === 'COMPLETED') {
        meeting.completedAt = new Date();
      } else if (data.status === 'CANCELLED') {
        meeting.cancelledAt = new Date();
        meeting.cancellationReason = data.cancellationReason || '';
      }
    }

    if (data.projectId !== undefined) {
      if (data.projectId === null) {
        meeting.projectId = null;
      } else {
        ensureValidId(data.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
        const proj = await Project.findOne({ _id: data.projectId, clubId: req.club._id }).lean();
        if (!proj) {
          throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Linked project not found in this club.');
        }
        meeting.projectId = proj._id;
      }
    }

    const nextStart = data.scheduledStart ? new Date(data.scheduledStart) : meeting.scheduledStart;
    const nextEnd = data.scheduledEnd ? new Date(data.scheduledEnd) : meeting.scheduledEnd;
    assertScheduleValid(nextStart, nextEnd);

    if (data.title !== undefined) meeting.title = data.title;
    if (data.purpose !== undefined) meeting.purpose = data.purpose;
    if (data.description !== undefined) meeting.description = data.description;
    if (data.meetingType !== undefined) meeting.meetingType = data.meetingType;
    if (data.visibility !== undefined) meeting.visibility = data.visibility;
    if (data.timezone !== undefined) meeting.timezone = data.timezone;
    if (data.location !== undefined) meeting.location = data.location;
    if (data.meetingUrl !== undefined) meeting.meetingUrl = data.meetingUrl;
    meeting.scheduledStart = nextStart;
    meeting.scheduledEnd = nextEnd;
    meeting.updatedById = req.user._id;

    await meeting.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action:
        meeting.status === 'CANCELLED'
          ? 'MEETING_CANCELLED'
          : meeting.status === 'COMPLETED'
          ? 'MEETING_COMPLETED'
          : 'MEETING_UPDATED',
      targetType: 'Meeting',
      targetId: meeting._id,
      metadata: { status: meeting.status, title: meeting.title },
    });

    const isCancelledNow = prevStatus !== 'CANCELLED' && meeting.status === 'CANCELLED';
    const isScheduleChanged =
      !isCancelledNow &&
      (prevStart !== meeting.scheduledStart.getTime() ||
        prevEnd !== meeting.scheduledEnd.getTime() ||
        prevLocation !== meeting.location);

    if (isCancelledNow || isScheduleChanged) {
      const participants = await MeetingParticipant.find({
        meetingId: meeting._id,
        clubId: req.club._id,
      })
        .populate('userId', '_id fullName email isEmailVerified isActive')
        .lean();

      for (const part of participants) {
        if (!part.userId || toIdStr(part.userId._id) === toIdStr(req.user._id)) continue;
        await dispatchOperationalComms({
          club: req.club,
          user: part.userId,
          notificationTitle: isCancelledNow
            ? `Meeting Cancelled: ${meeting.title}`
            : `Meeting Schedule Updated: ${meeting.title}`,
          notificationMessage: isCancelledNow
            ? `"${meeting.title}" has been cancelled.`
            : `Schedule/location updated for "${meeting.title}".`,
          notificationType: 'MEETING',
          relativePath: `/clubs/${req.club._id}/meetings/${meeting._id}`,
          dedupeKey: `${isCancelledNow ? 'mtg_cancel' : 'mtg_sched'}:${meeting._id}:${part.userId._id}:${meeting.updatedAt?.getTime?.() || Date.now()}`,
          emailTemplate: isCancelledNow ? 'MEETING_CANCELLED' : 'MEETING_SCHEDULE_UPDATED',
          itemTitle: meeting.title,
          scheduleDate: meeting.scheduledStart,
        });
      }
    }

    const populated = await Meeting.findById(meeting._id)
      .populate('organizerId', 'fullName email avatarUrl')
      .populate('projectId', 'title status')
      .populate('academicTermId', 'name isCurrent')
      .lean();

    return res.json({ success: true, data: { meeting: populated } });
  } catch (err) {
    next(err);
  }
}

export async function addMeetingParticipant(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const data = addParticipantSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id }).lean();
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }
    if (meeting.status === 'CANCELLED') {
      throw makeHttpError(409, 'MEETING_CANCELLED', 'Cannot add participants to a cancelled meeting.');
    }

    const memberCheck = await isActiveClubMemberOrAdvisor(req.club, data.userId, {
      allowAssignedFaculty: true,
    });
    if (!memberCheck.valid) {
      throw makeHttpError(
        400,
        'INVALID_PARTICIPANT',
        'Participant must be an active member or assigned faculty advisor of this club.'
      );
    }

    let participant;
    try {
      participant = await MeetingParticipant.create({
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        meetingId: meeting._id,
        userId: memberCheck.user._id,
        roleLabel: data.roleLabel || 'Participant',
        attendanceStatus: 'INVITED',
        addedById: req.user._id,
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw makeHttpError(
          409,
          'DUPLICATE_PARTICIPANT',
          'This member is already added to the meeting participant list.'
        );
      }
      throw err;
    }

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'MEETING_PARTICIPANT_ADDED',
      targetType: 'MeetingParticipant',
      targetId: participant._id,
      metadata: { meetingId: meeting._id.toString(), userId: memberCheck.user._id.toString() },
    });

    if (toIdStr(memberCheck.user._id) !== toIdStr(req.user._id)) {
      await dispatchOperationalComms({
        club: req.club,
        user: memberCheck.user,
        notificationTitle: `Meeting Invitation: ${meeting.title}`,
        notificationMessage: `You were added to "${meeting.title}" in ${req.club.name}.`,
        notificationType: 'MEETING',
        relativePath: `/clubs/${req.club._id}/meetings/${meeting._id}`,
        dedupeKey: `mtg_invite:${meeting._id}:${toIdStr(memberCheck.user._id)}`,
        emailTemplate: 'MEETING_INVITATION',
        itemTitle: meeting.title,
        scheduleDate: meeting.scheduledStart,
      });
    }

    const populated = await MeetingParticipant.findById(participant._id)
      .populate('userId', 'fullName email avatarUrl campusRole')
      .lean();

    return res.status(201).json({ success: true, data: { participant: populated } });
  } catch (err) {
    next(err);
  }
}

export async function removeMeetingParticipant(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    ensureValidId(req.params.participantId, 'PARTICIPANT_NOT_FOUND', 'Participant ID is invalid.');

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id }).lean();
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }
    if (meeting.status === 'COMPLETED') {
      throw makeHttpError(
        409,
        'MEETING_COMPLETED',
        'Cannot remove participants after a meeting is completed.'
      );
    }

    const deleted = await MeetingParticipant.findOneAndDelete({
      _id: req.params.participantId,
      meetingId: meeting._id,
      clubId: req.club._id,
    });
    if (!deleted) {
      throw makeHttpError(404, 'PARTICIPANT_NOT_FOUND', 'Participant record not found on this meeting.');
    }

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'MEETING_PARTICIPANT_REMOVED',
      targetType: 'Meeting',
      targetId: meeting._id,
      metadata: { removedParticipantId: req.params.participantId },
    });

    return res.json({ success: true, data: { removedId: req.params.participantId } });
  } catch (err) {
    next(err);
  }
}

export async function markParticipantAttendance(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    ensureValidId(req.params.participantId, 'PARTICIPANT_NOT_FOUND', 'Participant ID is invalid.');
    const data = markAttendanceSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id }).lean();
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }
    if (meeting.status === 'CANCELLED') {
      throw makeHttpError(409, 'MEETING_CANCELLED', 'Cannot mark attendance for a cancelled meeting.');
    }

    const participant = await MeetingParticipant.findOne({
      _id: req.params.participantId,
      meetingId: meeting._id,
      clubId: req.club._id,
    });
    if (!participant) {
      throw makeHttpError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found on this meeting.');
    }

    participant.attendanceStatus = data.attendanceStatus;
    participant.attendanceMarkedAt = new Date();
    participant.attendanceMarkedById = req.user._id;
    if (data.notes !== undefined) participant.notes = data.notes;
    await participant.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'MEETING_ATTENDANCE_MARKED',
      targetType: 'MeetingParticipant',
      targetId: participant._id,
      metadata: {
        meetingId: meeting._id.toString(),
        attendanceStatus: participant.attendanceStatus,
      },
    });

    const populated = await MeetingParticipant.findById(participant._id)
      .populate('userId', 'fullName email avatarUrl campusRole')
      .populate('attendanceMarkedById', 'fullName')
      .lean();

    return res.json({ success: true, data: { participant: populated } });
  } catch (err) {
    next(err);
  }
}

export async function updateMeetingAgenda(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const data = agendaReplaceSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id });
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }
    if (meeting.status === 'COMPLETED' && meeting.minutesStatus === 'FINALIZED') {
      throw makeHttpError(
        409,
        'MEETING_LOCKED',
        'Completed meetings with finalized minutes cannot silently rewrite agenda items.'
      );
    }

    const items = [];
    for (let i = 0; i < data.agendaItems.length; i++) {
      const item = data.agendaItems[i];
      let presenterId = null;
      if (item.presenterId) {
        const pCheck = await isActiveClubMemberOrAdvisor(req.club, item.presenterId, {
          allowAssignedFaculty: true,
        });
        if (!pCheck.valid) {
          throw makeHttpError(400, 'INVALID_PRESENTER', 'Agenda presenter must belong to this club.');
        }
        presenterId = pCheck.user._id;
      }
      items.push({
        ...(item._id && mongoose.Types.ObjectId.isValid(item._id) ? { _id: item._id } : {}),
        title: item.title,
        description: item.description || '',
        presenterId,
        sortOrder: item.sortOrder ?? i,
        completed: Boolean(item.completed),
        outcome: item.outcome || '',
      });
    }

    meeting.agendaItems = items;
    meeting.updatedById = req.user._id;
    await meeting.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'MEETING_AGENDA_UPDATED',
      targetType: 'Meeting',
      targetId: meeting._id,
      metadata: { itemCount: meeting.agendaItems.length },
    });

    const populated = await Meeting.findById(meeting._id)
      .populate('agendaItems.presenterId', 'fullName')
      .lean();

    return res.json({ success: true, data: { meeting: populated } });
  } catch (err) {
    next(err);
  }
}

export async function saveMeetingMinutes(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const data = minutesSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id });
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }

    const now = new Date();
    const isFinalized = meeting.minutesStatus === 'FINALIZED';

    if (isFinalized && !data.isAmendment) {
      throw makeHttpError(
        409,
        'MINUTES_FINALIZED',
        'Finalized meeting minutes are protected. Submit an audited amendment with reason to update historical records.'
      );
    }

    if (isFinalized && data.isAmendment) {
      if (!data.amendmentReason || data.amendmentReason.trim().length < 5) {
        throw makeHttpError(
          422,
          'AMENDMENT_REASON_REQUIRED',
          'Amending finalized minutes requires an explanation of at least 5 characters.'
        );
      }

      meeting.minutesRevisions.push({
        summary: meeting.minutesSummary,
        discussionNotes: meeting.discussionNotes,
        amendmentReason: data.amendmentReason.trim(),
        editedById: req.user._id,
        editedAt: now,
      });
    }

    if (data.minutesSummary !== undefined) meeting.minutesSummary = data.minutesSummary;
    if (data.discussionNotes !== undefined) meeting.discussionNotes = data.discussionNotes;
    meeting.minutesLastEditedAt = now;
    meeting.minutesLastEditedById = req.user._id;
    meeting.updatedById = req.user._id;

    let action = 'MEETING_MINUTES_DRAFT_SAVED';
    if (!isFinalized && data.finalize) {
      if (!meeting.minutesSummary.trim() && !meeting.discussionNotes.trim()) {
        throw makeHttpError(
          422,
          'EMPTY_MINUTES',
          'Minutes summary or discussion notes cannot be empty when finalizing.'
        );
      }
      meeting.minutesStatus = 'FINALIZED';
      meeting.minutesFinalizedAt = now;
      meeting.minutesFinalizedById = req.user._id;
      action = 'MEETING_MINUTES_FINALIZED';
    } else if (isFinalized && data.isAmendment) {
      action = 'MEETING_MINUTES_AMENDED';
    }

    await meeting.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action,
      targetType: 'Meeting',
      targetId: meeting._id,
      metadata: {
        minutesStatus: meeting.minutesStatus,
        amendmentReason: data.amendmentReason || undefined,
      },
    });

    const populated = await Meeting.findById(meeting._id)
      .populate('minutesFinalizedById', 'fullName')
      .populate('minutesLastEditedById', 'fullName')
      .populate('minutesRevisions.editedById', 'fullName')
      .lean();

    return res.json({ success: true, data: { meeting: populated } });
  } catch (err) {
    next(err);
  }
}

export async function createMeetingFollowUpAction(req, res, next) {
  try {
    ensureValidId(req.params.meetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    const data = followUpActionSchema.parse(req.body);

    const meeting = await Meeting.findOne({ _id: req.params.meetingId, clubId: req.club._id }).lean();
    if (!meeting) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Meeting not found in this organization.');
    }

    const { task, deduplicated } = await createOperationalTask({
      club: req.club,
      actorUser: req.user,
      input: {
        ...data,
        sourceMeetingId: meeting._id.toString(),
        projectId: data.projectId === undefined ? toIdStr(meeting.projectId) : data.projectId,
        academicTermId: toIdStr(meeting.academicTermId),
      },
    });

    return res.status(deduplicated ? 200 : 201).json({
      success: true,
      data: { action: task, task, deduplicated },
    });
  } catch (err) {
    next(err);
  }
}
