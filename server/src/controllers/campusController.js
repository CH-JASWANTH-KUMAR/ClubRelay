import mongoose from 'mongoose';
import { z } from 'zod';
import { Campus, Club, AcademicTerm, Event, Approval, Handover, AuditLog } from '../models/index.js';
import { findCampusesByDomain } from '../utils/campusDomain.js';

const createCampusTermSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    startDate: z.string(),
    endDate: z.string(),
    setActive: z.boolean().default(true),
  })
  .strict();

export async function resolveCampusByDomain(req, res, next) {
  try {
    const rawDomain = typeof req.query.domain === 'string' ? req.query.domain.trim().toLowerCase() : '';
    if (!rawDomain) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DOMAIN', message: 'Domain query parameter is required.' },
      });
    }

    const campuses = await findCampusesByDomain(rawDomain, '_id name');
    if (campuses.length !== 1) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_NOT_FOUND', message: 'Campus not found for this domain.' },
      });
    }

    return res.json({
      success: true,
      data: {
        campus: {
          id: campuses[0]._id,
          name: campuses[0].name,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listCampuses(req, res, next) {
  try {
    // Only project public identification fields; never expose settings globally
    const filter = req.campusId ? { _id: req.campusId } : {};
    const campuses = await Campus.find(filter)
      .select('_id name slug domain location')
      .sort({ name: 1 })
      .lean();
    return res.json({
      success: true,
      data: { campuses },
    });
  } catch (err) {
    next(err);
  }
}

export async function getCampusDetails(req, res, next) {
  try {
    const campusId = req.params.campusId;
    if (!mongoose.Types.ObjectId.isValid(campusId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_NOT_FOUND', message: 'Campus not found' },
      });
    }

    if (!req.campusId || campusId.toString() !== req.campusId.toString()) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'TENANT_MISMATCH',
          message: 'Access denied: You cannot view workspace details for another campus.',
        },
      });
    }

    const isCampusAdmin = req.user?.campusRole === 'CAMPUS_ADMIN';
    const campus = await Campus.findById(campusId)
      .select(isCampusAdmin ? '_id name slug domain location settings' : '_id name slug domain location')
      .lean();
    if (!campus) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_NOT_FOUND', message: 'Campus not found' },
      });
    }

    // Return campus-wide academic terms only; never expose private club-specific terms across orgs
    const terms = await AcademicTerm.find({ campusId: campus._id, clubId: null })
      .sort({ startDate: -1 })
      .lean();

    return res.json({
      success: true,
      data: { campus, terms },
    });
  } catch (err) {
    next(err);
  }
}

export async function getCampusStats(req, res, next) {
  try {
    const campusId = req.params.campusId || req.campusId;

    if (!req.campusId || campusId.toString() !== req.campusId.toString()) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'TENANT_MISMATCH',
          message: 'Access denied: You cannot view workspace metrics for another campus.',
        },
      });
    }

    const isCampusAdmin = req.user?.campusRole === 'CAMPUS_ADMIN';
    const facultyFields = isCampusAdmin ? 'fullName email department' : 'fullName department';

    const clubFilter = isCampusAdmin
      ? { campusId, status: 'ACTIVE' }
      : { campusId, status: 'ACTIVE', visibility: 'PUBLIC_CAMPUS' };

    const [activeClubsCount, totalEvents, pendingApprovalsCount, activeHandoversCount, clubs, currentTerm] =
      await Promise.all([
        Club.countDocuments({ campusId, status: 'ACTIVE' }),
        Event.countDocuments({ campusId }),
        Approval.countDocuments({ campusId, decision: 'PENDING' }),
        Handover.countDocuments({ campusId, status: { $in: ['DRAFT', 'IN_REVIEW'] } }),
        Club.find(clubFilter)
          .select('-joinCode -joinCodeHash -defaultMemberPermissions')
          .populate('facultyCoordinatorId', facultyFields)
          .sort({ name: 1 }),
        AcademicTerm.findOne({ campusId, clubId: null, isCurrent: true })
          .select('_id name startDate endDate isCurrent')
          .sort({ startDate: -1 })
          .lean(),
      ]);

    return res.json({
      success: true,
      data: {
        currentTerm: currentTerm || null,
        stats: {
          activeClubsCount,
          totalEvents,
          pendingApprovalsCount,
          activeHandoversCount,
        },
        clubs,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listTerms(req, res, next) {
  try {
    const campusId = req.params.campusId || req.campusId;

    if (!req.campusId || campusId.toString() !== req.campusId.toString()) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'TENANT_MISMATCH',
          message: 'Access denied: You cannot view terms for another campus workspace.',
        },
      });
    }

    const terms = await AcademicTerm.find({ campusId, clubId: null }).sort({ startDate: -1 });
    return res.json({
      success: true,
      data: { terms },
    });
  } catch (err) {
    next(err);
  }
}

export async function createCampusTerm(req, res, next) {
  try {
    const campusId = req.params.campusId;
    if (!mongoose.Types.ObjectId.isValid(campusId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_NOT_FOUND', message: 'Campus not found.' },
      });
    }
    if (!req.campusId || campusId.toString() !== req.campusId.toString()) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'TENANT_MISMATCH',
          message: 'Access denied: Campus administrators can only manage terms for their own campus.',
        },
      });
    }

    const data = createCampusTermSchema.parse(req.body);
    const startDate = new Date(data.startDate);
    const endDate = new Date(data.endDate);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate >= endDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Academic term startDate must precede endDate.' },
      });
    }

    const scope = { campusId: req.campusId, clubId: null };
    const session = await mongoose.startSession();
    let createdTerm = null;

    try {
      await session.withTransaction(async () => {
        const duplicateName = await AcademicTerm.findOne({ ...scope, name: data.name }).session(session);
        if (duplicateName) {
          const err = new Error(`Academic term "${data.name}" already exists for this campus.`);
          err.statusCode = 409;
          err.code = 'DUPLICATE_ACADEMIC_TERM';
          throw err;
        }

        if (data.setActive) {
          await AcademicTerm.updateMany(
            { ...scope, isCurrent: true },
            { $set: { isCurrent: false } },
            { session }
          );
        }

        const [termDoc] = await AcademicTerm.create(
          [
            {
              campusId: req.campusId,
              clubId: null,
              name: data.name,
              startDate,
              endDate,
              isCurrent: Boolean(data.setActive),
            },
          ],
          { session }
        );
        createdTerm = termDoc;

        await AuditLog.create(
          [
            {
              campusId: req.campusId,
              actorId: req.user._id,
              action: 'CAMPUS_ACADEMIC_TERM_CREATED',
              targetType: 'AcademicTerm',
              targetId: termDoc._id,
              metadata: { name: termDoc.name, setActive: Boolean(data.setActive) },
            },
          ],
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    return res.status(201).json({
      success: true,
      data: { term: createdTerm },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'TERM_ERROR', message: err.message },
      });
    }
    next(err);
  }
}
