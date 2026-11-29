import mongoose from 'mongoose';
import { z } from 'zod';
import { Handover } from '../models/index.js';
import {
  calculateContinuityReadiness,
  calculatePositionHandoverCompleteness,
  getClubContinuityAlerts,
  getDirectoryContinuityReport,
  generateOutgoingDossierPreview,
  createOrUpdateDossierHandoverDraft,
  buildTaskRolloverPlan,
} from '../services/continuityService.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';

const createDossierDraftSchema = z
  .object({
    outgoingUserId: z.string().optional(),
    incomingUserId: z.string().min(1),
    academicTermId: z.string().optional(),
    toTermId: z.string().optional(),
    positionId: z.string().nullable().optional(),
    roleHandover: z.enum(['PRESIDENT', 'SECRETARY', 'CORE_LEAD', 'CUSTOM_POSITION']).optional(),
    sectionsOverrides: z
      .object({
        roleResponsibilities: z
          .object({ content: z.string().optional(), completed: z.boolean().optional() })
          .optional(),
        outstandingTasks: z
          .object({
            content: z.string().optional(),
            taskList: z
              .array(
                z.object({
                  task: z.string(),
                  status: z.string().optional(),
                  deadline: z.string().optional(),
                })
              )
              .optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        pendingCommitments: z
          .object({
            content: z.string().optional(),
            commitments: z
              .array(
                z.object({
                  title: z.string(),
                  party: z.string(),
                  notes: z.string().optional(),
                })
              )
              .optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        futureEventSchedules: z
          .object({
            content: z.string().optional(),
            schedules: z
              .array(
                z.object({
                  eventTitle: z.string(),
                  tentativeDate: z.string(),
                  venue: z.string().optional(),
                })
              )
              .optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        importantDocuments: z
          .object({
            content: z.string().optional(),
            links: z
              .array(
                z.object({
                  label: z.string(),
                  url: z.string(),
                })
              )
              .optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        contactsAndPartners: z
          .object({
            content: z.string().optional(),
            contactIds: z.array(z.string()).optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        reusablePlaybooks: z
          .object({
            content: z.string().optional(),
            playbookIds: z.array(z.string()).optional(),
            completed: z.boolean().optional(),
          })
          .optional(),
        recommendationsAndAdvice: z
          .object({ content: z.string().optional(), completed: z.boolean().optional() })
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function validateOptionalObjectId(value, code = 'INVALID_IDENTIFIER', label = 'Identifier') {
  if (value !== undefined && value !== null && value !== '' && !mongoose.Types.ObjectId.isValid(value)) {
    const err = new Error(`${label} must be a valid ObjectId.`);
    err.statusCode = 400;
    err.code = code;
    throw err;
  }
}

function canManageDossierForUser(req, targetUserId) {
  if (req.isCampusAdmin || req.isAssignedFaculty) return false;
  if (
    req.isWorkspaceOwner ||
    req.userCapabilities?.has('handover.manage_all') ||
    req.userCapabilities?.has('handover.approve')
  ) {
    return true;
  }
  return Boolean(
    req.userCapabilities?.has('handover.manage_own') &&
      String(targetUserId) === String(req.user._id)
  );
}

function canInspectContacts(req) {
  if (req.isCampusAdmin || req.isAssignedFaculty) return false;
  return Boolean(
    req.isWorkspaceOwner ||
      req.userCapabilities?.has('contacts.view') ||
      req.userCapabilities?.has('contacts.edit')
  );
}

export async function getContinuityReadiness(req, res, next) {
  try {
    const academicTermId = req.query.academicTermId || null;
    validateOptionalObjectId(academicTermId, 'INVALID_ACADEMIC_TERM', 'academicTermId');

    const report = await calculateContinuityReadiness(req.club, { academicTermId });
    return res.json({
      success: true,
      data: report,
    });
  } catch (err) {
    next(err);
  }
}

export async function getContinuityAlerts(req, res, next) {
  try {
    const academicTermId = req.query.academicTermId || null;
    validateOptionalObjectId(academicTermId, 'INVALID_ACADEMIC_TERM', 'academicTermId');

    const { category, severity } = req.query;
    const { page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
    });

    const report = await getClubContinuityAlerts(req.club, {
      academicTermId,
      canViewContacts: canInspectContacts(req),
    });

    let filtered = report.alerts;
    if (category && category !== 'ALL') {
      filtered = filtered.filter((a) => a.category === String(category).toUpperCase());
    }
    if (severity && severity !== 'ALL') {
      filtered = filtered.filter((a) => a.severity === String(severity).toUpperCase());
    }

    const total = filtered.length;
    const pagedAlerts = filtered.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        academicTerm: report.academicTerm,
        summary: report.summary,
        alerts: pagedAlerts,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getPositionHandoverCompleteness(req, res, next) {
  try {
    const academicTermId = req.query.academicTermId || null;
    validateOptionalObjectId(academicTermId, 'INVALID_ACADEMIC_TERM', 'academicTermId');

    const { status } = req.query;
    const { page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
    });

    const report = await calculatePositionHandoverCompleteness(req.club, { academicTermId });

    let filtered = report.positions;
    if (status && status !== 'ALL') {
      const targetStatus = String(status).toUpperCase();
      filtered = filtered.filter(
        (p) =>
          (p.handover?.status || 'NOT_STARTED').toUpperCase() === targetStatus ||
          String(p.transitionState || '').toUpperCase() === targetStatus
      );
    }

    const total = filtered.length;
    const pagedPositions = filtered.slice(skip, skip + limit);
    const allPositions = report.positions || [];
    const summary = {
      totalPositions: allPositions.length,
      completePositions: allPositions.filter((p) => p.completenessPercentage >= 80).length,
      averageCompleteness: allPositions.length
        ? Math.round(
            allPositions.reduce((acc, p) => acc + (p.completenessPercentage || 0), 0) /
              allPositions.length
          )
        : 0,
    };

    return res.json({
      success: true,
      data: {
        academicTerm: report.academicTerm,
        summary,
        positions: pagedPositions,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getContactContinuity(req, res, next) {
  try {
    const { ownershipFilter = 'ALL' } = req.query;
    const { page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
    });

    const report = await getDirectoryContinuityReport(req.club, {
      canViewContactDetails: canInspectContacts(req),
    });

    const normalizedFilter = String(ownershipFilter).toUpperCase();
    let filtered = report.contacts;
    if (normalizedFilter === 'ORPHANED') {
      filtered = filtered.filter((c) => c.continuityRisk.isOrphaned);
    } else if (normalizedFilter === 'NO_BACKUP') {
      filtered = filtered.filter((c) => c.continuityRisk.missingBackup);
    } else if (normalizedFilter === 'OWNED') {
      filtered = filtered.filter((c) => !c.continuityRisk.isOrphaned);
    }

    const total = filtered.length;
    const pagedContacts = filtered.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        summary: report.summary,
        contacts: pagedContacts,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function previewOutgoingDossier(req, res, next) {
  try {
    const outgoingUserId = req.query.outgoingUserId || String(req.user._id);
    const academicTermId = req.query.academicTermId || null;
    const positionId = req.query.positionId || null;
    const incomingUserId = req.query.incomingUserId || null;

    validateOptionalObjectId(outgoingUserId, 'INVALID_OUTGOING_USER', 'outgoingUserId');
    validateOptionalObjectId(academicTermId, 'INVALID_ACADEMIC_TERM', 'academicTermId');
    validateOptionalObjectId(positionId, 'INVALID_POSITION_ID', 'positionId');
    validateOptionalObjectId(incomingUserId, 'INVALID_INCOMING_USER', 'incomingUserId');

    if (!canManageDossierForUser(req, outgoingUserId)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'You are not authorized to generate a handover dossier for this officer.',
        },
      });
    }

    const dossier = await generateOutgoingDossierPreview(req.club, {
      outgoingUserId,
      academicTermId,
      positionId,
      incomingUserId,
      canViewContacts: canInspectContacts(req),
    });

    return res.json({
      success: true,
      data: { dossier },
    });
  } catch (err) {
    next(err);
  }
}

export async function createDossierDraft(req, res, next) {
  try {
    const data = createDossierDraftSchema.parse(req.body || {});
    const outgoingUserId = data.outgoingUserId || String(req.user._id);

    validateOptionalObjectId(outgoingUserId, 'INVALID_OUTGOING_USER', 'outgoingUserId');
    validateOptionalObjectId(data.incomingUserId, 'INVALID_INCOMING_USER', 'incomingUserId');
    validateOptionalObjectId(data.academicTermId, 'INVALID_ACADEMIC_TERM', 'academicTermId');
    validateOptionalObjectId(data.toTermId, 'INVALID_ACADEMIC_TERM', 'toTermId');
    if (data.positionId) {
      validateOptionalObjectId(data.positionId, 'INVALID_POSITION_ID', 'positionId');
    }

    if (!canManageDossierForUser(req, outgoingUserId)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'You are not authorized to save a handover dossier draft for this officer.',
        },
      });
    }

    const result = await createOrUpdateDossierHandoverDraft(req.club, {
      actorUserId: req.user._id,
      outgoingUserId,
      incomingUserId: data.incomingUserId,
      academicTermId: data.academicTermId || null,
      toTermId: data.toTermId || null,
      positionId: data.positionId || null,
      roleHandover: data.roleHandover || 'CUSTOM_POSITION',
      sectionsOverrides: data.sectionsOverrides || {},
      canViewContacts: canInspectContacts(req),
    });

    return res.status(result.createdNew ? 201 : 200).json({
      success: true,
      message: result.createdNew
        ? 'Outgoing academic-term dossier saved as a handover draft.'
        : 'Existing handover draft updated with dossier sections.',
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

export async function getHandoverRolloverPlan(req, res, next) {
  try {
    validateOptionalObjectId(req.params.handoverId, 'INVALID_HANDOVER_ID', 'handoverId');

    const handover = await Handover.findOne({
      _id: req.params.handoverId,
      clubId: req.club._id,
    });

    if (!handover) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Handover not found.',
        },
      });
    }

    if (req.isCampusAdmin || req.isAssignedFaculty) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Operational task rollover details are restricted to club handover managers and participants.',
        },
      });
    }

    const isParticipant =
      String(handover.outgoingLeaderId) === String(req.user._id) ||
      String(handover.incomingLeaderId) === String(req.user._id);
    const canManage =
      req.isWorkspaceOwner ||
      req.userCapabilities?.has('handover.manage_all') ||
      req.userCapabilities?.has('handover.approve') ||
      req.userCapabilities?.has('tasks.manage');

    if (!isParticipant && !canManage) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Only handover participants or authorized handover managers can inspect open-task rollover.',
        },
      });
    }

    const plan = await buildTaskRolloverPlan(req.club, handover);
    return res.json({
      success: true,
      data: {
        handoverId: handover._id,
        status: handover.status,
        plan,
      },
    });
  } catch (err) {
    next(err);
  }
}
