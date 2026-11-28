import { z } from 'zod';
import { Decision, AuditLog } from '../models/index.js';
import { resolveClubActiveTerm } from '../services/rbacService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const decisionSchema = z.object({
  title: z.string().min(3),
  summary: z.string().min(10),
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

    const [decisions, total] = await Promise.all([
      Decision.find(filter)
        .populate('recordedById', 'fullName email avatarUrl')
        .populate('academicTermId', 'name')
        .sort({ meetingDate: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Decision.countDocuments(filter),
    ]);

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

    const decision = await Decision.create({
      campusId: clubCampusId,
      clubId: club._id,
      academicTermId: currentTerm._id,
      recordedById: req.user._id,
      title: data.title,
      summary: data.summary,
      meetingDate: data.meetingDate ? new Date(data.meetingDate) : new Date(),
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
      metadata: { title: decision.title },
    });

    return res.status(201).json({
      success: true,
      data: { decision },
    });
  } catch (err) {
    next(err);
  }
}
