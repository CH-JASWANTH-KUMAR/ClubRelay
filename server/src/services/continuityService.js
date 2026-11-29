import mongoose from 'mongoose';
import {
  AcademicTerm,
  Attachment,
  AuditLog,
  ClubDepartment,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Contact,
  Decision,
  Event,
  EventTask,
  Handover,
  KnowledgeItem,
  KnowledgeRevision,
  Membership,
  Notification,
  ProjectTask,
  User,
} from '../models/index.js';
import { resolveClubActiveTerm } from './rbacService.js';

export const CONTINUITY_SCORING_VERSION = 1;

export const READINESS_WEIGHTS = Object.freeze({
  positionCoverage: 25,
  handoverCompleteness: 25,
  sopReviewCoverage: 20,
  contactOwnership: 15,
  taskClosure: 15,
});

export const READINESS_THRESHOLDS = Object.freeze({
  READY_MIN: 85,
  NEEDS_ATTENTION_MIN: 65,
});

export const HANDOVER_SECTION_KEYS = Object.freeze([
  'roleResponsibilities',
  'outstandingTasks',
  'pendingCommitments',
  'futureEventSchedules',
  'importantDocuments',
  'contactsAndPartners',
  'reusablePlaybooks',
  'recommendationsAndAdvice',
]);

export const SOP_REVIEW_CATEGORIES = new Set(['SOP', 'EVENT_PLAYBOOK', 'PROCESS']);
const EXPIRING_SOON_DAYS = 45;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toIdStr(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
}

export async function resolveClubTargetTerm(club, requestedTermId = null) {
  if (!club) return null;
  const clubCampusId = club.campusId?._id || club.campusId || null;

  if (requestedTermId) {
    if (!mongoose.Types.ObjectId.isValid(requestedTermId)) {
      const err = new Error('Academic term ID must be a valid identifier.');
      err.statusCode = 400;
      err.code = 'INVALID_ACADEMIC_TERM';
      throw err;
    }

    const scopeOr = [{ clubId: club._id }];
    if (clubCampusId) {
      scopeOr.push({ campusId: clubCampusId, clubId: null });
    }
    const term = await AcademicTerm.findOne({
      _id: requestedTermId,
      $or: scopeOr,
    }).lean();

    if (!term) {
      const err = new Error('Academic term not found for this organization workspace.');
      err.statusCode = 404;
      err.code = 'ACADEMIC_TERM_NOT_FOUND';
      throw err;
    }
    return term;
  }

  const active = await resolveClubActiveTerm(club);
  return typeof active?.toObject === 'function' ? active.toObject() : active;
}

export async function getActiveMemberUserSet(clubId, { session = null } = {}) {
  const [customMembers, legacyMembers] = await Promise.all([
    ClubMembership.find({ clubId })
      .populate('userId', '_id isActive')
      .select('userId status')
      .session(session || null)
      .lean(),
    Membership.find({ clubId, status: 'ACTIVE' })
      .populate('userId', '_id isActive')
      .select('userId status')
      .session(session || null)
      .lean(),
  ]);

  const activeIds = new Set();
  const customStatusByUser = new Map();

  for (const cm of customMembers) {
    const uid = toIdStr(cm.userId?._id || cm.userId);
    if (!uid) continue;
    customStatusByUser.set(uid, cm.status);
    if (cm.status === 'ACTIVE' && cm.userId?.isActive !== false) {
      activeIds.add(uid);
    }
  }

  for (const lm of legacyMembers) {
    const uid = toIdStr(lm.userId?._id || lm.userId);
    if (!uid) continue;
    const customStatus = customStatusByUser.get(uid);
    if (customStatus && customStatus !== 'ACTIVE') continue;
    if (lm.userId?.isActive !== false) {
      activeIds.add(uid);
    }
  }

  return { activeIds, customStatusByUser };
}

function isAssignmentCurrentlyValid(assign, activeMemberUserIds, now) {
  if (!assign || assign.status !== 'ACTIVE') return false;
  if (assign.effectiveTo && new Date(assign.effectiveTo) <= now) return false;
  const uid = toIdStr(assign.userId);
  if (!uid || !activeMemberUserIds.has(uid)) return false;
  return true;
}

function assignmentMatchesTerm(assign, targetTermId) {
  if (!targetTermId) return true;
  if (!assign.academicTermId) return true;
  return toIdStr(assign.academicTermId) === toIdStr(targetTermId);
}

/**
 * Evaluate continuity coverage across all 8 actual Handover sections + contact/playbook links.
 * Never treats `status === 'COMPLETED'` as 100% completeness if sections or links are missing.
 */
export function evaluateHandoverContinuity(
  handover,
  { hasClubContacts = false, hasClubPlaybooks = false } = {}
) {
  const sections = handover?.sections || {};
  const populatedSections = [];
  const missingSections = [];
  const missingReferences = [];

  for (const key of HANDOVER_SECTION_KEYS) {
    const sec = sections[key] || {};
    const hasContent = typeof sec.content === 'string' && sec.content.trim().length > 0;
    const hasStructuredItems =
      (Array.isArray(sec.taskList) && sec.taskList.length > 0) ||
      (Array.isArray(sec.commitments) && sec.commitments.length > 0) ||
      (Array.isArray(sec.schedules) && sec.schedules.length > 0) ||
      (Array.isArray(sec.links) && sec.links.length > 0) ||
      (Array.isArray(sec.contactIds) && sec.contactIds.length > 0) ||
      (Array.isArray(sec.playbookIds) && sec.playbookIds.length > 0);

    const isSubstantive = Boolean(sec.completed) && (hasContent || hasStructuredItems);
    if (isSubstantive) {
      populatedSections.push(key);
    } else {
      missingSections.push(key);
    }
  }

  let totalCriteria = HANDOVER_SECTION_KEYS.length;
  let earnedCriteria = populatedSections.length;

  const hasContactLinks =
    Array.isArray(sections.contactsAndPartners?.contactIds) &&
    sections.contactsAndPartners.contactIds.length > 0;
  if (hasClubContacts || hasContactLinks) {
    totalCriteria += 1;
    if (hasContactLinks) earnedCriteria += 1;
    else missingReferences.push('contactsAndPartners.contactIds');
  }

  const hasPlaybookLinks =
    Array.isArray(sections.reusablePlaybooks?.playbookIds) &&
    sections.reusablePlaybooks.playbookIds.length > 0;
  if (hasClubPlaybooks || hasPlaybookLinks) {
    totalCriteria += 1;
    if (hasPlaybookLinks) earnedCriteria += 1;
    else missingReferences.push('reusablePlaybooks.playbookIds');
  }

  const completenessPct = totalCriteria > 0 ? Math.round((earnedCriteria / totalCriteria) * 100) : 0;

  return {
    earnedCriteria,
    totalCriteria,
    populatedSectionsCount: populatedSections.length,
    totalSections: HANDOVER_SECTION_KEYS.length,
    populatedSections,
    missingSections,
    missingReferences,
    completenessPct,
    hasContactLinks,
    hasPlaybookLinks,
  };
}

export function classifyContactContinuity(
  contact,
  { activeMemberUserIds, activePositionHolderCounts, positionById, now = new Date() }
) {
  const ownerId = toIdStr(contact.ownerUserId);
  const backupId = toIdStr(contact.backupUserId);
  const linkedPosId = toIdStr(contact.linkedPositionId);
  const reasons = [];

  const ownerDoc = contact.ownerUserId && typeof contact.ownerUserId === 'object' ? contact.ownerUserId : null;
  const backupDoc = contact.backupUserId && typeof contact.backupUserId === 'object' ? contact.backupUserId : null;
  const posDoc = linkedPosId ? positionById.get(linkedPosId) : null;

  const ownerValid = Boolean(ownerId && activeMemberUserIds.has(ownerId) && ownerDoc?.isActive !== false);
  const backupConfigured = Boolean(backupId);
  const backupValid = Boolean(
    backupId && activeMemberUserIds.has(backupId) && backupDoc?.isActive !== false && backupId !== ownerId
  );

  if (!ownerId) {
    reasons.push('MISSING_OWNER');
  } else if (!ownerValid) {
    reasons.push('OWNER_LEFT_OR_INACTIVE');
  }

  if (backupConfigured && !backupValid) {
    reasons.push('INVALID_BACKUP');
  }

  let linkedPositionValid = true;
  if (linkedPosId) {
    if (!posDoc || posDoc.isActive === false) {
      linkedPositionValid = false;
      reasons.push('LINKED_POSITION_INACTIVE');
    } else if ((activePositionHolderCounts.get(linkedPosId) || 0) === 0) {
      if (!backupValid) {
        linkedPositionValid = false;
        reasons.push('LINKED_POSITION_VACANT_NO_BACKUP');
      }
    }
  }

  const missingBackup = !backupConfigured || !backupValid;
  const isOrphaned = !ownerValid || !linkedPositionValid || (backupConfigured && !backupValid);

  let status = 'HEALTHY';
  if (isOrphaned) status = 'ORPHANED';
  else if (missingBackup) status = 'SINGLE_OWNER_NO_BACKUP';

  return {
    status,
    isOrphaned,
    ownerValid,
    backupValid,
    missingBackup,
    linkedPositionValid,
    reasons,
    evaluatedAt: now.toISOString(),
  };
}

/**
 * Shared club-scoped loader for continuity scoring, alerts, positions, and orphaned contacts.
 */
async function loadClubContinuitySnapshot(club, { academicTermId = null, now = new Date() } = {}) {
  const targetTerm = await resolveClubTargetTerm(club, academicTermId);
  const clubCampusId = club.campusId?._id || club.campusId || null;

  const termScopeOr = [{ clubId: club._id }];
  if (clubCampusId) {
    termScopeOr.push({ campusId: clubCampusId, clubId: null });
  }

  const [
    memberSets,
    departments,
    positions,
    assignments,
    handovers,
    knowledgeItems,
    revisionAuthorsAgg,
    contacts,
    allTerms,
    termEvents,
  ] = await Promise.all([
    getActiveMemberUserSet(club._id),
    ClubDepartment.find({ clubId: club._id, isActive: true }).select('_id name color').lean(),
    ClubPosition.find({ clubId: club._id }).sort({ sortOrder: 1, name: 1, _id: 1 }).lean(),
    ClubPositionAssignment.find({ clubId: club._id })
      .populate('userId', 'fullName isActive')
      .populate('academicTermId', 'name startDate endDate isCurrent')
      .lean(),
    Handover.find({ clubId: club._id })
      .populate('outgoingLeaderId', 'fullName isActive')
      .populate('incomingLeaderId', 'fullName isActive')
      .populate('fromTermId', 'name startDate endDate')
      .populate('toTermId', 'name startDate endDate')
      .lean(),
    KnowledgeItem.find({ clubId: club._id, isArchived: { $ne: true } })
      .select(
        '_id title category authorId ownerPositionId departmentId lastReviewedAt lastReviewedById reviewIntervalDays version updatedAt'
      )
      .populate('authorId', 'fullName isActive')
      .populate('lastReviewedById', 'fullName')
      .lean(),
    KnowledgeRevision.aggregate([
      { $match: { clubId: club._id } },
      { $group: { _id: '$knowledgeItemId', authorIds: { $addToSet: '$changedById' } } },
    ]),
    Contact.find({ clubId: club._id })
      .populate('ownerUserId', 'fullName isActive')
      .populate('backupUserId', 'fullName isActive')
      .populate('linkedPositionId', 'name isActive isCritical')
      .sort({ rating: -1, organizationName: 1, _id: 1 })
      .lean(),
    AcademicTerm.find({ $or: termScopeOr }).sort({ startDate: 1 }).lean(),
    targetTerm
      ? Event.find({ clubId: club._id, academicTermId: targetTerm._id }).select('_id title academicTermId').lean()
      : Promise.resolve([]),
  ]);

  const termEventIds = termEvents.map((e) => e._id);
  const [termEventTasks, termProjectTasks] = await Promise.all([
    termEventIds.length > 0
      ? EventTask.find({ clubId: club._id, eventId: { $in: termEventIds } })
          .select('_id eventId title status assigneeId positionId departmentId dueDate')
          .lean()
      : Promise.resolve([]),
    targetTerm
      ? ProjectTask.find({ clubId: club._id, academicTermId: targetTerm._id })
          .select('_id projectId sourceMeetingId title status assigneeId positionId departmentId dueDate')
          .lean()
      : Promise.resolve([]),
  ]);
  const termTasks = [...termEventTasks, ...termProjectTasks];

  let nextTerm = null;
  if (targetTerm) {
    nextTerm =
      allTerms.find(
        (t) =>
          toIdStr(t._id) !== toIdStr(targetTerm._id) &&
          new Date(t.startDate) > new Date(targetTerm.startDate)
      ) || null;
  }

  const departmentById = new Map(departments.map((d) => [toIdStr(d._id), d]));
  const positionById = new Map(positions.map((p) => [toIdStr(p._id), p]));
  const revisionAuthorsMap = new Map(
    revisionAuthorsAgg.map((r) => [toIdStr(r._id), (r.authorIds || []).map((id) => toIdStr(id)).filter(Boolean)])
  );

  // Build position active holders & term assignments
  const activeHoldersByPos = new Map();
  const targetTermHoldersByPos = new Map();
  const nextTermHoldersByPos = new Map();

  for (const assign of assignments) {
    const posId = toIdStr(assign.positionId);
    if (!posId || !isAssignmentCurrentlyValid(assign, memberSets.activeIds, now)) continue;

    if (!activeHoldersByPos.has(posId)) activeHoldersByPos.set(posId, []);
    activeHoldersByPos.get(posId).push(assign);

    if (targetTerm && assignmentMatchesTerm(assign, targetTerm._id)) {
      if (!targetTermHoldersByPos.has(posId)) targetTermHoldersByPos.set(posId, []);
      targetTermHoldersByPos.get(posId).push(assign);
    }

    if (nextTerm && toIdStr(assign.academicTermId) === toIdStr(nextTerm._id)) {
      if (!nextTermHoldersByPos.has(posId)) nextTermHoldersByPos.set(posId, []);
      nextTermHoldersByPos.get(posId).push(assign);
    }
  }

  const activePositionHolderCounts = new Map();
  for (const [posId, list] of activeHoldersByPos.entries()) {
    const uniqueUsers = new Set(list.map((a) => toIdStr(a.userId)));
    activePositionHolderCounts.set(posId, uniqueUsers.size);
  }

  return {
    now,
    targetTerm,
    nextTerm,
    activeMemberUserIds: memberSets.activeIds,
    departmentById,
    positions,
    positionById,
    assignments,
    activeHoldersByPos,
    targetTermHoldersByPos,
    nextTermHoldersByPos,
    activePositionHolderCounts,
    handovers,
    knowledgeItems,
    revisionAuthorsMap,
    contacts,
    termEvents,
    termTasks,
  };
}

/**
 * Compute deterministic V1 Club Continuity Readiness Score (0-100 or INSUFFICIENT_DATA).
 */
export async function calculateContinuityReadiness(club, { academicTermId = null, now = new Date() } = {}) {
  const snap = await loadClubContinuitySnapshot(club, { academicTermId, now });

  // 1. Position Coverage (25%)
  const activePositions = snap.positions.filter((p) => p.isActive !== false);
  let posCovered = 0;
  for (const pos of activePositions) {
    const posId = toIdStr(pos._id);
    const holders = snap.targetTermHoldersByPos.get(posId) || [];
    const uniqueHolderUsers = new Set(holders.map((h) => toIdStr(h.userId)));
    if (uniqueHolderUsers.size > 0) {
      posCovered += 1;
    }
  }
  const posApplicable = activePositions.length > 0 && Boolean(snap.targetTerm);
  const posScore = posApplicable ? Math.round((posCovered / activePositions.length) * 100) : null;

  // 2. Handover Completeness (25%)
  const inScopeHandovers = snap.targetTerm
    ? snap.handovers.filter(
        (h) =>
          toIdStr(h.fromTermId?._id || h.fromTermId) === toIdStr(snap.targetTerm._id) ||
          toIdStr(h.toTermId?._id || h.toTermId) === toIdStr(snap.targetTerm._id)
      )
    : snap.handovers;

  const hasClubContacts = snap.contacts.length > 0;
  const hasClubPlaybooks = snap.knowledgeItems.some((k) => SOP_REVIEW_CATEGORIES.has(k.category));

  let handoverEarned = 0;
  let handoverTotalCriteria = 0;
  const handoverMissingDetails = [];
  for (const ho of inScopeHandovers) {
    const evalRes = evaluateHandoverContinuity(ho, { hasClubContacts, hasClubPlaybooks });
    handoverEarned += evalRes.earnedCriteria;
    handoverTotalCriteria += evalRes.totalCriteria;
    if (evalRes.missingSections.length > 0 || evalRes.missingReferences.length > 0) {
      handoverMissingDetails.push({
        handoverId: ho._id,
        positionId: ho.positionId || null,
        completenessPct: evalRes.completenessPct,
        missingSections: evalRes.missingSections,
        missingReferences: evalRes.missingReferences,
      });
    }
  }
  const handoverApplicable = inScopeHandovers.length > 0 && handoverTotalCriteria > 0;
  const handoverScore = handoverApplicable
    ? Math.round((handoverEarned / handoverTotalCriteria) * 100)
    : null;

  // 3. SOP Review Coverage (20%)
  const sopDocs = snap.knowledgeItems.filter((k) => SOP_REVIEW_CATEGORIES.has(k.category));
  let sopReviewed = 0;
  for (const doc of sopDocs) {
    if (!doc.lastReviewedAt) continue;
    const intervalDays = doc.reviewIntervalDays || 180;
    const ageDays = (now.getTime() - new Date(doc.lastReviewedAt).getTime()) / MS_PER_DAY;
    if (ageDays <= intervalDays) {
      sopReviewed += 1;
    }
  }
  const sopApplicable = sopDocs.length > 0;
  const sopScore = sopApplicable ? Math.round((sopReviewed / sopDocs.length) * 100) : null;

  // 4. Contact Ownership (15%)
  let ownedContacts = 0;
  let unownedContacts = 0;
  let inactiveOwnerContacts = 0;
  let noBackupContacts = 0;
  let invalidPositionContacts = 0;

  for (const contact of snap.contacts) {
    const cls = classifyContactContinuity(contact, {
      activeMemberUserIds: snap.activeMemberUserIds,
      activePositionHolderCounts: snap.activePositionHolderCounts,
      positionById: snap.positionById,
      now,
    });
    if (cls.ownerValid) ownedContacts += 1;
    else if (!contact.ownerUserId) unownedContacts += 1;
    else inactiveOwnerContacts += 1;

    if (cls.missingBackup) noBackupContacts += 1;
    if (!cls.linkedPositionValid) invalidPositionContacts += 1;
  }
  const contactApplicable = snap.contacts.length > 0;
  const contactScore = contactApplicable
    ? Math.round((ownedContacts / snap.contacts.length) * 100)
    : null;

  // 5. Task Closure (15%) — ONLY DONE is closed; REVIEW/TODO/IN_PROGRESS/BLOCKED are open
  const doneTasksCount = snap.termTasks.filter((t) => t.status === 'DONE').length;
  const taskApplicable = snap.termTasks.length > 0;
  const taskScore = taskApplicable
    ? Math.round((doneTasksCount / snap.termTasks.length) * 100)
    : null;

  const components = {
    positionCoverage: {
      score: posScore,
      weight: READINESS_WEIGHTS.positionCoverage,
      numerator: posCovered,
      denominator: activePositions.length,
      applicable: posApplicable,
      explanation: posApplicable
        ? `${posCovered} of ${activePositions.length} active positions have a valid assignee for ${snap.targetTerm.name}.`
        : 'No active positions or academic term configured for position coverage.',
    },
    handoverCompleteness: {
      score: handoverScore,
      weight: READINESS_WEIGHTS.handoverCompleteness,
      numerator: handoverEarned,
      denominator: handoverTotalCriteria,
      applicable: handoverApplicable,
      missingDetails: handoverMissingDetails,
      explanation: handoverApplicable
        ? `${handoverEarned} of ${handoverTotalCriteria} substantive section and reference checks completed across ${inScopeHandovers.length} handover(s).`
        : 'No handover packages in scope for the selected academic term.',
    },
    sopReviewCoverage: {
      score: sopScore,
      weight: READINESS_WEIGHTS.sopReviewCoverage,
      numerator: sopReviewed,
      denominator: sopDocs.length,
      applicable: sopApplicable,
      explanation: sopApplicable
        ? `${sopReviewed} of ${sopDocs.length} SOPs/playbooks have an active, non-expired formal review.`
        : 'No SOP or playbook documents recorded yet.',
    },
    contactOwnership: {
      score: contactScore,
      weight: READINESS_WEIGHTS.contactOwnership,
      numerator: ownedContacts,
      denominator: snap.contacts.length,
      applicable: contactApplicable,
      breakdown: {
        unowned: unownedContacts,
        inactiveOrDepartedOwner: inactiveOwnerContacts,
        withoutBackup: noBackupContacts,
        invalidPositionLinks: invalidPositionContacts,
      },
      explanation: contactApplicable
        ? `${ownedContacts} of ${snap.contacts.length} partner/vendor contacts have a verified active owner.`
        : 'No external partner or vendor contacts recorded.',
    },
    taskClosure: {
      score: taskScore,
      weight: READINESS_WEIGHTS.taskClosure,
      numerator: doneTasksCount,
      denominator: snap.termTasks.length,
      applicable: taskApplicable,
      explanation: taskApplicable
        ? `${doneTasksCount} of ${snap.termTasks.length} tasks in ${snap.targetTerm?.name || 'selected term'} are closed (DONE).`
        : 'No event tasks exist for the selected academic term.',
    },
  };

  let applicableWeight = 0;
  let weightedSum = 0;
  for (const comp of Object.values(components)) {
    if (comp.applicable && comp.score !== null) {
      applicableWeight += comp.weight;
      weightedSum += comp.score * comp.weight;
    }
  }

  let overallScore = null;
  let status = 'INSUFFICIENT_DATA';
  if (applicableWeight > 0) {
    overallScore = Math.round(weightedSum / applicableWeight);
    if (overallScore >= READINESS_THRESHOLDS.READY_MIN) status = 'READY';
    else if (overallScore >= READINESS_THRESHOLDS.NEEDS_ATTENTION_MIN) status = 'NEEDS_ATTENTION';
    else status = 'AT_RISK';
  }

  return {
    score: overallScore,
    status,
    scoringVersion: CONTINUITY_SCORING_VERSION,
    weights: READINESS_WEIGHTS,
    thresholds: READINESS_THRESHOLDS,
    academicTerm: snap.targetTerm
      ? { id: snap.targetTerm._id, name: snap.targetTerm.name }
      : null,
    components,
    dataCoverage: applicableWeight,
    calculatedAt: now.toISOString(),
    methodologyNote:
      'Measures recorded institutional continuity coverage across persisted workspace records; does not measure member performance.',
  };
}

/**
 * Position-level handover completeness & transition tracker.
 */
export async function calculatePositionHandoverCompleteness(
  club,
  { academicTermId = null, now = new Date() } = {}
) {
  const snap = await loadClubContinuitySnapshot(club, { academicTermId, now });
  const activePositions = snap.positions.filter((p) => p.isActive !== false);
  const soonCutoff = new Date(now.getTime() + EXPIRING_SOON_DAYS * MS_PER_DAY);

  const hasClubContacts = snap.contacts.length > 0;
  const hasClubPlaybooks = snap.knowledgeItems.some((k) => SOP_REVIEW_CATEGORIES.has(k.category));

  const handoverIds = snap.handovers.map((h) => h._id);
  const handoverAttCounts = handoverIds.length
    ? await Attachment.aggregate([
        {
          $match: {
            clubId: club._id,
            parentType: 'HANDOVER',
            parentId: { $in: handoverIds },
            status: 'AVAILABLE',
          },
        },
        { $group: { _id: '$parentId', count: { $sum: 1 } } },
      ])
    : [];
  const attCountByHandover = new Map(handoverAttCounts.map((r) => [toIdStr(r._id), r.count]));

  const items = activePositions.map((pos) => {
    const posId = toIdStr(pos._id);
    const activeHolders = snap.activeHoldersByPos.get(posId) || [];
    const nextHolders = snap.nextTermHoldersByPos.get(posId) || [];
    const currentHolderAssign = activeHolders[0] || null;
    const currentHolderId = toIdStr(currentHolderAssign?.userId);

    // Next distinct incoming assignee in nextTerm or separate incoming assignment
    const incomingAssign =
      nextHolders.find((a) => toIdStr(a.userId) !== currentHolderId) ||
      nextHolders[0] ||
      null;

    // Match handover for this position scoped cleanly
    const matchedHandover = snap.handovers
      .filter((h) => {
        if (toIdStr(h.positionId) !== posId) return false;
        if (!snap.targetTerm) return true;
        return (
          toIdStr(h.fromTermId?._id || h.fromTermId) === toIdStr(snap.targetTerm._id) ||
          toIdStr(h.toTermId?._id || h.toTermId) === toIdStr(snap.targetTerm._id)
        );
      })
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))[0] || null;

    const evalRes = matchedHandover
      ? evaluateHandoverContinuity(matchedHandover, { hasClubContacts, hasClubPlaybooks })
      : null;

    const isExpiringSoon = activeHolders.some(
      (a) => a.effectiveTo && new Date(a.effectiveTo) <= soonCutoff
    );
    const hasEndedHistoric = snap.assignments.some(
      (a) => toIdStr(a.positionId) === posId && a.status === 'ENDED'
    );
    const hasTransitionScheduled = Boolean(
      matchedHandover || incomingAssign || isExpiringSoon || (activeHolders.length === 0 && (pos.isCritical || hasEndedHistoric))
    );

    const missingInfo = [];
    if (activeHolders.length === 0) missingInfo.push('No active current holder');
    if (hasTransitionScheduled && !incomingAssign && !matchedHandover?.incomingLeaderId) {
      missingInfo.push('Missing incoming holder');
    }
    if (hasTransitionScheduled && !matchedHandover) {
      missingInfo.push('Handover package not initiated');
    } else if (evalRes) {
      if (evalRes.missingSections.length > 0) {
        missingInfo.push(`${evalRes.missingSections.length} section(s) incomplete`);
      }
      if (evalRes.missingReferences.length > 0) {
        missingInfo.push('Missing linked playbooks or contacts');
      }
    }

    let transitionState;
    if (!hasTransitionScheduled) {
      transitionState = activeHolders.length === 0 && pos.isCritical ? 'MISSING_INCOMING_HOLDER' : 'NO_APPLICABLE_TRANSITION';
    } else if (!incomingAssign && !matchedHandover?.incomingLeaderId) {
      transitionState = 'MISSING_INCOMING_HOLDER';
    } else if (!matchedHandover) {
      transitionState = 'MISSING_HANDOVER';
    } else if (evalRes.completenessPct === 100 && (incomingAssign || matchedHandover.incomingLeaderId)) {
      transitionState = 'FULLY_READY';
    } else if (evalRes.completenessPct >= 50) {
      transitionState = 'IN_PROGRESS';
    } else {
      transitionState = 'INCOMPLETE_HANDOVER';
    }

    return {
      positionId: pos._id,
      positionName: pos.name,
      isCritical: Boolean(pos.isCritical),
      isLeadership: Boolean(pos.isLeadership),
      department: pos.departmentId ? snap.departmentById.get(toIdStr(pos.departmentId)) || null : null,
      currentHolders: activeHolders.map((h) => ({
        userId: h.userId?._id || h.userId,
        fullName: h.userId?.fullName || 'Member',
        effectiveTo: h.effectiveTo || null,
      })),
      incomingAssignee: incomingAssign
        ? {
            userId: incomingAssign.userId?._id || incomingAssign.userId,
            fullName: incomingAssign.userId?.fullName || 'Member',
            effectiveFrom: incomingAssign.effectiveFrom || null,
          }
        : matchedHandover?.incomingLeaderId
        ? {
            userId: matchedHandover.incomingLeaderId._id || matchedHandover.incomingLeaderId,
            fullName: matchedHandover.incomingLeaderId.fullName || 'Incoming Assignee',
          }
        : null,
      handover: matchedHandover
        ? {
            _id: matchedHandover._id,
            status: matchedHandover.status,
            linkedPlaybooksCount: matchedHandover.sections?.reusablePlaybooks?.playbookIds?.length || 0,
            linkedContactsCount: matchedHandover.sections?.contactsAndPartners?.contactIds?.length || 0,
            attachmentsCount: attCountByHandover.get(toIdStr(matchedHandover._id)) || 0,
            populatedSectionsCount: evalRes.populatedSectionsCount,
            totalSections: evalRes.totalSections,
            missingSections: evalRes.missingSections,
            missingReferences: evalRes.missingReferences,
          }
        : null,
      completenessPercentage: evalRes ? evalRes.completenessPct : 0,
      transitionState,
      missingInformation: missingInfo,
    };
  });

  return {
    academicTerm: snap.targetTerm
      ? { id: snap.targetTerm._id, name: snap.targetTerm.name }
      : null,
    positions: items,
  };
}

/**
 * Compute deterministic, deduplicated continuity alerts cleanly on demand.
 */
export async function getClubContinuityAlerts(
  club,
  { academicTermId = null, canViewContacts = false, now = new Date() } = {}
) {
  const snap = await loadClubContinuitySnapshot(club, { academicTermId, now });
  const soonCutoff = new Date(now.getTime() + EXPIRING_SOON_DAYS * MS_PER_DAY);
  const alertsById = new Map();

  // 1. Bus-Factor Position Risks + 2. Vacant Critical Role Alerts
  for (const pos of snap.positions) {
    if (pos.isActive === false) continue;
    const posId = toIdStr(pos._id);
    const activeHolders = snap.activeHoldersByPos.get(posId) || [];
    const uniqueHolderIds = Array.from(new Set(activeHolders.map((h) => toIdStr(h.userId))));
    const nextHolders = snap.nextTermHoldersByPos.get(posId) || [];
    const dept = pos.departmentId ? snap.departmentById.get(toIdStr(pos.departmentId)) || null : null;

    const hasDistinctNextHolder = nextHolders.some((n) => !uniqueHolderIds.includes(toIdStr(n.userId)));
    const earliestExpiry = activeHolders
      .map((a) => (a.effectiveTo ? new Date(a.effectiveTo) : null))
      .filter(Boolean)
      .sort((a, b) => a - b)[0] || null;
    const expiringSoon = Boolean(earliestExpiry && earliestExpiry <= soonCutoff);

    // Vacant Critical Role (only when explicitly marked isCritical: true)
    if (pos.isCritical === true) {
      if (uniqueHolderIds.length === 0) {
        alertsById.set(`VACANT_CRITICAL_POSITION:${posId}`, {
          id: `VACANT_CRITICAL_POSITION:${posId}`,
          category: 'VACANT_CRITICAL_ROLE',
          severity: 'CRITICAL',
          sourceType: 'ClubPosition',
          sourceId: pos._id,
          positionId: pos._id,
          positionName: pos.name,
          department: dept ? { _id: dept._id, name: dept.name } : null,
          currentHolder: null,
          assignmentExpiry: null,
          academicTerm: snap.targetTerm ? { id: snap.targetTerm._id, name: snap.targetTerm.name } : null,
          title: `Vacant critical position: ${pos.name}`,
          description: `${pos.name} is marked critical and currently has no active assigned holder.`,
          suggestedAction: `Assign a verified active member to ${pos.name} in Members or Structure.`,
        });
      } else if (expiringSoon && !hasDistinctNextHolder) {
        const holder = activeHolders[0];
        alertsById.set(`VACANT_CRITICAL_POSITION:${posId}`, {
          id: `VACANT_CRITICAL_POSITION:${posId}`,
          category: 'VACANT_CRITICAL_ROLE',
          severity: 'HIGH',
          sourceType: 'ClubPosition',
          sourceId: pos._id,
          positionId: pos._id,
          positionName: pos.name,
          department: dept ? { _id: dept._id, name: dept.name } : null,
          currentHolder: {
            userId: holder.userId?._id || holder.userId,
            fullName: holder.userId?.fullName || 'Current Holder',
          },
          assignmentExpiry: earliestExpiry,
          academicTerm: snap.targetTerm ? { id: snap.targetTerm._id, name: snap.targetTerm.name } : null,
          title: `Expiring critical position with no successor: ${pos.name}`,
          description: `Current assignment for ${pos.name} expires on ${earliestExpiry.toISOString().slice(0, 10)} without an incoming assignee.`,
          suggestedAction: `Assign an incoming holder and initiate a handover for ${pos.name}.`,
        });
      }
    }

    // Bus-Factor Position Risk: maxHolders === 1 & single active holder & no incoming successor
    if (pos.maxHolders === 1 && uniqueHolderIds.length === 1 && !hasDistinctNextHolder) {
      const holder = activeHolders[0];
      alertsById.set(`BUS_FACTOR_POSITION:${posId}`, {
        id: `BUS_FACTOR_POSITION:${posId}`,
        category: 'BUS_FACTOR',
        subType: 'SINGLE_HOLDER_POSITION',
        severity: pos.isCritical ? 'HIGH' : 'MEDIUM',
        sourceType: 'ClubPosition',
        sourceId: pos._id,
        positionId: pos._id,
        positionName: pos.name,
        department: dept ? { _id: dept._id, name: dept.name } : null,
        currentHolder: {
          userId: holder.userId?._id || holder.userId,
          fullName: holder.userId?.fullName || 'Current Holder',
        },
        incomingHolder: null,
        assignmentTerm: holder.academicTermId?.name || snap.targetTerm?.name || null,
        assignmentExpiry: earliestExpiry,
        title: `Single-holder bus factor: ${pos.name}`,
        description: `${pos.name} (max 1 holder) relies on one individual with no designated incoming successor.`,
        suggestedAction: `Designate an incoming assignee or document backup handover instructions.`,
      });
    }
  }

  // 3. Orphaned Contacts & Bus-Factor Single-Owner Contacts (never expose raw contact PII unless permitted)
  for (const contact of snap.contacts) {
    const cid = toIdStr(contact._id);
    const cls = classifyContactContinuity(contact, {
      activeMemberUserIds: snap.activeMemberUserIds,
      activePositionHolderCounts: snap.activePositionHolderCounts,
      positionById: snap.positionById,
      now,
    });

    if (cls.isOrphaned) {
      alertsById.set(`ORPHANED_CONTACT:${cid}`, {
        id: `ORPHANED_CONTACT:${cid}`,
        category: 'ORPHANED_CONTACT',
        severity: 'HIGH',
        sourceType: 'Contact',
        sourceId: contact._id,
        contactName: contact.organizationName,
        contactType: contact.contactType,
        reasons: cls.reasons,
        title: `Orphaned partner relationship: ${contact.organizationName}`,
        description: `Partner/vendor relationship "${contact.organizationName}" lacks a valid active primary owner or healthy position link.`,
        suggestedAction: 'Reassign an active club owner and backup owner in the Directory.',
      });
    } else if (cls.missingBackup) {
      alertsById.set(`BUS_FACTOR_CONTACT:${cid}`, {
        id: `BUS_FACTOR_CONTACT:${cid}`,
        category: 'BUS_FACTOR',
        subType: 'SINGLE_OWNER_CONTACT',
        severity: 'LOW',
        sourceType: 'Contact',
        sourceId: contact._id,
        contactName: contact.organizationName,
        contactType: contact.contactType,
        ownerName: canViewContacts ? contact.ownerUserId?.fullName || null : null,
        reasons: cls.reasons,
        title: `Single-owner contact without backup: ${contact.organizationName}`,
        description: `"${contact.organizationName}" has a single owner and no backup steward.`,
        suggestedAction: 'Add a secondary backup owner in the Directory to prevent relationship loss.',
      });
    }
  }

  // 4. Knowledge / SOP Single-Author Bus-Factor Risks
  for (const doc of snap.knowledgeItems) {
    if (!SOP_REVIEW_CATEGORIES.has(doc.category)) continue;
    const kid = toIdStr(doc._id);
    const contributors = new Set(snap.revisionAuthorsMap.get(kid) || []);
    if (doc.authorId) contributors.add(toIdStr(doc.authorId));

    const ownerPosId = toIdStr(doc.ownerPositionId);
    const ownerPosHasContinuity = Boolean(
      ownerPosId &&
        ((snap.activePositionHolderCounts.get(ownerPosId) || 0) > 1 ||
          (snap.nextTermHoldersByPos.get(ownerPosId) || []).length > 0)
    );

    if (contributors.size <= 1 && !ownerPosHasContinuity) {
      alertsById.set(`BUS_FACTOR_KNOWLEDGE:${kid}`, {
        id: `BUS_FACTOR_KNOWLEDGE:${kid}`,
        category: 'BUS_FACTOR',
        subType: 'SINGLE_AUTHOR_SOP',
        severity: 'MEDIUM',
        sourceType: 'KnowledgeItem',
        sourceId: doc._id,
        documentTitle: doc.title,
        documentCategory: doc.category,
        title: `Single-author SOP without position continuity: ${doc.title}`,
        description: `"${doc.title}" has a single contributing author and no multi-holder or successor-covered owner position.`,
        suggestedAction: 'Link an owner position and conduct a peer review in Organization Memory.',
      });
    }
  }

  const severityRank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  const alerts = Array.from(alertsById.values()).sort(
    (a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) || a.id.localeCompare(b.id)
  );

  return {
    academicTerm: snap.targetTerm
      ? { id: snap.targetTerm._id, name: snap.targetTerm.name }
      : null,
    summary: {
      total: alerts.length,
      critical: alerts.filter((a) => a.severity === 'CRITICAL').length,
      high: alerts.filter((a) => a.severity === 'HIGH').length,
      medium: alerts.filter((a) => a.severity === 'MEDIUM').length,
      low: alerts.filter((a) => a.severity === 'LOW').length,
      vacantCriticalCount: alerts.filter((a) => a.category === 'VACANT_CRITICAL_ROLE').length,
      orphanedContactsCount: alerts.filter((a) => a.category === 'ORPHANED_CONTACT').length,
      busFactorCount: alerts.filter((a) => a.category === 'BUS_FACTOR').length,
    },
    alerts,
  };
}

export async function getDirectoryContinuityReport(club, { canViewContactDetails = true, now = new Date() } = {}) {
  const snap = await loadClubContinuitySnapshot(club, { now });
  const enrichedContacts = snap.contacts.map((contact) => {
    const cls = classifyContactContinuity(contact, {
      activeMemberUserIds: snap.activeMemberUserIds,
      activePositionHolderCounts: snap.activePositionHolderCounts,
      positionById: snap.positionById,
      now,
    });
    const safeContact = canViewContactDetails
      ? contact
      : {
          _id: contact._id,
          contactType: contact.contactType,
          organizationName: contact.organizationName,
          servicesOffered: contact.servicesOffered,
        };
    return {
      ...safeContact,
      continuityRisk: cls,
    };
  });

  const orphaned = enrichedContacts.filter((c) => c.continuityRisk.isOrphaned);
  const withoutBackup = enrichedContacts.filter((c) => c.continuityRisk.missingBackup);

  return {
    summary: {
      totalContacts: enrichedContacts.length,
      orphanedCount: orphaned.length,
      withoutBackupCount: withoutBackup.length,
      healthyCount: enrichedContacts.filter((c) => !c.continuityRisk.isOrphaned && !c.continuityRisk.missingBackup).length,
    },
    contacts: enrichedContacts,
  };
}

/**
 * Generate a strictly read-only, factual outgoing academic-term dossier preview.
 */
export async function generateOutgoingDossierPreview(
  club,
  { outgoingUserId, academicTermId, positionId = null, incomingUserId = null, canViewContacts = true } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(outgoingUserId)) {
    const err = new Error('Outgoing user ID must be a valid identifier.');
    err.statusCode = 400;
    err.code = 'INVALID_OUTGOING_USER';
    throw err;
  }

  const term = await resolveClubTargetTerm(club, academicTermId);
  if (!term) {
    const err = new Error('Academic term is required to generate an outgoing dossier.');
    err.statusCode = 400;
    err.code = 'NO_ACTIVE_ACADEMIC_TERM';
    throw err;
  }

  // Verify outgoing user belongs or belonged to this exact club (never cross-club!)
  const [outgoingUser, outgoingClubMem, outgoingLegacyMem, outgoingAssignments] = await Promise.all([
    User.findById(outgoingUserId).select('_id fullName email department isActive').lean(),
    ClubMembership.findOne({ clubId: club._id, userId: outgoingUserId }).lean(),
    Membership.findOne({ clubId: club._id, userId: outgoingUserId }).lean(),
    ClubPositionAssignment.find({ clubId: club._id, userId: outgoingUserId })
      .populate('positionId', 'name isCritical departmentId')
      .lean(),
  ]);

  if (!outgoingUser || (!outgoingClubMem && !outgoingLegacyMem && outgoingAssignments.length === 0)) {
    const err = new Error('Selected outgoing leader does not belong to this organization.');
    err.statusCode = 400;
    err.code = 'OUTGOING_USER_NOT_IN_CLUB';
    throw err;
  }

  let verifiedPosition = null;
  if (positionId) {
    if (!mongoose.Types.ObjectId.isValid(positionId)) {
      const err = new Error('Invalid position ID.');
      err.statusCode = 400;
      err.code = 'INVALID_POSITION';
      throw err;
    }
    verifiedPosition = await ClubPosition.findOne({ _id: positionId, clubId: club._id, isActive: true }).lean();
    if (!verifiedPosition) {
      const err = new Error('Position does not exist, is inactive, or does not belong to this organization.');
      err.statusCode = 404;
      err.code = 'POSITION_NOT_FOUND';
      throw err;
    }
  }

  let verifiedIncomingUser = null;
  if (incomingUserId) {
    if (!mongoose.Types.ObjectId.isValid(incomingUserId)) {
      const err = new Error('Invalid incoming user ID.');
      err.statusCode = 400;
      err.code = 'INVALID_INCOMING_USER';
      throw err;
    }
    const { activeIds } = await getActiveMemberUserSet(club._id);
    if (!activeIds.has(toIdStr(incomingUserId))) {
      const err = new Error('Incoming successor must be an active member of this organization.');
      err.statusCode = 400;
      err.code = 'INCOMING_MEMBER_INACTIVE';
      throw err;
    }
    verifiedIncomingUser = await User.findById(incomingUserId).select('_id fullName email').lean();
  }

  // Aggregate strictly club-scoped & term-scoped factual provenance
  const [eventsOrganized, allTermEvents, decisionsAuthored, userRevItemIds, contactsManaged, knowledgeDocs] =
    await Promise.all([
      Event.find({
        clubId: club._id,
        academicTermId: term._id,
        leadOrganizerId: outgoingUser._id,
      })
        .select('_id title eventType status startDate endDate venueName retrospective')
        .sort({ startDate: -1 })
        .lean(),
      Event.find({ clubId: club._id, academicTermId: term._id }).select('_id title').lean(),
      Decision.find({
        clubId: club._id,
        academicTermId: term._id,
        recordedById: outgoingUser._id,
      })
        .select('_id title summary outcome meetingDate')
        .sort({ meetingDate: -1 })
        .lean(),
      KnowledgeRevision.distinct('knowledgeItemId', {
        clubId: club._id,
        changedById: outgoingUser._id,
      }),
      Contact.find({
        clubId: club._id,
        $or: [
          { ownerUserId: outgoingUser._id },
          { backupUserId: outgoingUser._id },
          ...(verifiedPosition ? [{ linkedPositionId: verifiedPosition._id }] : []),
        ],
      })
        .populate('ownerUserId', 'fullName isActive')
        .populate('backupUserId', 'fullName isActive')
        .lean(),
      KnowledgeItem.find({
        clubId: club._id,
        isArchived: { $ne: true },
        $or: [
          { authorId: outgoingUser._id },
          { lastReviewedById: outgoingUser._id },
          ...(verifiedPosition ? [{ ownerPositionId: verifiedPosition._id }] : []),
        ],
      })
        .select('_id title category version lastReviewedAt reviewIntervalDays updatedAt ownerPositionId')
        .lean(),
    ]);

  // Include edited knowledge docs from KnowledgeRevision distinct IDs
  const alreadyLoadedKIds = new Set(knowledgeDocs.map((k) => toIdStr(k._id)));
  const extraRevKIds = userRevItemIds.filter((id) => !alreadyLoadedKIds.has(toIdStr(id)));
  if (extraRevKIds.length > 0) {
    const editedDocs = await KnowledgeItem.find({
      _id: { $in: extraRevKIds },
      clubId: club._id,
      isArchived: { $ne: true },
    })
      .select('_id title category version lastReviewedAt reviewIntervalDays updatedAt ownerPositionId')
      .lean();
    knowledgeDocs.push(...editedDocs);
  }

  // Term-scoped tasks assigned to outgoingUser OR attached to verifiedPosition
  const termEventIdList = allTermEvents.map((e) => e._id);
  const eventTitleMap = new Map(allTermEvents.map((e) => [toIdStr(e._id), e.title]));
  const ownerScope = [
    { assigneeId: outgoingUser._id },
    ...(verifiedPosition ? [{ positionId: verifiedPosition._id }] : []),
  ];

  const [relatedEventTasks, relatedProjectTasks] = await Promise.all([
    termEventIdList.length > 0
      ? EventTask.find({
          clubId: club._id,
          eventId: { $in: termEventIdList },
          $or: ownerScope,
        })
          .select('_id title status priority dueDate eventId assigneeId positionId')
          .sort({ dueDate: 1, _id: 1 })
          .lean()
      : Promise.resolve([]),
    ProjectTask.find({
      clubId: club._id,
      academicTermId: term._id,
      $or: ownerScope,
    })
      .populate('projectId', 'title')
      .populate('sourceMeetingId', 'title')
      .select('_id title status priority dueDate projectId sourceMeetingId assigneeId positionId')
      .sort({ dueDate: 1, _id: 1 })
      .lean(),
  ]);

  const relatedTasks = [
    ...relatedEventTasks.map((t) => ({
      ...t,
      _scopeLabel: eventTitleMap.get(toIdStr(t.eventId)) || 'Event',
    })),
    ...relatedProjectTasks.map((t) => ({
      ...t,
      _scopeLabel: t.projectId?.title || t.sourceMeetingId?.title || 'Project / Meeting Action',
    })),
  ];

  const completedTasks = relatedTasks.filter((t) => t.status === 'DONE');
  const openTasks = relatedTasks.filter((t) => t.status !== 'DONE');
  const inProgressTasks = relatedTasks.filter((t) => t.status === 'IN_PROGRESS');
  const reviewTasks = relatedTasks.filter((t) => t.status === 'REVIEW');
  const blockedTasks = relatedTasks.filter((t) => t.status === 'BLOCKED');

  // Available attachments belonging to aggregated Events or KnowledgeItems (never permanent URLs!)
  const eventIdsForAtt = eventsOrganized.map((e) => e._id);
  const knowledgeIdsForAtt = knowledgeDocs.map((k) => k._id);
  const attachmentParents = [];
  if (eventIdsForAtt.length > 0) {
    attachmentParents.push({ parentType: 'EVENT', parentId: { $in: eventIdsForAtt } });
  }
  if (knowledgeIdsForAtt.length > 0) {
    attachmentParents.push({ parentType: 'KNOWLEDGE', parentId: { $in: knowledgeIdsForAtt } });
  }

  const availableAttachments = attachmentParents.length
    ? await Attachment.find({
        clubId: club._id,
        status: 'AVAILABLE',
        $or: attachmentParents,
      })
        .select('_id parentType parentId originalName mimeType sizeBytes createdAt')
        .limit(50)
        .lean()
    : [];

  const now = new Date();
  const docsNeedingReview = knowledgeDocs.filter((doc) => {
    if (!doc.lastReviewedAt) return true;
    const ageDays = (now.getTime() - new Date(doc.lastReviewedAt).getTime()) / MS_PER_DAY;
    return ageDays > (doc.reviewIntervalDays || 180);
  });

  const contactsNeedingReassignment = contactsManaged.filter(
    (c) =>
      toIdStr(c.ownerUserId?._id || c.ownerUserId) === toIdStr(outgoingUser._id) ||
      !c.backupUserId
  );

  const sanitizedContacts = contactsManaged.map((c) => ({
    _id: c._id,
    organizationName: c.organizationName,
    contactType: c.contactType,
    ownerName: c.ownerUserId?.fullName || null,
    backupName: c.backupUserId?.fullName || null,
    needsReassignment:
      toIdStr(c.ownerUserId?._id || c.ownerUserId) === toIdStr(outgoingUser._id),
    ...(canViewContacts ? { primaryContactName: c.primaryContactName || '', email: c.email || '' } : {}),
  }));

  const missingInformation = [];
  if (eventsOrganized.length === 0) missingInformation.push('No led events recorded in this academic term.');
  if (knowledgeDocs.length === 0) missingInformation.push('No SOPs or playbooks authored or linked.');
  if (docsNeedingReview.length > 0) {
    missingInformation.push(`${docsNeedingReview.length} knowledge document(s) require formal review.`);
  }
  if (contactsNeedingReassignment.length > 0) {
    missingInformation.push(`${contactsNeedingReassignment.length} partner contact(s) require ownership transfer or backup.`);
  }
  if (openTasks.length > 0) {
    missingInformation.push(`${openTasks.length} open task(s) (including ${reviewTasks.length} in REVIEW) require rollover or resolution.`);
  }

  const suggestedSections = {
    roleResponsibilities: {
      content: [
        `Transition dossier for ${outgoingUser.fullName} (${verifiedPosition?.name || 'Organization Role'}) covering ${term.name}.`,
        `Recorded ${eventsOrganized.length} led event(s), ${decisionsAuthored.length} recorded decision(s), ${completedTasks.length} completed task(s), and ${openTasks.length} remaining open task(s).`,
      ].join('\n\n'),
      completed: true,
    },
    outstandingTasks: {
      content:
        openTasks.length > 0
          ? `${openTasks.length} open task(s) remain active (${inProgressTasks.length} in progress, ${reviewTasks.length} awaiting review, ${blockedTasks.length} blocked).`
          : 'All term tasks assigned to this role/user are marked DONE.',
      taskList: openTasks.slice(0, 25).map((t) => ({
        task: `[${t.status}] ${t.title} (${t._scopeLabel || 'Task'})`,
        status: t.status,
        deadline: t.dueDate ? new Date(t.dueDate).toISOString().slice(0, 10) : 'No deadline',
      })),
      completed: openTasks.length === 0,
    },
    pendingCommitments: {
      content:
        decisionsAuthored.length > 0
          ? `Recorded ${decisionsAuthored.length} governance decision(s) during ${term.name}. Review outcomes below for ongoing commitments.`
          : 'No executive decisions recorded by this leader during the term.',
      commitments: decisionsAuthored.slice(0, 15).map((d) => ({
        title: d.title,
        party: d.outcome || 'APPROVED',
        notes: d.summary.slice(0, 200),
      })),
      completed: decisionsAuthored.length > 0,
    },
    futureEventSchedules: {
      content:
        eventsOrganized.length > 0
          ? `Led ${eventsOrganized.length} event(s) during ${term.name}.`
          : 'No lead-organized events recorded in this term.',
      schedules: eventsOrganized.slice(0, 15).map((ev) => ({
        eventTitle: `${ev.title} (${ev.status})`,
        tentativeDate: ev.startDate ? new Date(ev.startDate).toISOString().slice(0, 10) : 'TBD',
        venue: ev.venueName || 'Venue TBD',
      })),
      completed: eventsOrganized.length > 0,
    },
    importantDocuments: {
      content:
        availableAttachments.length > 0
          ? `${availableAttachments.length} verified attachment(s) referenced across events and playbooks. Access remains guarded by ClubRelay presigned download authorization.`
          : 'No supporting binary attachments recorded on term events or documents.',
      links: availableAttachments.map((att) => ({
        label: att.originalName,
        url: `/api/v1/clubs/${club._id}/attachments/${att._id}/download`,
        description: `${att.parentType} · ${att.mimeType}`,
      })),
      completed: availableAttachments.length > 0,
    },
    contactsAndPartners: {
      content:
        contactsManaged.length > 0
          ? `${contactsManaged.length} partner/vendor contact(s) associated with this leader or position (${contactsNeedingReassignment.length} needing ownership or backup review).`
          : 'No external vendor or sponsor contacts assigned to this user/position.',
      contactIds: contactsManaged.map((c) => c._id),
      completed: contactsManaged.length > 0,
    },
    reusablePlaybooks: {
      content:
        knowledgeDocs.length > 0
          ? `${knowledgeDocs.length} SOP(s)/playbook(s) authored, edited, or owned (${docsNeedingReview.length} needing review).`
          : 'No SOPs or playbooks linked to this outgoing term.',
      playbookIds: knowledgeDocs.map((k) => k._id),
      completed: knowledgeDocs.length > 0,
    },
    recommendationsAndAdvice: {
      content: eventsOrganized
        .filter((e) => e.retrospective?.whatCouldImprove || e.retrospective?.whatWentWell)
        .map((e) => `${e.title}: ${e.retrospective.whatCouldImprove || e.retrospective.whatWentWell}`)
        .join('\n\n') || '',
      completed: false,
    },
  };

  return {
    club: { _id: club._id, name: club.name },
    academicTerm: { _id: term._id, name: term.name },
    outgoingUser: { _id: outgoingUser._id, fullName: outgoingUser.fullName },
    incomingUser: verifiedIncomingUser
      ? { _id: verifiedIncomingUser._id, fullName: verifiedIncomingUser.fullName }
      : null,
    position: verifiedPosition
      ? { _id: verifiedPosition._id, name: verifiedPosition.name, isCritical: Boolean(verifiedPosition.isCritical) }
      : null,
    summary: {
      eventsCount: eventsOrganized.length,
      decisionsCount: decisionsAuthored.length,
      tasksTotal: relatedTasks.length,
      tasksCompleted: completedTasks.length,
      tasksInProgress: inProgressTasks.length,
      tasksInReview: reviewTasks.length,
      tasksBlocked: blockedTasks.length,
      tasksOpen: openTasks.length,
      contactsCount: contactsManaged.length,
      contactsNeedingReassignment: contactsNeedingReassignment.length,
      knowledgeCount: knowledgeDocs.length,
      knowledgeNeedingReview: docsNeedingReview.length,
      attachmentsCount: availableAttachments.length,
    },
    missingInformation,
    sourceRecords: {
      events: eventsOrganized,
      decisions: decisionsAuthored,
      tasks: relatedTasks.map((t) => ({
        ...t,
        eventTitle: eventTitleMap.get(toIdStr(t.eventId)) || null,
      })),
      contacts: sanitizedContacts,
      knowledge: knowledgeDocs,
      attachments: availableAttachments.map((att) => ({
        _id: att._id,
        parentType: att.parentType,
        parentId: att.parentId,
        originalName: att.originalName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        downloadEndpoint: `/api/v1/clubs/${club._id}/attachments/${att._id}/download`,
      })),
    },
    suggestedSections,
  };
}

/**
 * Create or idempotently refresh an active Handover draft from reviewed dossier data.
 */
export async function createOrUpdateDossierHandoverDraft(
  club,
  {
    actorUserId,
    outgoingUserId,
    incomingUserId,
    academicTermId,
    toTermId = null,
    positionId = null,
    roleHandover = 'CUSTOM_POSITION',
    sectionsOverrides = {},
    canViewContacts = true,
  }
) {
  if (!incomingUserId || toIdStr(incomingUserId) === toIdStr(outgoingUserId)) {
    const err = new Error('A distinct active incoming successor is required to save a handover draft.');
    err.statusCode = 400;
    err.code = 'INVALID_HANDOVER_TARGET';
    throw err;
  }

  const preview = await generateOutgoingDossierPreview(club, {
    outgoingUserId,
    academicTermId,
    positionId,
    incomingUserId,
    canViewContacts,
  });

  const targetToTerm = toTermId
    ? await resolveClubTargetTerm(club, toTermId)
    : preview.academicTerm;

  // Validate any custom contactIds/playbookIds inside sectionsOverrides strictly belong to club._id!
  if (Array.isArray(sectionsOverrides?.contactsAndPartners?.contactIds)) {
    const reqCIds = sectionsOverrides.contactsAndPartners.contactIds;
    if (reqCIds.length > 0) {
      const count = await Contact.countDocuments({ _id: { $in: reqCIds }, clubId: club._id });
      if (count !== new Set(reqCIds.map(String)).size) {
        const err = new Error('One or more contact references do not belong to this organization.');
        err.statusCode = 400;
        err.code = 'INVALID_SOURCE_CONTACT';
        throw err;
      }
    }
  }
  if (Array.isArray(sectionsOverrides?.reusablePlaybooks?.playbookIds)) {
    const reqKIds = sectionsOverrides.reusablePlaybooks.playbookIds;
    if (reqKIds.length > 0) {
      const count = await KnowledgeItem.countDocuments({ _id: { $in: reqKIds }, clubId: club._id });
      if (count !== new Set(reqKIds.map(String)).size) {
        const err = new Error('One or more knowledge references do not belong to this organization.');
        err.statusCode = 400;
        err.code = 'INVALID_SOURCE_KNOWLEDGE';
        throw err;
      }
    }
  }

  const mergedSections = {};
  for (const key of HANDOVER_SECTION_KEYS) {
    mergedSections[key] = {
      ...preview.suggestedSections[key],
      ...(sectionsOverrides?.[key] || {}),
    };
  }

  // Idempotently reuse an existing active draft/in-review handover matching the exact transition scope
  let handover = await Handover.findOne({
    clubId: club._id,
    outgoingLeaderId: preview.outgoingUser._id,
    fromTermId: preview.academicTerm._id,
    positionId: preview.position ? preview.position._id : null,
    status: { $in: ['DRAFT', 'IN_REVIEW'] },
  });

  let createdNew = false;
  if (!handover) {
    createdNew = true;
    handover = new Handover({
      campusId: club.campusId || null,
      clubId: club._id,
      fromTermId: preview.academicTerm._id,
      toTermId: targetToTerm._id,
      outgoingLeaderId: preview.outgoingUser._id,
      incomingLeaderId: preview.incomingUser._id,
      positionId: preview.position ? preview.position._id : null,
      positionTitle: preview.position ? preview.position.name : '',
      roleHandover: preview.position ? 'CUSTOM_POSITION' : roleHandover,
      status: 'DRAFT',
      sections: mergedSections,
    });
  } else {
    handover.incomingLeaderId = preview.incomingUser._id;
    handover.toTermId = targetToTerm._id;
    handover.sections = mergedSections;
  }

  handover.calculateCompletion();
  await handover.save();

  await AuditLog.create({
    campusId: club.campusId || null,
    clubId: club._id,
    actorId: actorUserId,
    action: createdNew ? 'CONTINUITY_DOSSIER_CREATED' : 'CONTINUITY_DOSSIER_UPDATED',
    targetType: 'Handover',
    targetId: handover._id,
    metadata: {
      outgoingUserId: preview.outgoingUser._id,
      incomingUserId: preview.incomingUser._id,
      academicTermId: preview.academicTerm._id,
      positionId: preview.position?._id || null,
    },
  });

  return { handover, preview, createdNew };
}

/**
 * Build deterministic open-task rollover plan scoped strictly to handover's club & fromTermId.
 */
export async function buildTaskRolloverPlan(club, handover, { session = null, now = new Date() } = {}) {
  const fromTermId = toIdStr(handover.fromTermId?._id || handover.fromTermId);
  const toTermId = toIdStr(handover.toTermId?._id || handover.toTermId);
  const outgoingId = toIdStr(handover.outgoingLeaderId?._id || handover.outgoingLeaderId);
  const incomingId = toIdStr(handover.incomingLeaderId?._id || handover.incomingLeaderId);
  const handoverPosId = toIdStr(handover.positionId?._id || handover.positionId);

  const termEvents = await Event.find({
    clubId: club._id,
    academicTermId: fromTermId,
  })
    .select('_id title')
    .session(session || null)
    .lean();

  const eventIds = termEvents.map((e) => e._id);
  const eventTitleMap = new Map(termEvents.map((e) => [toIdStr(e._id), e.title]));
  const ownerScope = [
    { assigneeId: outgoingId },
    ...(handoverPosId ? [{ positionId: handoverPosId }] : []),
  ];

  const [candidateEventTasks, candidateProjectTasks] = await Promise.all([
    eventIds.length > 0
      ? EventTask.find({
          clubId: club._id,
          eventId: { $in: eventIds },
          $or: ownerScope,
        })
          .populate('assigneeId', 'fullName isActive')
          .populate('positionId', 'name isActive')
          .populate('departmentId', 'name')
          .session(session || null)
          .sort({ dueDate: 1, _id: 1 })
          .lean()
      : Promise.resolve([]),
    fromTermId
      ? ProjectTask.find({
          clubId: club._id,
          academicTermId: fromTermId,
          $or: ownerScope,
        })
          .populate('assigneeId', 'fullName isActive')
          .populate('positionId', 'name isActive')
          .populate('departmentId', 'name')
          .populate('projectId', 'title')
          .populate('sourceMeetingId', 'title')
          .session(session || null)
          .sort({ dueDate: 1, _id: 1 })
          .lean()
      : Promise.resolve([]),
  ]);

  const candidateTasks = [
    ...candidateEventTasks.map((t) => ({ ...t, taskKind: 'EVENT' })),
    ...candidateProjectTasks.map((t) => ({ ...t, taskKind: 'PROJECT' })),
  ];

  if (candidateTasks.length === 0) {
    return {
      handoverId: handover._id,
      academicTermId: fromTermId,
      autoReassign: [],
      manualRequired: [],
      completedExcluded: [],
      alreadyRolledOver: [],
      summary: { autoReassignCount: 0, manualRequiredCount: 0, completedExcludedCount: 0, alreadyRolledOverCount: 0 },
    };
  }

  const { activeIds } = await getActiveMemberUserSet(club._id, { session });
  const positionSuccessorMap = new Map();

  // Verify handover position belongs strictly to this club and is active before trusting it
  if (handoverPosId && incomingId && activeIds.has(incomingId) && incomingId !== outgoingId) {
    const [activeHandoverPos, incomingUser] = await Promise.all([
      ClubPosition.findOne({ _id: handoverPosId, clubId: club._id, isActive: true })
        .select('_id')
        .session(session || null)
        .lean(),
      User.findOne({ _id: incomingId, isActive: true })
        .select('_id fullName')
        .session(session || null)
        .lean(),
    ]);
    if (activeHandoverPos && incomingUser) {
      positionSuccessorMap.set(handoverPosId, incomingUser);
    }
  }

  // Resolve any other same-club positions referenced by candidate tasks for target toTerm
  const distinctTaskPosIds = Array.from(
    new Set(
      candidateTasks
        .map((t) => toIdStr(t.positionId?._id || t.positionId))
        .filter((pid) => pid && !positionSuccessorMap.has(pid))
    )
  );

  if (distinctTaskPosIds.length > 0 && toTermId) {
    const nextAssignments = await ClubPositionAssignment.find({
      clubId: club._id,
      positionId: { $in: distinctTaskPosIds },
      academicTermId: toTermId,
      status: 'ACTIVE',
      $or: [{ effectiveTo: null }, { effectiveTo: { $gt: now } }],
    })
      .populate('userId', '_id fullName isActive')
      .session(session || null)
      .lean();

    for (const assign of nextAssignments) {
      const pid = toIdStr(assign.positionId);
      const uid = toIdStr(assign.userId?._id || assign.userId);
      if (uid && uid !== outgoingId && activeIds.has(uid) && assign.userId?.isActive !== false) {
        if (!positionSuccessorMap.has(pid)) {
          positionSuccessorMap.set(pid, { _id: assign.userId._id, fullName: assign.userId.fullName });
        }
      }
    }
  }

  const autoReassign = [];
  const manualRequired = [];
  const completedExcluded = [];
  const alreadyRolledOver = [];

  for (const task of candidateTasks) {
    const isProjectTask = task.taskKind === 'PROJECT';
    const item = {
      taskId: task._id,
      taskKind: isProjectTask ? 'PROJECT' : 'EVENT',
      title: task.title,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate || null,
      eventId: isProjectTask ? null : task.eventId,
      projectId: isProjectTask ? task.projectId?._id || task.projectId || null : null,
      sourceMeetingId: isProjectTask ? task.sourceMeetingId?._id || task.sourceMeetingId || null : null,
      eventTitle: isProjectTask
        ? task.projectId?.title || task.sourceMeetingId?.title || 'Project / Meeting Action'
        : eventTitleMap.get(toIdStr(task.eventId)) || 'Event',
      currentAssignee: task.assigneeId
        ? { _id: task.assigneeId._id || task.assigneeId, fullName: task.assigneeId.fullName || 'Assignee' }
        : null,
      position: task.positionId
        ? { _id: task.positionId._id || task.positionId, name: task.positionId.name || 'Position' }
        : null,
      department: task.departmentId
        ? { _id: task.departmentId._id || task.departmentId, name: task.departmentId.name || 'Department' }
        : null,
    };

    if (task.status === 'DONE') {
      completedExcluded.push({ ...item, reason: 'ALREADY_DONE' });
      continue;
    }

    if (toIdStr(task.rolloverMetadata?.lastRolloverHandoverId) === toIdStr(handover._id)) {
      alreadyRolledOver.push(item);
      continue;
    }

    const taskPosId = toIdStr(task.positionId?._id || task.positionId);
    const successor = taskPosId ? positionSuccessorMap.get(taskPosId) || null : null;

    if (taskPosId && successor && toIdStr(successor._id) !== outgoingId) {
      autoReassign.push({
        ...item,
        targetAssignee: successor,
        reason: 'VERIFIED_POSITION_SUCCESSOR',
      });
    } else {
      manualRequired.push({
        ...item,
        reason: !taskPosId
          ? 'NO_POSITION_ASSOCIATION'
          : 'NO_VERIFIED_POSITION_SUCCESSOR',
      });
    }
  }

  return {
    handoverId: handover._id,
    academicTermId: fromTermId,
    autoReassign,
    manualRequired,
    completedExcluded,
    alreadyRolledOver,
    summary: {
      autoReassignCount: autoReassign.length,
      manualRequiredCount: manualRequired.length,
      completedExcludedCount: completedExcluded.length,
      alreadyRolledOverCount: alreadyRolledOver.length,
    },
  };
}

async function executeExplicitTaskDecision({
  club,
  handover,
  entry,
  decision,
  actorUserId,
  activeIds,
  session,
  now,
}) {
  const prevId = entry.currentAssignee?._id || null;
  const TaskModel = entry.taskKind === 'PROJECT' ? ProjectTask : EventTask;

  if (decision.action === 'REASSIGN_MANUAL') {
    const targetUserId = decision.targetUserId;
    if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId) || !activeIds.has(String(targetUserId))) {
      const err = new Error('Manual rollover target must be an active member of this organization.');
      err.statusCode = 400;
      err.code = 'INVALID_ROLLOVER_TARGET';
      throw err;
    }

    const activeTargetUser = await User.exists({ _id: targetUserId, isActive: true }).session(session);
    if (!activeTargetUser) {
      const err = new Error('Manual rollover target account is inactive.');
      err.statusCode = 400;
      err.code = 'INVALID_ROLLOVER_TARGET';
      throw err;
    }

    const updated = await TaskModel.findOneAndUpdate(
      {
        _id: entry.taskId,
        clubId: club._id,
        status: { $ne: 'DONE' },
        'rolloverMetadata.lastRolloverHandoverId': { $ne: handover._id },
      },
      {
        $set: {
          assigneeId: targetUserId,
          rolloverMetadata: {
            lastRolloverHandoverId: handover._id,
            rolledOverAt: now,
            rolledOverFromUserId: prevId,
            rolledOverToUserId: targetUserId,
            positionId: entry.position?._id || null,
          },
        },
        $push: {
          assignmentHistory: {
            previousAssigneeId: prevId,
            newAssigneeId: targetUserId,
            changedById: actorUserId,
            handoverId: handover._id,
            reason: 'Manual rollover decision at handover completion',
            changedAt: now,
          },
        },
      },
      { new: true, session }
    );

    if (updated) {
      const link =
        entry.taskKind === 'PROJECT'
          ? updated.projectId
            ? `/clubs/${club._id}/projects/${updated.projectId}`
            : updated.sourceMeetingId
            ? `/clubs/${club._id}/meetings/${updated.sourceMeetingId}`
            : '/my-work'
          : `/clubs/${club._id}/events/${updated.eventId}`;
      await Notification.create(
        [
          {
            campusId: club.campusId || null,
            userId: targetUserId,
            title: 'Task Reassigned via Handover',
            message: `Task "${updated.title}" was assigned to you during leadership handover.`,
            type: 'TASK',
            link,
          },
        ],
        { session }
      );
      return {
        taskId: updated._id,
        taskKind: entry.taskKind || 'EVENT',
        action: 'REASSIGN_MANUAL',
        previousAssigneeId: prevId,
        newAssigneeId: targetUserId,
        statusPreserved: updated.status,
      };
    }
    return null;
  }

  if (decision.action === 'UNASSIGN') {
    const updated = await TaskModel.findOneAndUpdate(
      {
        _id: entry.taskId,
        clubId: club._id,
        status: { $ne: 'DONE' },
        'rolloverMetadata.lastRolloverHandoverId': { $ne: handover._id },
      },
      {
        $set: {
          assigneeId: null,
          rolloverMetadata: {
            lastRolloverHandoverId: handover._id,
            rolledOverAt: now,
            rolledOverFromUserId: prevId,
            rolledOverToUserId: null,
            positionId: entry.position?._id || null,
          },
        },
        $push: {
          assignmentHistory: {
            previousAssigneeId: prevId,
            newAssigneeId: null,
            changedById: actorUserId,
            handoverId: handover._id,
            reason: 'Unassigned cleanly during handover completion',
            changedAt: now,
          },
        },
      },
      { new: true, session }
    );

    return updated
      ? {
          taskId: updated._id,
          taskKind: entry.taskKind || 'EVENT',
          action: 'UNASSIGN',
          previousAssigneeId: prevId,
          newAssigneeId: null,
          statusPreserved: updated.status,
        }
      : null;
  }

  // KEEP_OPEN: record attributable handover review metadata without changing assignee or status
  const updated = await TaskModel.findOneAndUpdate(
    {
      _id: entry.taskId,
      clubId: club._id,
      status: { $ne: 'DONE' },
      'rolloverMetadata.lastRolloverHandoverId': { $ne: handover._id },
    },
    {
      $set: {
        rolloverMetadata: {
          lastRolloverHandoverId: handover._id,
          rolledOverAt: now,
          rolledOverFromUserId: prevId,
          rolledOverToUserId: prevId,
          positionId: entry.position?._id || null,
        },
      },
      $push: {
        assignmentHistory: {
          previousAssigneeId: prevId,
          newAssigneeId: prevId,
          changedById: actorUserId,
          handoverId: handover._id,
          reason: 'Kept open on existing assignee per explicit executive decision',
          changedAt: now,
        },
      },
    },
    { new: true, session }
  );

  return updated
    ? {
        taskId: updated._id,
        taskKind: entry.taskKind || 'EVENT',
        action: 'KEEP_OPEN',
        previousAssigneeId: prevId,
        newAssigneeId: prevId,
        statusPreserved: updated.status,
      }
    : null;
}

/**
 * Execute transactional open-task rollover inside completeHandover MongoDB session.
 */
export async function applyTransactionalTaskRollover({
  club,
  handover,
  actorUserId,
  decisions = [],
  session,
  now = new Date(),
}) {
  const plan = await buildTaskRolloverPlan(club, handover, { session, now });
  const eligibleEntries = [...plan.autoReassign, ...plan.manualRequired];
  const eligibleByTaskId = new Map(eligibleEntries.map((e) => [String(e.taskId), e]));

  const decisionMap = new Map();
  for (const d of decisions || []) {
    const tid = String(d?.taskId || '');
    if (!mongoose.Types.ObjectId.isValid(tid) || !eligibleByTaskId.has(tid)) {
      const err = new Error('Rollover decision references a task that is closed or outside this handover scope.');
      err.statusCode = 400;
      err.code = 'INVALID_ROLLOVER_DECISION';
      throw err;
    }
    if (decisionMap.has(tid)) {
      const err = new Error('Duplicate rollover decision submitted for the same task.');
      err.statusCode = 400;
      err.code = 'DUPLICATE_ROLLOVER_DECISION';
      throw err;
    }
    decisionMap.set(tid, d);
  }

  const unresolvedWithoutDecision = plan.manualRequired.filter(
    (t) => !decisionMap.has(String(t.taskId))
  );

  if (unresolvedWithoutDecision.length > 0) {
    const err = new Error(
      `${unresolvedWithoutDecision.length} open task(s) lack a verified position successor and require an explicit rollover decision.`
    );
    err.statusCode = 409;
    err.code = 'UNRESOLVED_ROLLOVER_TASKS';
    err.details = { unresolvedTasks: unresolvedWithoutDecision };
    throw err;
  }

  const { activeIds } = await getActiveMemberUserSet(club._id, { session });
  const reassignedResults = [];
  const manualDecisionResults = [];

  // 1. Safe automatic transfers (with DB-verified active ClubPositionAssignment in target term)
  for (const entry of plan.autoReassign) {
    const customDecision = decisionMap.get(String(entry.taskId));
    if (customDecision) {
      const decided = await executeExplicitTaskDecision({
        club,
        handover,
        entry,
        decision: customDecision,
        actorUserId,
        activeIds,
        session,
        now,
      });
      if (decided) manualDecisionResults.push(decided);
      continue;
    }

    const targetId = entry.targetAssignee._id;
    const prevId = entry.currentAssignee?._id || null;

    // Verify inside the active transaction that targetId holds an active position assignment for this club, position & toTermId
    const verifiedAssignment = await ClubPositionAssignment.exists({
      clubId: club._id,
      userId: targetId,
      positionId: entry.position._id,
      academicTermId: handover.toTermId,
      status: 'ACTIVE',
      $or: [{ effectiveTo: null }, { effectiveTo: { $gt: now } }],
    }).session(session);

    if (!verifiedAssignment || !activeIds.has(String(targetId))) {
      const err = new Error(
        `Automatic rollover aborted: target successor for "${entry.title}" lacks a verified active position assignment in the transition term.`
      );
      err.statusCode = 409;
      err.code = 'INVALID_ROLLOVER_SUCCESSOR';
      throw err;
    }

    const AutoTaskModel = entry.taskKind === 'PROJECT' ? ProjectTask : EventTask;
    const updated = await AutoTaskModel.findOneAndUpdate(
      {
        _id: entry.taskId,
        clubId: club._id,
        status: { $ne: 'DONE' },
        'rolloverMetadata.lastRolloverHandoverId': { $ne: handover._id },
      },
      {
        $set: {
          assigneeId: targetId,
          rolloverMetadata: {
            lastRolloverHandoverId: handover._id,
            rolledOverAt: now,
            rolledOverFromUserId: prevId,
            rolledOverToUserId: targetId,
            positionId: entry.position._id,
          },
        },
        $push: {
          assignmentHistory: {
            previousAssigneeId: prevId,
            newAssigneeId: targetId,
            changedById: actorUserId,
            handoverId: handover._id,
            reason: `Handover auto-rollover via position ${entry.position.name}`,
            changedAt: now,
          },
        },
      },
      { new: true, session }
    );

    if (updated) {
      reassignedResults.push({
        taskId: updated._id,
        taskKind: entry.taskKind || 'EVENT',
        title: updated.title,
        previousAssigneeId: prevId,
        newAssigneeId: targetId,
        statusPreserved: updated.status,
      });

      const autoLink =
        entry.taskKind === 'PROJECT'
          ? updated.projectId
            ? `/clubs/${club._id}/projects/${updated.projectId}`
            : updated.sourceMeetingId
            ? `/clubs/${club._id}/meetings/${updated.sourceMeetingId}`
            : '/my-work'
          : `/clubs/${club._id}/events/${updated.eventId}`;

      await Notification.create(
        [
          {
            campusId: club.campusId || null,
            userId: targetId,
            title: 'Task Rolled Over via Handover',
            message: `Task "${updated.title}" transferred to you for ${entry.position.name}.`,
            type: 'TASK',
            link: autoLink,
          },
        ],
        { session }
      );
    }
  }

  // 2. Explicit manual decisions for unresolved open tasks
  for (const entry of plan.manualRequired) {
    const decision = decisionMap.get(String(entry.taskId));
    const decided = await executeExplicitTaskDecision({
      club,
      handover,
      entry,
      decision,
      actorUserId,
      activeIds,
      session,
      now,
    });
    if (decided) manualDecisionResults.push(decided);
  }

  if (reassignedResults.length > 0 || manualDecisionResults.length > 0) {
    await AuditLog.create(
      [
        {
          campusId: club.campusId || null,
          clubId: club._id,
          actorId: actorUserId,
          action: 'HANDOVER_TASKS_ROLLED_OVER',
          targetType: 'Handover',
          targetId: handover._id,
          metadata: {
            autoReassignedCount: reassignedResults.length,
            manualHandledCount: manualDecisionResults.length,
            reassignedTaskIds: reassignedResults.map((r) => String(r.taskId)),
            decisions: manualDecisionResults.map((d) => ({
              taskId: String(d.taskId),
              action: d.action,
              newAssigneeId: d.newAssigneeId ? String(d.newAssigneeId) : null,
            })),
          },
        },
      ],
      { session }
    );
  }

  return {
    autoReassignedCount: reassignedResults.length,
    reassignedTasks: reassignedResults,
    manualDecisions: manualDecisionResults,
    unresolvedCount: plan.manualRequired.length,
  };
}
