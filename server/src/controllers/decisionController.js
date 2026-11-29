import mongoose from 'mongoose';
import { z } from 'zod';
import { Decision, Meeting, MeetingParticipant, Project, AuditLog } from '../models/index.js';
import { resolveClubActiveTerm } from '../services/rbacService.js';
import {
  isActiveClubMemberOrAdvisor,
  resolveMeetingVisibility,
  toIdStr,
} from '../services/projectMeetingService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const decisionSchema = z.object({
  title: z.string().min(3),
  summary: z.string().min(10),
  rationale: z.string().max(3000).optional(),
  notes: z.string().max(3000).optional(),
  meetingId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  ownerId: z.string().nullable().optional(),
  meetingDate: z.string().optional(),
  attendees: z.array(z.object({ name: z.string(), role: z.string().optional() })).optional(),
  outcome: z.string().optional(),
  actionItems: z
    .array(
      z.object({
        task: z.string(),
        owner: z.string().optional(),
        deadline: z.string().optional(),
      })
    )
    .optional(),
});

export async function listDecisions(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = {
      clubId: req.club._id,
    };

    if (req.query.projectId && mongoose.Types.ObjectId.isValid(req.query.projectId)) {
      filter.projectId = req.query.projectId;
    }
    if (req.query.meetingId && mongoose.Types.ObjectId.isValid(req.query.meetingId)) {
      filter.meetingId = req.query.meetingId;
    }

    const [allDecisions, myParticipations] = await Promise.all([
      Decision.find(filter)
        .populate('recordedById', 'fullName email avatarUrl')
        .populate('ownerId', 'fullName email avatarUrl')
        .populate('academicTermId', 'name')
        .populate('projectId', 'title status')
        .populate('meetingId', 'title scheduledStart status visibility organizerId')
        .sort({ meetingDate: -1, _id: -1 })
        .lean(),
      MeetingParticipant.find({ clubId: req.club._id, userId: req.user._id })
        .select('meetingId')
        .lean(),
    ]);

    const myMeetingIds = new Set(myParticipations.map((p) => toIdStr(p.meetingId)));
    const accessWithUser = { ...req.clubAccess, userId: req.user._id };
    const visibleDecisions = [];
    for (const d of allDecisions) {
      if (d.meetingId?.visibility === 'PRIVATE') {
        const pSet = myMeetingIds.has(toIdStr(d.meetingId._id))
          ? new Set([toIdStr(req.user._id)])
          : null;
        if (!(await resolveMeetingVisibility(accessWithUser, d.meetingId, pSet))) {
          continue;
        }
      }
      visibleDecisions.push(d);
    }

    const total = visibleDecisions.length;
    const decisions = visibleDecisions.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        decisions,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function recordDecision(req, res, next) {
  try {
    const data = decisionSchema.parse(req.body);
    const club = req.club;
    const clubCampusId = club.campusId || null;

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

    let linkedMeeting = null;
    if (data.meetingId) {
      if (!mongoose.Types.ObjectId.isValid(data.meetingId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_MEETING', message: 'Invalid meeting identifier.' },
        });
      }
      linkedMeeting = await Meeting.findOne({ _id: data.meetingId, clubId: club._id }).lean();
      if (!linkedMeeting) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEETING_NOT_FOUND', message: 'Linked meeting does not belong to this organization.' },
        });
      }
    }

    let linkedProjectId = null;
    if (data.projectId) {
      if (!mongoose.Types.ObjectId.isValid(data.projectId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_PROJECT', message: 'Invalid project identifier.' },
        });
      }
      const proj = await Project.findOne({ _id: data.projectId, clubId: club._id }).select('_id').lean();
      if (!proj) {
        return res.status(404).json({
          success: false,
          error: { code: 'PROJECT_NOT_FOUND', message: 'Linked project does not belong to this organization.' },
        });
      }
      linkedProjectId = proj._id;
    } else if (linkedMeeting?.projectId) {
      linkedProjectId = linkedMeeting.projectId;
    }

    let verifiedOwnerId = null;
    if (data.ownerId) {
      const ownerCheck = await isActiveClubMemberOrAdvisor(club, data.ownerId, { allowAssignedFaculty: false });
      if (!ownerCheck.valid) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DECISION_OWNER', message: 'Responsible owner must be an active member of this club.' },
        });
      }
      verifiedOwnerId = ownerCheck.user._id;
    }

    const decision = await Decision.create({
      campusId: clubCampusId,
      clubId: club._id,
      academicTermId: linkedMeeting?.academicTermId || currentTerm._id,
      recordedById: req.user._id,
      meetingId: linkedMeeting?._id || null,
      projectId: linkedProjectId,
      ownerId: verifiedOwnerId,
      title: data.title,
      summary: data.summary,
      rationale: data.rationale || '',
      notes: data.notes || '',
      meetingDate: data.meetingDate
        ? new Date(data.meetingDate)
        : linkedMeeting?.scheduledStart || new Date(),
      attendees: data.attendees || [],
      outcome: data.outcome || 'APPROVED',
      actionItems: data.actionItems || [],
    });

    await AuditLog.create({
      campusId: clubCampusId,
      clubId: club._id,
      actorId: req.user._id,
      action: 'DECISION_RECORDED',
      targetType: 'Decision',
      targetId: decision._id,
      metadata: {
        title: decision.title,
        meetingId: linkedMeeting?._id?.toString() || null,
        projectId: linkedProjectId?.toString() || null,
      },
    });

    return res.status(201).json({
      success: true,
      data: { decision },
    });
  } catch (err) {
    next(err);
  }
}
