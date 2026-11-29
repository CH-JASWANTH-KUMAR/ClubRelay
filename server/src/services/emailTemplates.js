import { env } from '../config/env.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getConfiguredClientOrigin() {
  const firstOrigin = (env.CLIENT_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .find(Boolean);

  if (!firstOrigin) {
    if (env.NODE_ENV === 'production') {
      throw new Error('CLIENT_ORIGIN must be configured before constructing transactional email links.');
    }
    return 'http://localhost:5173';
  }
  return firstOrigin.replace(/\/+$/, '');
}

export function buildClientUrl(pathAndQuery) {
  const origin = getConfiguredClientOrigin();
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  return `${origin}${normalizedPath}`;
}

function wrapBrandedHtml({ heading, previewText, bodyHtml, ctaLabel, ctaUrl, footerNote }) {
  const safeHeading = escapeHtml(heading);
  const safePreview = escapeHtml(previewText);
  const safeFooter = escapeHtml(footerNote || 'ClubRelay — Build the club. Keep the momentum.');
  const ctaBlock =
    ctaLabel && ctaUrl
      ? `<p style="margin:24px 0;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:#265b41;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:10px;">${escapeHtml(ctaLabel)}</a></p>
         <p style="margin:0 0 16px;font-size:12px;color:#52605b;word-break:break-all;">Or open this link in your browser:<br /><a href="${escapeHtml(ctaUrl)}" style="color:#265b41;">${escapeHtml(ctaUrl)}</a></p>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeHeading}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f7f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18221e;">
  <div style="display:none;max-height:0;overflow:hidden;">${safePreview}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e1e5e2;border-radius:14px;padding:28px;">
          <tr>
            <td>
              <p style="margin:0 0 12px;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#265b41;">ClubRelay</p>
              <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#18221e;">${safeHeading}</h1>
              <div style="font-size:14px;line-height:1.6;color:#2f3c37;">
                ${bodyHtml}
              </div>
              ${ctaBlock}
              <hr style="border:none;border-top:1px solid #e7ebe8;margin:24px 0 16px;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#62706b;">${safeFooter}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderEmailTemplate(template, payload = {}) {
  switch (template) {
    case 'VERIFY_EMAIL': {
      const verifyUrl = buildClientUrl(`/verify-email?token=${encodeURIComponent(payload.token || '')}`);
      const recipientName = payload.fullName || 'there';
      const expiresInHours = Number(payload.expiresInHours || 24);
      const subject = 'Verify your ClubRelay email address';
      const text = [
        `Hi ${recipientName},`,
        '',
        'Confirm your email address to activate full ClubRelay workspace access:',
        verifyUrl,
        '',
        `This verification link expires in ${expiresInHours} hours and can only be used once.`,
        'If you did not create a ClubRelay account, you can safely ignore this message.',
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: 'Verify your email address',
        previewText: `Confirm your email address within ${expiresInHours} hours.`,
        bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(recipientName)},</p>
          <p style="margin:0 0 12px;">Please confirm this email address to unlock creating organizations, accepting invitations, and managing club workflows in ClubRelay.</p>
          <p style="margin:0;">This link expires in <strong>${escapeHtml(expiresInHours)} hours</strong> and can only be used once.</p>`,
        ctaLabel: 'Verify Email Address',
        ctaUrl: verifyUrl,
        footerNote: 'If you did not create a ClubRelay account, no further action is needed.',
      });
      return { subject, html, text };
    }

    case 'RESET_PASSWORD': {
      const resetUrl = buildClientUrl(`/reset-password?token=${encodeURIComponent(payload.token || '')}`);
      const recipientName = payload.fullName || 'there';
      const expiresInMinutes = Number(payload.expiresInMinutes || 30);
      const subject = 'Reset your ClubRelay password';
      const text = [
        `Hi ${recipientName},`,
        '',
        'We received a request to reset your ClubRelay password. Open the link below to set a new password:',
        resetUrl,
        '',
        `This reset link expires in ${expiresInMinutes} minutes and can only be used once. All existing sessions will be revoked when your password changes.`,
        'If you did not request a password reset, you can safely ignore this message.',
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: 'Reset your password',
        previewText: `Use this single-use link within ${expiresInMinutes} minutes.`,
        bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(recipientName)},</p>
          <p style="margin:0 0 12px;">Use the button below to choose a new password for your ClubRelay account.</p>
          <p style="margin:0;">This single-use link expires in <strong>${escapeHtml(expiresInMinutes)} minutes</strong>. Completing a reset immediately signs out existing sessions across all devices.</p>`,
        ctaLabel: 'Reset Password',
        ctaUrl: resetUrl,
        footerNote: 'If you did not ask to reset your password, you can ignore this email safely.',
      });
      return { subject, html, text };
    }

    case 'CLUB_INVITATION':
    case 'INVITATION_REMINDER': {
      const isReminder = template === 'INVITATION_REMINDER';
      const acceptUrl = buildClientUrl(`/invitations/accept?token=${encodeURIComponent(payload.token || '')}`);
      const clubName = payload.clubName || 'a ClubRelay organization';
      const inviterName = payload.inviterName || 'An organization administrator';
      const positions = Array.isArray(payload.positionNames) && payload.positionNames.length > 0
        ? payload.positionNames.join(', ')
        : 'Member';
      const expiresAtText = payload.expiresAt
        ? new Date(payload.expiresAt).toUTCString()
        : '7 days from issuance';
      const customMsg = payload.message ? String(payload.message).trim() : '';

      const subject = isReminder
        ? `Reminder: Invitation to join ${clubName} on ClubRelay`
        : `You are invited to join ${clubName} on ClubRelay`;

      const text = [
        `${inviterName} invited you to join ${clubName} on ClubRelay as: ${positions}.`,
        ...(customMsg ? ['', `Message from ${inviterName}:`, customMsg] : []),
        '',
        'Accept or review your invitation:',
        acceptUrl,
        '',
        `This single-use invitation expires on ${expiresAtText}.`,
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: isReminder ? `Invitation reminder: ${clubName}` : `You're invited to ${clubName}`,
        previewText: `${inviterName} invited you to join ${clubName} (${positions}).`,
        bodyHtml: `<p style="margin:0 0 12px;"><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(clubName)}</strong> on ClubRelay.</p>
          <p style="margin:0 0 12px;">Intended role(s): <strong>${escapeHtml(positions)}</strong></p>
          ${customMsg ? `<blockquote style="margin:12px 0;padding:10px 12px;border-left:3px solid #265b41;background-color:#f6f7f5;color:#2f3c37;">${escapeHtml(customMsg)}</blockquote>` : ''}
          <p style="margin:0;">This single-use invitation link expires on <strong>${escapeHtml(expiresAtText)}</strong>.</p>`,
        ctaLabel: 'Review & Accept Invitation',
        ctaUrl: acceptUrl,
        footerNote: 'Sign in with the email address that received this invitation to accept or decline.',
      });
      return { subject, html, text };
    }

    case 'SECURITY_ALERT': {
      const eventTitle = payload.title || 'Account security update';
      const recipientName = payload.fullName || 'there';
      const eventSummary =
        payload.summary || 'An important security update occurred on your ClubRelay account.';
      const accountUrl = buildClientUrl('/account');
      const subject = `ClubRelay security notice: ${eventTitle}`;
      const text = [
        `Hi ${recipientName},`,
        '',
        eventSummary,
        '',
        `Manage your account security: ${accountUrl}`,
        'If you did not authorize this change, please reset your password immediately or contact your campus administrator.',
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: eventTitle,
        previewText: eventSummary,
        bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(recipientName)},</p>
          <p style="margin:0 0 12px;">${escapeHtml(eventSummary)}</p>
          <p style="margin:0;">If this wasn't you, reset your password immediately and contact your organization or campus administrator.</p>`,
        ctaLabel: 'Review Account Settings',
        ctaUrl: accountUrl,
        footerNote: 'Automated account security alert from ClubRelay.',
      });
      return { subject, html, text };
    }

    case 'EVENT_REGISTRATION_CONFIRMED':
    case 'EVENT_WAITLISTED':
    case 'EVENT_WAITLIST_PROMOTED':
    case 'EVENT_REGISTRATION_CANCELLED':
    case 'EVENT_CANCELLED': {
      const recipientName = payload.fullName || 'there';
      const eventTitle = payload.eventTitle || 'ClubRelay Event';
      const clubName = payload.clubName || 'Organization';
      const clubId = payload.clubId || '';
      const eventId = payload.eventId || '';
      const eventUrl = clubId && eventId
        ? buildClientUrl(`/clubs/${clubId}/events/${eventId}`)
        : buildClientUrl('/my-work');
      const startText = payload.startDate ? new Date(payload.startDate).toUTCString() : 'Schedule TBD';

      const metaMap = {
        EVENT_REGISTRATION_CONFIRMED: {
          subject: `Registration confirmed: ${eventTitle}`,
          heading: `You're registered for ${eventTitle}`,
          summary: `Your seat for "${eventTitle}" (${clubName}) is confirmed for ${startText}. Open the event page to view your check-in pass or manage your RSVP.`,
          cta: 'View Event Pass & Details',
        },
        EVENT_WAITLISTED: {
          subject: `Waitlist update: ${eventTitle}`,
          heading: `You are on the waitlist for ${eventTitle}`,
          summary: `All current seats for "${eventTitle}" (${clubName}) are filled. You have been added to the FIFO waitlist and will be notified automatically if a spot opens.`,
          cta: 'Check Registration Status',
        },
        EVENT_WAITLIST_PROMOTED: {
          subject: `Seat confirmed from waitlist: ${eventTitle}`,
          heading: `You've been promoted to Confirmed for ${eventTitle}`,
          summary: `A spot opened for "${eventTitle}" (${clubName}) on ${startText}, and your waitlist registration has been automatically confirmed.`,
          cta: 'View Your Confirmed Registration',
        },
        EVENT_REGISTRATION_CANCELLED: {
          subject: `Registration cancelled: ${eventTitle}`,
          heading: `Registration cancelled for ${eventTitle}`,
          summary: `Your registration for "${eventTitle}" (${clubName}) has been cancelled cleanly.`,
          cta: 'Open Event Page',
        },
        EVENT_CANCELLED: {
          subject: `Event cancelled: ${eventTitle}`,
          heading: `${eventTitle} has been cancelled`,
          summary: `"${eventTitle}" hosted by ${clubName} has been cancelled or archived by the organizer.`,
          cta: 'Open Event Details',
        },
      }[template];

      const text = [
        `Hi ${recipientName},`,
        '',
        metaMap.summary,
        '',
        `Details: ${eventUrl}`,
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: metaMap.heading,
        previewText: metaMap.summary,
        bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(recipientName)},</p>
          <p style="margin:0 0 12px;">${escapeHtml(metaMap.summary)}</p>`,
        ctaLabel: metaMap.cta,
        ctaUrl: eventUrl,
        footerNote: `Event notification for ${clubName} via ClubRelay.`,
      });

      return { subject: metaMap.subject, html, text };
    }

    case 'MEETING_INVITATION':
    case 'MEETING_SCHEDULE_UPDATED':
    case 'MEETING_CANCELLED':
    case 'PROJECT_TASK_ASSIGNED':
    case 'MEETING_ACTION_ASSIGNED': {
      const recipientName = payload.fullName || 'there';
      const clubName = payload.clubName || 'Organization';
      const title = payload.itemTitle || 'Club Operation Update';
      const relativePath = payload.relativePath || '/my-work';
      const actionUrl = buildClientUrl(relativePath);
      const scheduleText = payload.scheduleDate ? new Date(payload.scheduleDate).toUTCString() : 'TBD';

      const config = {
        MEETING_INVITATION: {
          subject: `Meeting invitation: ${title}`,
          heading: `You were added to ${title}`,
          summary: `${clubName} invited you to attend "${title}" scheduled for ${scheduleText}.`,
          cta: 'View Meeting Schedule & Agenda',
        },
        MEETING_SCHEDULE_UPDATED: {
          subject: `Meeting schedule updated: ${title}`,
          heading: `Schedule updated for ${title}`,
          summary: `The schedule or location for "${title}" (${clubName}) has been updated (${scheduleText}).`,
          cta: 'View Updated Meeting',
        },
        MEETING_CANCELLED: {
          subject: `Meeting cancelled: ${title}`,
          heading: `${title} has been cancelled`,
          summary: `The "${title}" meeting hosted by ${clubName} has been cancelled by the organizer.`,
          cta: 'View Meeting Status',
        },
        PROJECT_TASK_ASSIGNED: {
          subject: `Project task assigned: ${title}`,
          heading: `New project task assigned`,
          summary: `You were assigned the project task "${title}" inside ${clubName}.`,
          cta: 'Open Task Details',
        },
        MEETING_ACTION_ASSIGNED: {
          subject: `Meeting follow-up action assigned: ${title}`,
          heading: `Follow-up action assigned to you`,
          summary: `You were assigned the follow-up action "${title}" from a ${clubName} meeting.`,
          cta: 'Open My Work',
        },
      }[template];

      const text = [
        `Hi ${recipientName},`,
        '',
        config.summary,
        '',
        `Open in ClubRelay: ${actionUrl}`,
      ].join('\n');

      const html = wrapBrandedHtml({
        heading: config.heading,
        previewText: config.summary,
        bodyHtml: `<p style="margin:0 0 12px;">Hi ${escapeHtml(recipientName)},</p>
          <p style="margin:0 0 12px;">${escapeHtml(config.summary)}</p>`,
        ctaLabel: config.cta,
        ctaUrl: actionUrl,
        footerNote: `Operational notification for ${clubName} via ClubRelay.`,
      });
      return { subject: config.subject, html, text };
    }

    default:
      throw new Error(`Unsupported email template: ${template}`);
  }
}

