import { test, expect } from '@playwright/test';

const MOCK_CAMPUS = { _id: 'campus-1', name: 'Pacific Coast University' };
const MOCK_CLUB = {
  _id: 'club-1',
  name: 'Robotics Collective',
  code: 'ROBO',
  campusId: 'campus-1',
  structureMode: 'CUSTOM',
};

const MOCK_USER = {
  _id: 'user-1',
  fullName: 'Ada Lovelace',
  email: 'ada@pcu.edu',
  campusRole: 'STUDENT',
  campusId: MOCK_CAMPUS,
  lastActiveClubId: 'club-1',
  memberships: [
    {
      clubId: MOCK_CLUB,
      clubRole: 'CUSTOM_MEMBER',
      status: 'ACTIVE',
      capabilities: [
        'club.view_overview',
        'events.view',
        'events.create',
        'events.edit',
        'events.submit_for_approval',
        'tasks.view',
        'tasks.manage',
        'tasks.update_own',
        'handover.view',
        'handover.manage_own',
        'handover.manage_all',
        'handover.approve',
        'reports.view',
      ],
    },
  ],
};

async function installApiMocks(page, overrides = {}) {
  const requestsLog = [];

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    requestsLog.push({ method, pathname });

    if (typeof overrides.handle === 'function') {
      const handled = await overrides.handle(route, { method, pathname, req });
      if (handled) return;
    }

    if (pathname === '/api/v1/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { user: MOCK_USER } }),
      });
    }

    if (pathname === '/api/v1/event-templates') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { templates: [] } }),
      });
    }

    if (pathname === `/api/v1/campuses/${MOCK_CAMPUS._id}/terms`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            terms: [
              { _id: 'term-fall', name: 'Fall 2026', isCurrent: true },
              { _id: 'term-spring', name: 'Spring 2027', isCurrent: false },
            ],
          },
        }),
      });
    }

    if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/events` && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            events: [
              {
                _id: 'evt-1',
                title: 'Autonomous Drone Lab',
                description: 'Build and test flight control pipelines.',
                eventType: 'WORKSHOP',
                status: 'DRAFT',
                startDate: '2026-10-15T14:00:00.000Z',
                endDate: '2026-10-15T17:00:00.000Z',
                venueName: 'Engineering Hall 101',
                estimatedBudget: 350,
                expectedAttendance: 45,
                leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                clubId: MOCK_CLUB,
              },
            ],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
          },
        }),
      });
    }

    if (pathname === '/api/v1/tasks/my-work' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            tasks: [
              {
                _id: 'task-rev-1',
                title: 'Verify Safety Checklist',
                description: 'Confirm lithium battery storage policy',
                status: 'REVIEW',
                priority: 'HIGH',
                dueDate: '2026-11-12T10:00:00.000Z',
                clubId: MOCK_CLUB,
                eventId: { _id: 'evt-1', title: 'Autonomous Drone Lab' },
              },
            ],
            pagination: { page: 1, limit: 50, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
            stats: { total: 1, dueToday: 0, upcoming: 1, overdue: 0, blocked: 0, completed: 0 },
          },
        }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: {} }),
    });
  });

  return requestsLog;
}

test.describe('ClubRelay Package 2 Smoke Suite', () => {
  test('deep-link navigation and browser reload work across SPA routes', async ({ page }) => {
    await installApiMocks(page);

    await page.goto('/onboarding');
    await expect(page).toHaveURL(/\/onboarding/);
    await page.reload();
    await expect(page).toHaveURL(/\/onboarding/);

    await page.goto('/clubs/club-1/events');
    await expect(page.getByText('Autonomous Drone Lab')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Autonomous Drone Lab')).toBeVisible();
  });

  test('Events page form exposes only valid backend eventType values and submits cleanly', async ({ page }) => {
    const requests = await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/events` && method === 'POST') {
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: {
                  _id: 'evt-created',
                  title: 'Quantum Guest Talk',
                  eventType: 'GUEST_LECTURE',
                  status: 'DRAFT',
                  startDate: '2026-11-20T10:00:00.000Z',
                  endDate: '2026-11-20T12:00:00.000Z',
                  clubId: MOCK_CLUB,
                  leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                },
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-created' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: {
                  _id: 'evt-created',
                  title: 'Quantum Guest Talk',
                  eventType: 'GUEST_LECTURE',
                  status: 'DRAFT',
                  startDate: '2026-11-20T10:00:00.000Z',
                  endDate: '2026-11-20T12:00:00.000Z',
                  clubId: MOCK_CLUB,
                  leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                },
                tasks: [],
                approvals: [],
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    await page.goto('/clubs/club-1/events');
    await page.getByRole('button', { name: /new event proposal/i }).click();

    const eventTypeSelect = page.getByLabel('Event Type');
    const optionValues = await eventTypeSelect.locator('option').evaluateAll((opts) => opts.map((o) => o.value));
    expect(optionValues).toEqual([
      'WORKSHOP',
      'HACKATHON',
      'GUEST_LECTURE',
      'MEETUP',
      'COMPETITION',
      'MIXER',
      'OTHER',
    ]);
    expect(optionValues).not.toContain('SPEAKER_SESSION');

    await page.getByLabel('Event Title').fill('Quantum Guest Talk');
    await page.getByLabel('Event Description & Objectives').fill('Guest lecture on quantum error correction.');
    await eventTypeSelect.selectOption('GUEST_LECTURE');
    await page.getByLabel('Start Date & Time').fill('2026-11-20T10:00');
    await page.getByLabel('End Date & Time').fill('2026-11-20T12:00');
    await page.getByRole('dialog').getByRole('button', { name: /^Create Event$/i }).click();

    await expect(page).toHaveURL(/\/clubs\/club-1\/events\/evt-created/);
    await expect(page.getByRole('heading', { name: 'Quantum Guest Talk' })).toBeVisible();
    expect(requests.some((r) => r.method === 'POST' && r.pathname === '/api/v1/clubs/club-1/events')).toBe(true);
  });

  test('EventDetail loads fixture data and submits proposal via /submit endpoint', async ({ page }) => {
    let submitted = false;
    const requests = await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === '/api/v1/events/evt-1' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: {
                  _id: 'evt-1',
                  title: 'Autonomous Drone Lab',
                  eventType: 'WORKSHOP',
                  status: submitted ? 'PROPOSED' : 'DRAFT',
                  startDate: '2026-10-15T14:00:00.000Z',
                  endDate: '2026-10-15T17:00:00.000Z',
                  clubId: MOCK_CLUB,
                  leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                },
                tasks: [],
                approvals: [],
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/submit' && method === 'POST') {
          submitted = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: { _id: 'evt-1', status: 'PROPOSED' },
                approval: { _id: 'app-1', decision: 'PENDING' },
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    await page.goto('/clubs/club-1/events/evt-1');
    await expect(page.getByText('Autonomous Drone Lab')).toBeVisible();
    await page.getByRole('button', { name: /submit proposal/i }).click();
    await page.getByLabel('Submission Remarks').fill('Lab safety signed off.');
    await page.getByRole('dialog').getByRole('button', { name: /submit proposal/i }).click();

    await expect(page.getByText('PROPOSED', { exact: true }).first()).toBeVisible();
    expect(requests.some((r) => r.pathname === '/api/v1/events/evt-1/submit')).toBe(true);
    expect(requests.some((r) => r.pathname.includes('/submit-proposal'))).toBe(false);
  });

  test('MyWork renders REVIEW tasks inside Kanban In Review column', async ({ page }) => {
    await installApiMocks(page);

    await page.goto('/my-work');
    await expect(page.locator('span', { hasText: /^In Review$/ })).toBeVisible();
    await expect(page.getByText('Verify Safety Checklist')).toBeVisible();
  });

  test('HandoverCenter uses accessible completion modal with cancel safety and dynamic term label', async ({ page }) => {
    const requests = await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === '/api/v1/clubs/club-1/handovers' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                handovers: [{ _id: 'ho-1', roleHandover: 'PRESIDENT', status: 'ACKNOWLEDGED', completionPercentage: 100 }],
                pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/clubs/club-1/handovers/ho-1' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                handover: {
                  _id: 'ho-1',
                  roleHandover: 'PRESIDENT',
                  status: 'ACKNOWLEDGED',
                  completionPercentage: 100,
                  fromTermId: { _id: 'term-fall', name: 'Fall 2026' },
                  toTermId: { _id: 'term-spring', name: 'Spring 2027' },
                  outgoingLeaderId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                  incomingLeaderId: { _id: 'user-2', fullName: 'Grace Hopper' },
                  sections: {},
                },
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    await page.goto('/clubs/club-1/handover');
    await expect(page.getByRole('button', { name: /complete handover/i })).toBeVisible();
    await page.getByRole('button', { name: /complete handover/i }).click();

    await expect(page.getByText('Finalize Leadership Transition')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: /^Cancel$/i }).click();
    await expect(page.getByText('Finalize Leadership Transition')).not.toBeVisible();
    expect(requests.some((r) => r.pathname.endsWith('/complete'))).toBe(false);
  });

  test('ErrorBoundary displays safe recovery fallback on component render failure', async ({ page }) => {
    await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === '/api/v1/events/evt-crash' && method === 'GET') {
          // Returning an object as title causes React runtime render throw caught by RouterErrorBoundary
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: {
                  _id: 'evt-crash',
                  title: { invalidReactChild: true },
                  status: 'DRAFT',
                  clubId: MOCK_CLUB,
                },
                tasks: [],
                approvals: [],
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    await page.goto('/clubs/club-1/events/evt-crash');
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Something went wrong in this view');
    await expect(page.getByRole('button', { name: /try again/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /return home/i })).toBeVisible();
  });

  test('EventDetail Documents tab executes presigned attachment upload and download flow cleanly', async ({ page }) => {
    let attachmentsList = [];
    const requests = await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === '/api/v1/events/evt-docs' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                event: {
                  _id: 'evt-docs',
                  title: 'Attachment Workflow Summit',
                  eventType: 'WORKSHOP',
                  status: 'DRAFT',
                  startDate: '2026-11-25T10:00:00.000Z',
                  endDate: '2026-11-25T12:00:00.000Z',
                  clubId: MOCK_CLUB,
                  leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                },
                tasks: [],
                approvals: [],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/attachments` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                items: attachmentsList,
                pagination: {
                  page: 1,
                  limit: 10,
                  total: attachmentsList.length,
                  totalPages: 1,
                  hasNextPage: false,
                  hasPrevPage: false,
                },
                policy: { maxFileSizeBytes: 10485760, scanRequired: false },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/attachments/upload-intent` && method === 'POST') {
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                attachment: {
                  _id: 'att-e2e-1',
                  originalName: 'budget-sheet.pdf',
                  mimeType: 'application/pdf',
                  sizeBytes: 128,
                  status: 'PENDING_UPLOAD',
                },
                upload: {
                  uploadUrl: 'http://127.0.0.1:4173/mock-presigned-put',
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/pdf' },
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/attachments/att-e2e-1/complete` && method === 'POST') {
          attachmentsList = [
            {
              _id: 'att-e2e-1',
              originalName: 'budget-sheet.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 128,
              status: 'AVAILABLE',
            },
          ];
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: { attachment: attachmentsList[0] },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/attachments/att-e2e-1/download` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                downloadUrl: 'http://127.0.0.1:4173/mock-presigned-get',
                originalName: 'budget-sheet.pdf',
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    await page.route('**/mock-presigned-put', async (route) => {
      await route.fulfill({ status: 200, body: 'OK' });
    });

    await page.goto('/clubs/club-1/events/evt-docs');
    await expect(page.getByText('Attachment Workflow Summit')).toBeVisible();

    await page.getByRole('button', { name: /Documents/i }).click();
    await expect(page.getByText('Event Supporting Documents')).toBeVisible();

    await page.getByLabel('Select file to attach').setInputFiles({
      name: 'budget-sheet.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'),
    });

    await expect(page.getByText('budget-sheet.pdf', { exact: true })).toBeVisible();
    await expect(page.getByText('Attached "budget-sheet.pdf" securely.')).toBeVisible();
    await page.getByRole('button', { name: /Download budget-sheet\.pdf/i }).click();
    await page.waitForTimeout(100);
    expect(requests.some((r) => r.pathname.endsWith('/att-e2e-1/download'))).toBe(true);
  });
});
