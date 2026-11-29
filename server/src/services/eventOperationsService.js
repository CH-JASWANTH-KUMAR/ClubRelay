import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  AuditLog,
  Club,
  ClubMembership,
  Event,
  EventRegistration,
  Membership,
  Notification,
  User,
} from '../models/index.js';
import { ACTIVE_CAPACITY_STATUSES } from '../models/EventRegistration.js';
import { enqueueEmail } from './emailService.js';
import { withSerializableTransaction } from './membershipService.js';
import { resolveClubAccess } from './rbacService.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';

const PUBLISHABLE_EVENT_STATUSES = new Set(['APPROVED', 'PLANNING', 'IN_PROGRESS']);

function toIdStr(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
}

export function hashTicketToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function generateTicketTokenPair() {
  const rawToken = `cr_tkt_${crypto.randomBytes(24).toString('hex')}`;
  return {
    rawToken,
    ticketDigest: hashTicketToken(rawToken),
  };
}

function makeHttpError(statusCode, code, message, details = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (details) err.details = details;
  return err;
}

export async function isUserActiveClubMember(userId, clubId, { session = null } = {}) {
  const [customMem, legacyMem] = await Promise.all([
    ClubMembership.findOne({ clubId, userId })
      .select('status')
      .session(session || null)
      .lean(),
    Membership.findOne({ clubId, userId, status: 'ACTIVE' })
      .select('status')
      .session(session || null)
      .lean(),
  ]);

  if (customMem) {
    return customMem.status === 'ACTIVE';
  }
  return Boolean(legacyMem);
}

/**
 * Determine whether caller is an authorized organizer/attendance operator for this event.
 */
export async function resolveEventOrganizerAccess(user, event, { allowCampusAdmin = false, allowAssignedFaculty = false } = {}) {
  const access = await resolveClubAccess(user, event.clubId?._id || event.clubId, {
    allowCampusAdmin,
    allowAssignedFaculty,
  });

  if (!access.allowed) {
    return { access, isOrganizer: false, isReadOnlyOversight: false };
  }

  const isLeadOrganizer =
    access.isActiveMember && toIdStr(event.leadOrganizerId) === toIdStr(user._id);
  const hasOrganizerCap =
    !access.isCampusAdmin &&
    !access.isAssignedFaculty &&
    (access.capabilities.has('events.edit') ||
      access.capabilities.has('events.manage_attendance') ||
      isLeadOrganizer);

  const isReadOnlyOversight =
    Boolean(access.isCampusAdmin || access.isAssignedFaculty) &&
    access.capabilities.has('events.view');

  return {
    access,
    isOrganizer: Boolean(hasOrganizerCap),
    isReadOnlyOversight,
  };
}

/**
 * Validate whether an authenticated user is eligible to inspect/register for an event under current club & event policies.
 */
export async function evaluateEventAudienceEligibility(user, event, club, { session = null, now = new Date() } = {}) {
  if (!user || user.isActive === false) {
    return { eligible: false, statusCode: 403, code: 'FORBIDDEN', message: 'Active account required.' };
  }

  if (!club || club.status !== 'ACTIVE') {
    return {
      eligible: false,
      statusCode: 403,
      code: 'CLUB_NOT_ACTIVE',
      message: 'This organization is not currently active for event registrations.',
    };
  }

  const cfg = event.registrationConfig || {};
  const audiencePolicy = cfg.audiencePolicy || 'CLUB_MEMBERS';
  const isMember = await isUserActiveClubMember(user._id, club._id, { session });

  if (audiencePolicy === 'CLUB_MEMBERS') {
    if (!isMember) {
      return {
        eligible: false,
        statusCode: 403,
        code: 'AUDIENCE_RESTRICTED',
        message: 'Registration for this event is restricted to active organization members.',
      };
    }
  } else if (audiencePolicy === 'CAMPUS_MEMBERS') {
    const userCampusId = toIdStr(user.campusId);
    const eventCampusId = toIdStr(event.campusId || club.campusId);
    const sameCampus = Boolean(eventCampusId && userCampusId && eventCampusId === userCampusId);
    if (!sameCampus && !isMember) {
      return {
        eligible: false,
        statusCode: 403,
        code: 'AUDIENCE_RESTRICTED',
        message: 'Registration for this event is restricted to verified members of the host campus.',
      };
    }
  } else if (audiencePolicy === 'PUBLIC') {
    if ((club.visibility === 'PRIVATE' || club.visibility === 'INVITE_ONLY') && !isMember) {
      return {
        eligible: false,
        statusCode: 403,
        code: 'AUDIENCE_RESTRICTED',
        message: 'Private organization events are restricted to organization members.',
      };
    }
  }

  if (!PUBLISHABLE_EVENT_STATUSES.has(event.status)) {
    return {
      eligible: false,
      statusCode: 409,
      code: 'EVENT_NOT_OPEN_FOR_REGISTRATION',
      message: `Event is currently in '${event.status}' status and is not open for registration.`,
    };
  }

  if (!cfg.enabled) {
    return {
      eligible: false,
      statusCode: 409,
      code: 'REGISTRATION_CLOSED',
      message: 'Registration has not been enabled for this event.',
    };
  }

  if (cfg.registrationOpensAt && now < new Date(cfg.registrationOpensAt)) {
    return {
      eligible: false,
      statusCode: 409,
      code: 'REGISTRATION_NOT_OPEN',
      message: 'Registration window has not opened yet.',
    };
  }

  if (cfg.registrationClosesAt && now > new Date(cfg.registrationClosesAt)) {
    return {
      eligible: false,
      statusCode: 409,
      code: 'REGISTRATION_DEADLINE_PASSED',
      message: 'Registration deadline for this event has passed.',
    };
  }

  return { eligible: true, isMember };
}

/**
 * Compute aggregate operational metrics for an event without leaking attendee PII.
 */
export async function getEventRegistrationSummary(event, { session = null } = {}) {
  const aggQuery = EventRegistration.aggregate([
    { $match: { eventId: new mongoose.Types.ObjectId(event._id), clubId: new mongoose.Types.ObjectId(event.clubId?._id || event.clubId) } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  if (session) aggQuery.session(session);
  const rows = await aggQuery;

  const byStatus = {
    CONFIRMED: 0,
    WAITLISTED: 0,
    CANCELLED: 0,
    ATTENDED: 0,
    NO_SHOW: 0,
  };
  for (const r of rows) {
    if (Object.prototype.hasOwnProperty.call(byStatus, r._id)) {
      byStatus[r._id] = r.count;
    }
  }

  const eligibleConfirmedCount = byStatus.CONFIRMED + byStatus.ATTENDED + byStatus.NO_SHOW;
  const totalRegistrations =
    eligibleConfirmedCount + byStatus.WAITLISTED + byStatus.CANCELLED;
  const attendanceRate =
    eligibleConfirmedCount > 0
      ? Math.round((byStatus.ATTENDED / eligibleConfirmedCount) * 1000) / 10
      : 0;

  const rawCap = event.registrationConfig?.capacity;
  const capacity = rawCap === null || rawCap === undefined ? null : Number(rawCap);
  const remainingCapacity =
    capacity === null ? null : Math.max(0, capacity - eligibleConfirmedCount);

  return {
    totalRegistrations,
    confirmedCount: byStatus.CONFIRMED,
    waitlistedCount: byStatus.WAITLISTED,
    cancelledCount: byStatus.CANCELLED,
    attendedCount: byStatus.ATTENDED,
    noShowCount: byStatus.NO_SHOW,
    eligibleConfirmedCount,
    occupiedSeats: eligibleConfirmedCount,
    attendanceRate,
    capacity,
    remainingCapacity,
    registrationEnabled: Boolean(event.registrationConfig?.enabled),
    waitlistEnabled: Boolean(event.registrationConfig?.waitlistEnabled),
    allowCancellation: event.registrationConfig?.allowCancellation !== false,
    audiencePolicy: event.registrationConfig?.audiencePolicy || 'CLUB_MEMBERS',
    registrationOpensAt: event.registrationConfig?.registrationOpensAt || null,
    registrationClosesAt: event.registrationConfig?.registrationClosesAt || null,
  };
}

/**
 * Send deduplicated lifecycle notification + async encrypted outbox email after commit.
 */
export async function dispatchRegistrationLifecycleComms({
  event,
  club,
  user,
  registrationId,
  lifecycleKey,
  notificationTitle,
  notificationMessage,
  emailTemplate,
}) {
  if (!user?._id) return;
  const uid = toIdStr(user._id);
  const eventId = toIdStr(event._id);
  const clubId = toIdStr(club?._id || event.clubId);
  const regId = registrationId ? toIdStr(registrationId) : 'event';
  const dedupeKey = `event_reg:${eventId}:${uid}:${regId}:${lifecycleKey}`;

  try {
    await Notification.findOneAndUpdate(
      { dedupeKey },
      {
        $setOnInsert: {
          campusId: event.campusId || club?.campusId || null,
          userId: user._id,
          title: notificationTitle,
          message: notificationMessage,
          type: 'EVENT_REGISTRATION',
          link: `/clubs/${clubId}/events/${eventId}`,
          dedupeKey,
          isRead: false,
        },
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    if (err?.code !== 11000) {
      console.error('[EventOps Notification Error]:', err?.message || err);
    }
  }

  if (emailTemplate && user.email && user.isEmailVerified === true && user.isActive !== false) {
    try {
      await enqueueEmail({
        recipient: user.email,
        template: emailTemplate,
        campusId: event.campusId || club?.campusId || null,
        clubId,
        userId: user._id,
        dedupeKey,
        payload: {
          fullName: user.fullName || 'Member',
          eventTitle: event.title,
          clubName: club?.name || 'ClubRelay Organization',
          clubId,
          eventId,
          startDate: event.startDate,
        },
      });
    } catch (err) {
      if (err?.code !== 11000) {
        console.error('[EventOps EmailOutbox Error]:', err?.message || err);
      }
    }
  }
}

/**
 * Configure registration, capacity, waitlist, and audience rules atomically.
 */
export async function updateEventRegistrationConfig({ eventId, actorUser, configInput }) {
  const result = await withSerializableTransaction(async (session) => {
    const event = await Event.findOneAndUpdate(
      { _id: eventId },
      { $inc: { __v: 1 } },
      { new: true, session }
    );

    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found in your workspace.');
    }

    const club = await Club.findById(event.clubId).session(session);
    if (!club) {
      throw makeHttpError(404, 'CLUB_NOT_FOUND', 'Host organization not found.');
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(actorUser, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      throw makeHttpError(
        403,
        'FORBIDDEN',
        'Only authorized event organizers (events.edit or lead organizer) can configure event registration.'
      );
    }

    if (event.status === 'COMPLETED' || event.status === 'ARCHIVED') {
      throw makeHttpError(
        409,
        'EVENT_LOCKED',
        `Cannot modify registration configuration when event is '${event.status}'.`
      );
    }

    const currentCfg = event.registrationConfig || {};
    const nextEnabled =
      configInput.enabled !== undefined ? Boolean(configInput.enabled) : Boolean(currentCfg.enabled);
    const nextCapacity =
      configInput.capacity !== undefined ? configInput.capacity : currentCfg.capacity ?? null;
    const nextWaitlist =
      configInput.waitlistEnabled !== undefined
        ? Boolean(configInput.waitlistEnabled)
        : Boolean(currentCfg.waitlistEnabled);
    const nextAllowCancel =
      configInput.allowCancellation !== undefined
        ? Boolean(configInput.allowCancellation)
        : currentCfg.allowCancellation !== false;
    const nextOpensAt =
      configInput.registrationOpensAt !== undefined
        ? configInput.registrationOpensAt
          ? new Date(configInput.registrationOpensAt)
          : null
        : currentCfg.registrationOpensAt || null;
    const nextClosesAt =
      configInput.registrationClosesAt !== undefined
        ? configInput.registrationClosesAt
          ? new Date(configInput.registrationClosesAt)
          : null
        : currentCfg.registrationClosesAt || null;
    const nextAudience =
      configInput.audiencePolicy !== undefined
        ? configInput.audiencePolicy
        : currentCfg.audiencePolicy || 'CLUB_MEMBERS';

    if (nextAudience === 'PUBLIC' && club.visibility === 'PRIVATE_INVITE_ONLY') {
      throw makeHttpError(
        422,
        'VALIDATION_ERROR',
        'Private invite-only organizations cannot set event registration audience to PUBLIC.'
      );
    }

    if (nextAudience === 'CAMPUS_MEMBERS' && !club.campusId && !event.campusId) {
      throw makeHttpError(
        422,
        'VALIDATION_ERROR',
        'Independent organizations without a parent campus must use CLUB_MEMBERS or PUBLIC audience.'
      );
    }

    if (nextOpensAt && nextClosesAt && nextOpensAt > nextClosesAt) {
      throw makeHttpError(
        422,
        'VALIDATION_ERROR',
        'Registration opening timestamp must be before the closing deadline.'
      );
    }

    const occupiedCount = await EventRegistration.countDocuments({
      eventId: event._id,
      clubId: club._id,
      status: { $in: ACTIVE_CAPACITY_STATUSES },
    }).session(session);

    if (nextCapacity !== null && nextCapacity < occupiedCount) {
      throw makeHttpError(
        409,
        'CAPACITY_BELOW_CONFIRMED',
        `Capacity (${nextCapacity}) cannot be less than already occupied seats (${occupiedCount}).`
      );
    }

    event.registrationConfig = {
      enabled: nextEnabled,
      capacity: nextCapacity,
      waitlistEnabled: nextWaitlist,
      allowCancellation: nextAllowCancel,
      registrationOpensAt: nextOpensAt,
      registrationClosesAt: nextClosesAt,
      audiencePolicy: nextAudience,
    };
    await event.save({ session });

    // If capacity was expanded and event is open + waitlistEnabled, promote earliest waitlisted users up to open capacity
    const promotedRegistrations = [];
    if (
      PUBLISHABLE_EVENT_STATUSES.has(event.status) &&
      event.registrationConfig.enabled &&
      event.registrationConfig.waitlistEnabled
    ) {
      let currentOccupied = occupiedCount;
      while (nextCapacity === null || currentOccupied < nextCapacity) {
        const { ticketDigest } = generateTicketTokenPair();
        const now = new Date();
        const promoted = await EventRegistration.findOneAndUpdate(
          {
            eventId: event._id,
            clubId: club._id,
            status: 'WAITLISTED',
            isActiveRegistration: true,
          },
          {
            $set: {
              status: 'CONFIRMED',
              promotedAt: now,
              promotedById: actorUser._id,
              promotedFromWaitlist: true,
              ticketDigest,
              ticketIssuedAt: now,
            },
          },
          {
            sort: { waitlistEnteredAt: 1, _id: 1 },
            new: true,
            session,
          }
        );
        if (!promoted) break;
        currentOccupied += 1;
        promotedRegistrations.push(promoted);
      }
    }

    await AuditLog.create(
      [
        {
          campusId: event.campusId || null,
          clubId: club._id,
          actorId: actorUser._id,
          action: 'EVENT_REGISTRATION_CONFIG_UPDATED',
          targetType: 'Event',
          targetId: event._id,
          metadata: {
            enabled: event.registrationConfig.enabled,
            capacity: event.registrationConfig.capacity,
            waitlistEnabled: event.registrationConfig.waitlistEnabled,
            allowCancellation: event.registrationConfig.allowCancellation,
            audiencePolicy: event.registrationConfig.audiencePolicy,
            autoPromotedCount: promotedRegistrations.length,
          },
        },
      ],
      { session }
    );

    const summary = await getEventRegistrationSummary(event, { session });
    return { event, club, summary, promotedRegistrations };
  });

  // Dispatch post-commit notifications for any newly promoted attendees
  if (result.promotedRegistrations.length > 0) {
    const promotedUsers = await User.find({
      _id: { $in: result.promotedRegistrations.map((r) => r.userId) },
    })
      .select('_id fullName email isEmailVerified isActive')
      .lean();
    const userMap = new Map(promotedUsers.map((u) => [toIdStr(u._id), u]));
    for (const reg of result.promotedRegistrations) {
      const targetUser = userMap.get(toIdStr(reg.userId));
      await dispatchRegistrationLifecycleComms({
        event: result.event,
        club: result.club,
        user: targetUser,
        registrationId: reg._id,
        lifecycleKey: 'PROMOTED',
        notificationTitle: 'Waitlist Spot Confirmed',
        notificationMessage: `You were promoted from the waitlist to Confirmed for "${result.event.title}".`,
        emailTemplate: 'EVENT_WAITLIST_PROMOTED',
      });
    }
  }

  return result;
}

/**
 * Atomically register an authenticated eligible user (CONFIRMED or WAITLISTED FIFO).
 */
export async function registerUserForEvent({ eventId, user }) {
  const now = new Date();
  let outcome;

  try {
    outcome = await withSerializableTransaction(async (session) => {
      // Lock the parent Event document to serialize concurrent capacity decisions deterministically
      const event = await Event.findOneAndUpdate(
        { _id: eventId },
        { $inc: { __v: 1 } },
        { new: true, session }
      );

      if (!event) {
        throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found in your workspace.');
      }

      const club = await Club.findById(event.clubId).session(session);
      const eligibility = await evaluateEventAudienceEligibility(user, event, club, { session, now });
      if (!eligibility.eligible) {
        throw makeHttpError(eligibility.statusCode, eligibility.code, eligibility.message);
      }

      const existingActive = await EventRegistration.findOne({
        eventId: event._id,
        userId: user._id,
        isActiveRegistration: true,
      }).session(session);

      if (existingActive) {
        throw makeHttpError(
          409,
          'REGISTRATION_CONFLICT',
          `You already have an active '${existingActive.status}' registration for this event.`
        );
      }

      const occupiedCount = await EventRegistration.countDocuments({
        eventId: event._id,
        clubId: club._id,
        status: { $in: ACTIVE_CAPACITY_STATUSES },
      }).session(session);

      const cfg = event.registrationConfig || {};
      const cap = cfg.capacity === null || cfg.capacity === undefined ? null : Number(cfg.capacity);
      const hasOpenSeat = cap === null || occupiedCount < cap;

      if (!hasOpenSeat && !cfg.waitlistEnabled) {
        throw makeHttpError(
          409,
          'EVENT_CAPACITY_REACHED',
          'This event has reached full capacity and waitlisting is disabled.'
        );
      }

      let rawTicket = null;
      let ticketDigest = null;
      let targetStatus = 'CONFIRMED';

      if (hasOpenSeat) {
        const pair = generateTicketTokenPair();
        rawTicket = pair.rawToken;
        ticketDigest = pair.ticketDigest;
      } else {
        targetStatus = 'WAITLISTED';
      }

      const [registration] = await EventRegistration.create(
        [
          {
            campusId: event.campusId || club.campusId || null,
            clubId: club._id,
            eventId: event._id,
            userId: user._id,
            status: targetStatus,
            isActiveRegistration: true,
            registeredAt: now,
            waitlistEnteredAt: targetStatus === 'WAITLISTED' ? now : null,
            ticketDigest,
            ticketIssuedAt: ticketDigest ? now : null,
          },
        ],
        { session }
      );

      await AuditLog.create(
        [
          {
            campusId: event.campusId || club.campusId || null,
            clubId: club._id,
            actorId: user._id,
            action: targetStatus === 'CONFIRMED' ? 'EVENT_REGISTERED' : 'EVENT_WAITLISTED',
            targetType: 'EventRegistration',
            targetId: registration._id,
            metadata: { eventId: event._id.toString(), status: targetStatus },
          },
        ],
        { session }
      );

      const summary = await getEventRegistrationSummary(event, { session });
      return { registration, rawTicket, event, club, summary };
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw makeHttpError(
        409,
        'REGISTRATION_CONFLICT',
        'Duplicate registration detected. Your registration is already active.'
      );
    }
    throw err;
  }

  const sanitizedReg = outcome.registration.toObject();
  delete sanitizedReg.ticketDigest;

  const isConfirmed = outcome.registration.status === 'CONFIRMED';
  await dispatchRegistrationLifecycleComms({
    event: outcome.event,
    club: outcome.club,
    user,
    registrationId: outcome.registration._id,
    lifecycleKey: isConfirmed ? 'CONFIRMED' : 'WAITLISTED',
    notificationTitle: isConfirmed ? 'Event Registration Confirmed' : 'Added to Event Waitlist',
    notificationMessage: isConfirmed
      ? `Your registration for "${outcome.event.title}" is confirmed.`
      : `"${outcome.event.title}" is currently full. You have been placed on the FIFO waitlist.`,
    emailTemplate: isConfirmed ? 'EVENT_REGISTRATION_CONFIRMED' : 'EVENT_WAITLISTED',
  });

  return {
    registration: sanitizedReg,
    ticketCode: outcome.rawTicket,
    summary: outcome.summary,
  };
}

/**
 * Cancel an attendee's active registration and atomically promote earliest FIFO waitlisted user if capacity opens.
 */
export async function cancelAttendeeRegistration({ eventId, user, reason = '' }) {
  const now = new Date();

  const outcome = await withSerializableTransaction(async (session) => {
    const event = await Event.findOneAndUpdate(
      { _id: eventId },
      { $inc: { __v: 1 } },
      { new: true, session }
    );
    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found in your workspace.');
    }

    const club = await Club.findById(event.clubId).session(session);
    const registration = await EventRegistration.findOne({
      eventId: event._id,
      clubId: event.clubId,
      userId: user._id,
      isActiveRegistration: true,
    }).session(session);

    if (!registration) {
      throw makeHttpError(
        404,
        'REGISTRATION_NOT_FOUND',
        'No active registration found for you on this event.'
      );
    }

    if (registration.status === 'ATTENDED' || registration.status === 'NO_SHOW') {
      throw makeHttpError(
        409,
        'INVALID_REGISTRATION_TRANSITION',
        `Cannot cancel a registration after attendance has been marked as '${registration.status}'.`
      );
    }

    if (event.registrationConfig?.allowCancellation === false) {
      throw makeHttpError(
        409,
        'CANCELLATION_DISABLED',
        'Self-service registration cancellation is disabled by the organizer for this event.'
      );
    }

    const wasConfirmed = registration.status === 'CONFIRMED';

    registration.status = 'CANCELLED';
    registration.isActiveRegistration = null;
    registration.cancelledAt = now;
    registration.cancelledById = user._id;
    registration.cancellationReason = String(reason || '').trim().slice(0, 300);
    registration.ticketDigest = null;
    registration.ticketIssuedAt = null;
    await registration.save({ session });

    await AuditLog.create(
      [
        {
          campusId: event.campusId || club?.campusId || null,
          clubId: event.clubId,
          actorId: user._id,
          action: 'EVENT_REGISTRATION_CANCELLED',
          targetType: 'EventRegistration',
          targetId: registration._id,
          metadata: { eventId: event._id.toString(), wasConfirmed },
        },
      ],
      { session }
    );

    let promotedRegistration = null;
    if (
      wasConfirmed &&
      PUBLISHABLE_EVENT_STATUSES.has(event.status) &&
      event.registrationConfig?.enabled &&
      event.registrationConfig?.waitlistEnabled
    ) {
      const cap =
        event.registrationConfig.capacity === null || event.registrationConfig.capacity === undefined
          ? null
          : Number(event.registrationConfig.capacity);

      const occupiedCount = await EventRegistration.countDocuments({
        eventId: event._id,
        clubId: event.clubId,
        status: { $in: ACTIVE_CAPACITY_STATUSES },
      }).session(session);

      if (cap === null || occupiedCount < cap) {
        const { ticketDigest } = generateTicketTokenPair();
        promotedRegistration = await EventRegistration.findOneAndUpdate(
          {
            eventId: event._id,
            clubId: event.clubId,
            status: 'WAITLISTED',
            isActiveRegistration: true,
          },
          {
            $set: {
              status: 'CONFIRMED',
              promotedAt: now,
              promotedFromWaitlist: true,
              ticketDigest,
              ticketIssuedAt: now,
            },
          },
          {
            sort: { waitlistEnteredAt: 1, _id: 1 },
            new: true,
            session,
          }
        );

        if (promotedRegistration) {
          await AuditLog.create(
            [
              {
                campusId: event.campusId || club?.campusId || null,
                clubId: event.clubId,
                actorId: user._id,
                action: 'EVENT_WAITLIST_AUTO_PROMOTED',
                targetType: 'EventRegistration',
                targetId: promotedRegistration._id,
                metadata: {
                  eventId: event._id.toString(),
                  promotedUserId: toIdStr(promotedRegistration.userId),
                  triggeredByCancellationId: registration._id.toString(),
                },
              },
            ],
            { session }
          );
        }
      }
    }

    const summary = await getEventRegistrationSummary(event, { session });
    return { registration, promotedRegistration, event, club, summary };
  });

  // Post-commit communications (never corrupt committed transaction)
  await dispatchRegistrationLifecycleComms({
    event: outcome.event,
    club: outcome.club,
    user,
    registrationId: outcome.registration._id,
    lifecycleKey: 'CANCELLED',
    notificationTitle: 'Event Registration Cancelled',
    notificationMessage: `Your registration for "${outcome.event.title}" has been cancelled.`,
    emailTemplate: 'EVENT_REGISTRATION_CANCELLED',
  });

  if (outcome.promotedRegistration) {
    const promotedUser = await User.findById(outcome.promotedRegistration.userId)
      .select('_id fullName email isEmailVerified isActive')
      .lean();
    if (promotedUser) {
      await dispatchRegistrationLifecycleComms({
        event: outcome.event,
        club: outcome.club,
        user: promotedUser,
        registrationId: outcome.promotedRegistration._id,
        lifecycleKey: 'PROMOTED',
        notificationTitle: 'Waitlist Spot Confirmed!',
        notificationMessage: `A spot opened for "${outcome.event.title}" and your waitlist registration is now confirmed.`,
        emailTemplate: 'EVENT_WAITLIST_PROMOTED',
      });
    }
  }

  const sanitizedReg = outcome.registration.toObject();
  delete sanitizedReg.ticketDigest;

  return {
    registration: sanitizedReg,
    promotedRegistrationId: outcome.promotedRegistration?._id || null,
    summary: outcome.summary,
  };
}

/**
 * Issue / rotate a single-view ticket code for an attendee's own CONFIRMED registration.
 */
export async function issueAttendeeTicket({ eventId, user }) {
  const { rawToken, ticketDigest } = generateTicketTokenPair();
  const now = new Date();

  const registration = await EventRegistration.findOneAndUpdate(
    {
      eventId,
      userId: user._id,
      status: 'CONFIRMED',
      isActiveRegistration: true,
    },
    {
      $set: {
        ticketDigest,
        ticketIssuedAt: now,
        ticketUsedAt: null,
      },
    },
    { new: true }
  );

  if (!registration) {
    throw makeHttpError(
      404,
      'CONFIRMED_REGISTRATION_REQUIRED',
      'A confirmed active registration is required to issue an event check-in pass.'
    );
  }

  return {
    registrationId: registration._id,
    ticketCode: rawToken,
    issuedAt: now,
  };
}

/**
 * Organizer manually promotes a specific WAITLISTED registration if capacity permits.
 */
export async function promoteWaitlistedByOrganizer({ eventId, registrationId, actorUser }) {
  const now = new Date();

  const outcome = await withSerializableTransaction(async (session) => {
    const event = await Event.findOneAndUpdate(
      { _id: eventId },
      { $inc: { __v: 1 } },
      { new: true, session }
    );
    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(actorUser, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      throw makeHttpError(403, 'FORBIDDEN', 'Requires event organizer permissions to promote waitlisted attendees.');
    }

    if (!PUBLISHABLE_EVENT_STATUSES.has(event.status)) {
      throw makeHttpError(409, 'EVENT_NOT_OPEN_FOR_REGISTRATION', `Cannot promote attendees when event is '${event.status}'.`);
    }

    const registration = await EventRegistration.findOne({
      _id: registrationId,
      eventId: event._id,
      clubId: event.clubId,
    }).session(session);

    if (!registration) {
      throw makeHttpError(404, 'REGISTRATION_NOT_FOUND', 'Registration not found for this event.');
    }

    if (registration.status !== 'WAITLISTED') {
      throw makeHttpError(
        409,
        'INVALID_REGISTRATION_TRANSITION',
        `Only WAITLISTED registrations can be promoted (current status: ${registration.status}).`
      );
    }

    const cap =
      event.registrationConfig?.capacity === null || event.registrationConfig?.capacity === undefined
        ? null
        : Number(event.registrationConfig.capacity);
    const occupied = await EventRegistration.countDocuments({
      eventId: event._id,
      clubId: event.clubId,
      status: { $in: ACTIVE_CAPACITY_STATUSES },
    }).session(session);

    if (cap !== null && occupied >= cap) {
      throw makeHttpError(
        409,
        'EVENT_CAPACITY_REACHED',
        'Cannot promote from waitlist because event capacity is currently full.'
      );
    }

    const { ticketDigest } = generateTicketTokenPair();
    registration.status = 'CONFIRMED';
    registration.promotedAt = now;
    registration.promotedById = actorUser._id;
    registration.promotedFromWaitlist = true;
    registration.ticketDigest = ticketDigest;
    registration.ticketIssuedAt = now;
    await registration.save({ session });

    const club = await Club.findById(event.clubId).session(session);
    await AuditLog.create(
      [
        {
          campusId: event.campusId || club?.campusId || null,
          clubId: event.clubId,
          actorId: actorUser._id,
          action: 'EVENT_WAITLIST_MANUALLY_PROMOTED',
          targetType: 'EventRegistration',
          targetId: registration._id,
          metadata: { eventId: event._id.toString(), promotedUserId: toIdStr(registration.userId) },
        },
      ],
      { session }
    );

    const summary = await getEventRegistrationSummary(event, { session });
    return { registration, event, club, summary };
  });

  const promotedUser = await User.findById(outcome.registration.userId)
    .select('_id fullName email isEmailVerified isActive')
    .lean();
  if (promotedUser) {
    await dispatchRegistrationLifecycleComms({
      event: outcome.event,
      club: outcome.club,
      user: promotedUser,
      registrationId: outcome.registration._id,
      lifecycleKey: 'PROMOTED',
      notificationTitle: 'Waitlist Spot Confirmed',
      notificationMessage: `An organizer confirmed your spot for "${outcome.event.title}".`,
      emailTemplate: 'EVENT_WAITLIST_PROMOTED',
    });
  }

  const sanitizedReg = outcome.registration.toObject();
  delete sanitizedReg.ticketDigest;
  return { registration: sanitizedReg, summary: outcome.summary };
}

/**
 * Organizer marks an attendee as ATTENDED, NO_SHOW, or reverses back to CONFIRMED.
 */
export async function markOrganizerAttendance({
  eventId,
  registrationId,
  actorUser,
  targetStatus,
  notes = '',
}) {
  const now = new Date();

  const outcome = await withSerializableTransaction(async (session) => {
    const event = await Event.findOneAndUpdate(
      { _id: eventId },
      { $inc: { __v: 1 } },
      { new: true, session }
    );
    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(actorUser, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      throw makeHttpError(403, 'FORBIDDEN', 'Requires event organizer permissions to manage attendance.');
    }

    if (event.status === 'ARCHIVED') {
      throw makeHttpError(409, 'EVENT_LOCKED', 'Cannot update attendance on an archived/cancelled event.');
    }

    const registration = await EventRegistration.findOne({
      _id: registrationId,
      eventId: event._id,
      clubId: event.clubId,
    }).session(session);

    if (!registration) {
      throw makeHttpError(404, 'REGISTRATION_NOT_FOUND', 'Registration not found for this event.');
    }

    const currentStatus = registration.status;
    if (currentStatus === 'CANCELLED' || currentStatus === 'WAITLISTED') {
      throw makeHttpError(
        409,
        'INVALID_REGISTRATION_TRANSITION',
        `Cannot mark attendance on a '${currentStatus}' registration.`
      );
    }

    if (currentStatus === targetStatus) {
      throw makeHttpError(
        409,
        'INVALID_REGISTRATION_TRANSITION',
        `Registration is already marked as '${currentStatus}'.`
      );
    }

    const allowedTransitions = {
      CONFIRMED: new Set(['ATTENDED', 'NO_SHOW']),
      ATTENDED: new Set(['CONFIRMED', 'NO_SHOW']),
      NO_SHOW: new Set(['CONFIRMED', 'ATTENDED']),
    };

    if (!allowedTransitions[currentStatus]?.has(targetStatus)) {
      throw makeHttpError(
        409,
        'INVALID_REGISTRATION_TRANSITION',
        `Invalid transition from '${currentStatus}' to '${targetStatus}'.`
      );
    }

    const isReversal = (currentStatus === 'ATTENDED' || currentStatus === 'NO_SHOW') && targetStatus === 'CONFIRMED';

    registration.status = targetStatus;
    registration.attendanceMarkedAt = targetStatus === 'CONFIRMED' ? null : now;
    registration.attendanceMarkedById = targetStatus === 'CONFIRMED' ? null : actorUser._id;
    registration.attendanceNotes = String(notes || '').trim().slice(0, 300);
    if (targetStatus === 'ATTENDED') {
      registration.ticketDigest = null;
      registration.ticketUsedAt = now;
    } else if (isReversal) {
      const { ticketDigest } = generateTicketTokenPair();
      registration.ticketDigest = ticketDigest;
      registration.ticketIssuedAt = now;
      registration.ticketUsedAt = null;
    }
    await registration.save({ session });

    const attendedCount = await EventRegistration.countDocuments({
      eventId: event._id,
      clubId: event.clubId,
      status: 'ATTENDED',
    }).session(session);

    event.actualAttendance = attendedCount;
    await event.save({ session });

    await AuditLog.create(
      [
        {
          campusId: event.campusId || null,
          clubId: event.clubId,
          actorId: actorUser._id,
          action: isReversal ? 'EVENT_ATTENDANCE_REVERSED' : 'EVENT_ATTENDANCE_MARKED',
          targetType: 'EventRegistration',
          targetId: registration._id,
          metadata: {
            eventId: event._id.toString(),
            previousStatus: currentStatus,
            newStatus: targetStatus,
            notes: registration.attendanceNotes,
          },
        },
      ],
      { session }
    );

    const summary = await getEventRegistrationSummary(event, { session });
    return { registration, summary };
  });

  const populated = await EventRegistration.findById(outcome.registration._id)
    .populate('userId', 'fullName email department avatarUrl')
    .populate('attendanceMarkedById', 'fullName')
    .select('-ticketDigest')
    .lean();

  return { registration: populated, summary: outcome.summary };
}

/**
 * Validate a single-use attendee ticket code scoped strictly to event & club, consuming it atomically.
 */
export async function checkInAttendeeByTicket({ eventId, actorUser, ticketCode }) {
  const digest = hashTicketToken(String(ticketCode || '').trim());
  const now = new Date();

  const outcome = await withSerializableTransaction(async (session) => {
    const event = await Event.findOneAndUpdate(
      { _id: eventId },
      { $inc: { __v: 1 } },
      { new: true, session }
    );
    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    const { isOrganizer } = await resolveEventOrganizerAccess(actorUser, event, {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    });
    if (!isOrganizer) {
      throw makeHttpError(403, 'FORBIDDEN', 'Requires event organizer permissions to check in tickets.');
    }

    if (event.status === 'ARCHIVED') {
      throw makeHttpError(409, 'EVENT_LOCKED', 'Cannot check in tickets for an archived/cancelled event.');
    }

    const updated = await EventRegistration.findOneAndUpdate(
      {
        eventId: event._id,
        clubId: event.clubId,
        ticketDigest: digest,
        status: 'CONFIRMED',
        isActiveRegistration: true,
      },
      {
        $set: {
          status: 'ATTENDED',
          attendanceMarkedAt: now,
          attendanceMarkedById: actorUser._id,
          attendanceNotes: 'Checked in with verified digital ticket',
          ticketDigest: null,
          ticketUsedAt: now,
        },
      },
      { new: true, session }
    );

    if (!updated) {
      throw makeHttpError(
        409,
        'INVALID_OR_USED_TICKET',
        'Ticket code is invalid, belongs to another event, or has already been used/cancelled.'
      );
    }

    const attendedCount = await EventRegistration.countDocuments({
      eventId: event._id,
      clubId: event.clubId,
      status: 'ATTENDED',
    }).session(session);
    event.actualAttendance = attendedCount;
    await event.save({ session });

    await AuditLog.create(
      [
        {
          campusId: event.campusId || null,
          clubId: event.clubId,
          actorId: actorUser._id,
          action: 'EVENT_TICKET_CHECKED_IN',
          targetType: 'EventRegistration',
          targetId: updated._id,
          metadata: { eventId: event._id.toString(), attendeeId: toIdStr(updated.userId) },
        },
      ],
      { session }
    );

    const summary = await getEventRegistrationSummary(event, { session });
    return { updated, summary };
  });

  const populated = await EventRegistration.findById(outcome.updated._id)
    .populate('userId', 'fullName email department avatarUrl')
    .populate('attendanceMarkedById', 'fullName')
    .select('-ticketDigest')
    .lean();

  return { registration: populated, summary: outcome.summary };
}

/**
 * Fetch paginated organizer roster with attendee search & status filters (ticketDigest strictly excluded).
 */
export async function getOrganizerEventRoster({ event, query = {} }) {
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 25, maxLimit: 100 });
  const statusFilter = query.status ? String(query.status).toUpperCase() : 'ALL';
  const search = String(query.search || '').trim();

  const filter = {
    eventId: event._id,
    clubId: event.clubId?._id || event.clubId,
  };
  if (statusFilter !== 'ALL') {
    filter.status = statusFilter;
  }

  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    const matchedUsers = await User.find({
      $or: [{ fullName: regex }, { email: regex }],
    })
      .select('_id')
      .lean();
    filter.userId = { $in: matchedUsers.map((u) => u._id) };
  }

  const sortOrder =
    statusFilter === 'WAITLISTED'
      ? { waitlistEnteredAt: 1, _id: 1 }
      : { registeredAt: -1, _id: -1 };

  const [rows, total, waitlistIds, summary] = await Promise.all([
    EventRegistration.find(filter)
      .populate('userId', 'fullName email department avatarUrl')
      .populate('attendanceMarkedById', 'fullName')
      .populate('promotedById', 'fullName')
      .select('-ticketDigest')
      .sort(sortOrder)
      .skip(skip)
      .limit(limit)
      .lean(),
    EventRegistration.countDocuments(filter),
    EventRegistration.find({
      eventId: event._id,
      clubId: event.clubId?._id || event.clubId,
      status: 'WAITLISTED',
      isActiveRegistration: true,
    })
      .sort({ waitlistEnteredAt: 1, _id: 1 })
      .select('_id')
      .lean(),
    getEventRegistrationSummary(event),
  ]);

  const fifoRank = new Map(waitlistIds.map((item, idx) => [toIdStr(item._id), idx + 1]));
  const registrations = rows.map((row) => ({
    ...row,
    fifoPosition: row.status === 'WAITLISTED' ? fifoRank.get(toIdStr(row._id)) || null : null,
  }));

  return {
    summary,
    registrations,
    pagination: buildPaginationMeta({ page, limit, total }),
  };
}

/**
 * Neutralize spreadsheet formula prefixes and properly escape CSV fields per RFC 4180.
 */
export function escapeCsvCell(rawValue) {
  let str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  // Neutralize formula injection (=, +, -, @, leading tab/CR) even after leading whitespace
  if (/^[\t\r ]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) {
    str = `'${str}`;
  }
  const needsQuotes = /[",\r\n]/.test(str);
  const escaped = str.replace(/"/g, '""');
  return needsQuotes ? `"${escaped}"` : escaped;
}

export async function generateEventReportCsv({ event, actorUser }) {
  const clubId = event.clubId?._id || event.clubId;
  const rows = await EventRegistration.find({ eventId: event._id, clubId })
    .populate('userId', 'fullName email department')
    .populate('attendanceMarkedById', 'fullName')
    .select('-ticketDigest')
    .sort({ registeredAt: 1, _id: 1 })
    .lean();

  const header = [
    'Full Name',
    'Email',
    'Department',
    'Registration Status',
    'Registered At',
    'Promoted From Waitlist',
    'Attendance Marked At',
    'Marked By',
    'Cancellation Reason',
  ];

  const lines = [header.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.userId?.fullName || 'Member',
        r.userId?.email || '',
        r.userId?.department || '',
        r.status,
        r.registeredAt ? new Date(r.registeredAt).toISOString() : '',
        r.promotedFromWaitlist ? 'YES' : 'NO',
        r.attendanceMarkedAt ? new Date(r.attendanceMarkedAt).toISOString() : '',
        r.attendanceMarkedById?.fullName || '',
        r.cancellationReason || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  await AuditLog.create({
    campusId: event.campusId || null,
    clubId,
    actorId: actorUser._id,
    action: 'EVENT_REPORT_CSV_EXPORTED',
    targetType: 'Event',
    targetId: event._id,
    metadata: { rowCount: rows.length },
  });

  return lines.join('\r\n');
}

/**
 * Notify active registrants asynchronously if organizer cancels/archives a published event.
 */
export async function notifyRegistrantsOfEventCancellation(event) {
  const club = await Club.findById(event.clubId).select('_id name campusId').lean();
  const activeRegs = await EventRegistration.find({
    eventId: event._id,
    clubId: event.clubId,
    status: { $in: ['CONFIRMED', 'WAITLISTED'] },
    isActiveRegistration: true,
  })
    .populate('userId', '_id fullName email isEmailVerified isActive')
    .select('_id userId')
    .lean();

  for (const reg of activeRegs) {
    if (!reg.userId) continue;
    await dispatchRegistrationLifecycleComms({
      event,
      club,
      user: reg.userId,
      registrationId: reg._id,
      lifecycleKey: 'EVENT_CANCELLED',
      notificationTitle: `Event Cancelled: ${event.title}`,
      notificationMessage: `"${event.title}" has been cancelled/archived by the club organizer.`,
      emailTemplate: 'EVENT_CANCELLED',
    });
  }
}
