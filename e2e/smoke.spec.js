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
        'projects.view',
        'projects.create',
        'projects.edit',
        'projects.manage_tasks',
        'meetings.view',
        'meetings.create',
        'meetings.edit',
        'meetings.manage_attendance',
        'decisions.view',
        'decisions.record',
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

test.describe('ClubRelay Package 6 Continuity E2E Journey', () => {
  test('renders readiness dashboard & alerts, reassigns orphaned contact owner, compiles outgoing dossier, and inspects rollover plan', async ({ page }) => {
    let contactOwned = false;
    let draftSaved = false;

    await installApiMocks(page, {
      handle: async (route, { method, pathname }) => {
        if (pathname === '/api/v1/auth/me' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                user: {
                  ...MOCK_USER,
                  memberships: [
                    {
                      ...MOCK_USER.memberships[0],
                      capabilities: [
                        ...MOCK_USER.memberships[0].capabilities,
                        'contacts.view',
                        'contacts.edit',
                        'knowledge.view',
                        'knowledge.edit',
                      ],
                    },
                  ],
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                club: {
                  ...MOCK_CLUB,
                  activeTermId: { _id: 'term-fall', name: 'Fall 2026' },
                },
                leadership: [],
                positions: [{ _id: 'pos-e2e-1', name: 'Safety Steward', isCritical: true }],
                metrics: { memberCount: 6, positionsCount: 2, eventCount: 1, handoverProgress: 50 },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/continuity/readiness` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                score: 82,
                status: 'NEEDS_ATTENTION',
                academicTerm: { id: 'term-fall', name: 'Fall 2026' },
                dataCoverage: 100,
                components: {
                  positionCoverage: { weight: 25, score: 100, numerator: 2, denominator: 2, applicable: true },
                  handoverCompleteness: { weight: 25, score: 68, numerator: 7, denominator: 10, applicable: true },
                  sopReviewCoverage: { weight: 20, score: 80, numerator: 4, denominator: 5, applicable: true },
                  contactOwnership: { weight: 15, score: 100, numerator: 3, denominator: 3, applicable: true },
                  taskClosure: { weight: 15, score: 60, numerator: 3, denominator: 5, applicable: true },
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/continuity/alerts` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                summary: {
                  total: 1,
                  vacantCriticalCount: 1,
                  busFactorCount: 0,
                  orphanedContactsCount: 1,
                },
                alerts: [
                  {
                    id: 'alert-e2e-1',
                    category: 'VACANT_CRITICAL_ROLE',
                    severity: 'HIGH',
                    title: 'Vacant critical position: Treasury Signatory',
                    description: 'Critical position lacks an active holder in Fall 2026.',
                  },
                ],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/contacts` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                continuitySummary: { orphanedCount: contactOwned ? 0 : 1, noBackupCount: contactOwned ? 0 : 1 },
                contacts: [
                  {
                    _id: 'contact-e2e-1',
                    contactType: 'VENDOR',
                    organizationName: 'Battery Supply Labs',
                    ownerUserId: contactOwned ? { _id: 'user-1', fullName: 'Ada Lovelace' } : null,
                    backupUserId: contactOwned ? { _id: 'user-2', fullName: 'Grace Hopper' } : null,
                    continuityRisk: contactOwned
                      ? { isOrphaned: false, missingBackup: false }
                      : { isOrphaned: true, missingBackup: true },
                  },
                ],
                pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/contacts/contact-e2e-1` && method === 'PUT') {
          contactOwned = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { contact: { _id: 'contact-e2e-1' } } }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/members` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                members: [
                  { _id: 'm1', status: 'ACTIVE', userId: { _id: 'user-1', fullName: 'Ada Lovelace', email: 'ada@pcu.edu' } },
                  { _id: 'm2', status: 'ACTIVE', userId: { _id: 'user-2', fullName: 'Grace Hopper', email: 'grace@pcu.edu' } },
                ],
                positions: [{ _id: 'pos-e2e-1', name: 'Safety Steward' }],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/structure` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                positions: [{ _id: 'pos-e2e-1', name: 'Safety Steward', isActive: true, isCritical: true }],
                departments: [],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/handovers` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                handovers: draftSaved
                  ? [{ _id: 'ho-e2e-1', roleHandover: 'CUSTOM_POSITION', status: 'ACKNOWLEDGED', completionPercentage: 100 }]
                  : [],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/handovers/ho-e2e-1` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                handover: {
                  _id: 'ho-e2e-1',
                  roleHandover: 'CUSTOM_POSITION',
                  positionId: { _id: 'pos-e2e-1', name: 'Safety Steward' },
                  status: 'ACKNOWLEDGED',
                  completionPercentage: 100,
                  outgoingLeaderId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                  incomingLeaderId: { _id: 'user-2', fullName: 'Grace Hopper' },
                  fromTermId: { _id: 'term-fall', name: 'Fall 2026' },
                  toTermId: { _id: 'term-spring', name: 'Spring 2027' },
                  sections: {},
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/continuity/dossier/preview` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                dossier: {
                  summary: {
                    eventsCount: 1,
                    decisionsCount: 1,
                    tasksOpen: 1,
                    contactsCount: 1,
                    knowledgeCount: 1,
                    attachmentsCount: 1,
                  },
                  missingInformation: ['Confirm storage lock codes in vault.'],
                  suggestedSections: {
                    roleResponsibilities: { content: 'Lead lab safety inspections.', completed: true },
                  },
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/continuity/dossier` && method === 'POST') {
          draftSaved = true;
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { handover: { _id: 'ho-e2e-1' } } }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/handovers/ho-e2e-1/rollover-plan` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                plan: {
                  handoverId: 'ho-e2e-1',
                  autoReassign: [{ taskId: 't-e2e-1', title: 'Inspect Safety Goggles', targetAssignee: { fullName: 'Grace Hopper' } }],
                  manualRequired: [],
                  summary: { autoReassignCount: 1, manualRequiredCount: 0 },
                },
              },
            }),
          });
          return true;
        }
        return false;
      },
    });

    // 1. Dashboard readiness score & continuity alert
    await page.goto('/clubs/club-1');
    await expect(page.getByText('Continuity Readiness Score')).toBeVisible();
    await expect(page.getByText('82', { exact: true })).toBeVisible();
    await expect(page.getByText('Vacant critical position: Treasury Signatory')).toBeVisible();

    // 2. Directory orphaned filter + assign owner
    await page.goto('/clubs/club-1/directory');
    await expect(page.getByText('Battery Supply Labs')).toBeVisible();
    await page.getByRole('button', { name: /^Owner$/i }).click();
    await page.getByLabel('Primary Owner').selectOption('user-1');
    await page.getByLabel('Backup Owner').selectOption('user-2');
    await page.getByRole('button', { name: /Save Ownership/i }).click();
    await expect(page.getByText('Covered')).toBeVisible();

    // 3. HandoverCenter dossier preview -> save draft -> inspect rollover plan
    await page.goto('/clubs/club-1/handover');
    await page.getByRole('button', { name: /Generate Outgoing Dossier/i }).click();
    await page.getByLabel('Incoming Successor').selectOption('user-2');
    await page.getByRole('button', { name: /Preview Dossier/i }).click();
    await expect(page.getByText('Confirm storage lock codes in vault.')).toBeVisible();
    await page.getByRole('button', { name: /Save as Handover Draft/i }).click();
    await expect(page.getByRole('button', { name: /Task Rollover/i })).toBeVisible();
    await page.getByRole('button', { name: /Task Rollover/i }).click();
    await expect(page.getByText('1 Auto-Transfer')).toBeVisible();
  });

  test('Package 7A Event Operations journey: organizer settings, attendee RSVP/pass/cancel, attendance roster, waitlist promote & CSV export', async ({
    page,
  }) => {
    let regEnabled = false;
    let capacity = 2;
    let myReg = null;
    let rosterRows = [
      {
        _id: 'reg-wl-1',
        status: 'WAITLISTED',
        waitlistEnteredAt: '2026-10-01T10:00:00.000Z',
        fifoPosition: 1,
        userId: { fullName: 'Grace Hopper', email: 'grace@pcu.edu', department: 'CS' },
      },
    ];
    let currentSummary = {
      totalRegistrations: 2,
      confirmedCount: 2,
      waitlistedCount: 1,
      cancelledCount: 0,
      attendedCount: 0,
      noShowCount: 0,
      eligibleConfirmedCount: 2,
      attendanceRate: 0,
      capacity: 2,
      remainingCapacity: 0,
      registrationEnabled: false,
      waitlistEnabled: true,
      allowCancellation: true,
      audiencePolicy: 'CLUB_MEMBERS',
    };

    await installApiMocks(page, {
      handle: async (route, { method, pathname, req }) => {
        if (pathname === '/api/v1/auth/csrf-token') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { csrfToken: 'csrf-e2e-7a' } }),
          });
          return true;
        }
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
                  status: 'APPROVED',
                  venueName: 'Maker Bay 202',
                  leadOrganizerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
                  clubId: { _id: 'club-1', name: 'Robotics Collective', facultyCoordinatorId: 'fac-1' },
                  registrationConfig: {
                    enabled: regEnabled,
                    capacity,
                    waitlistEnabled: true,
                    allowCancellation: true,
                    audiencePolicy: 'CAMPUS_MEMBERS',
                  },
                },
                tasks: [],
                approvals: [],
                registrationSummary: { ...currentSummary, capacity, registrationEnabled: regEnabled },
                myRegistration: myReg,
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/registration-config' && method === 'PUT') {
          const body = JSON.parse(req.postData() || '{}');
          regEnabled = Boolean(body.enabled);
          capacity = body.capacity ?? capacity;
          currentSummary = {
            ...currentSummary,
            capacity,
            remainingCapacity: Math.max(0, capacity - currentSummary.eligibleConfirmedCount),
            registrationEnabled: regEnabled,
            audiencePolicy: body.audiencePolicy || 'CAMPUS_MEMBERS',
          };
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                registrationConfig: {
                  enabled: regEnabled,
                  capacity,
                  waitlistEnabled: true,
                  allowCancellation: true,
                  audiencePolicy: body.audiencePolicy || 'CAMPUS_MEMBERS',
                },
                summary: currentSummary,
                promotedCount: 0,
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/register' && method === 'POST') {
          myReg = { _id: 'reg-self', status: 'CONFIRMED' };
          currentSummary = {
            ...currentSummary,
            eligibleConfirmedCount: currentSummary.eligibleConfirmedCount + 1,
            confirmedCount: currentSummary.confirmedCount + 1,
            remainingCapacity: Math.max(0, capacity - (currentSummary.eligibleConfirmedCount + 1)),
          };
          rosterRows = [
            {
              _id: 'reg-self',
              status: 'CONFIRMED',
              registeredAt: '2026-10-02T09:00:00.000Z',
              userId: { fullName: 'Ada Lovelace', email: 'ada@pcu.edu', department: 'Engineering' },
            },
            ...rosterRows,
          ];
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                registration: myReg,
                ticketCode: 'cr_tkt_e2epass9988',
                summary: currentSummary,
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/registrations' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                summary: currentSummary,
                registrations: rosterRows,
                pagination: { page: 1, totalPages: 1, total: rosterRows.length },
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/waitlist' && method === 'GET') {
          const wl = rosterRows.filter((r) => r.status === 'WAITLISTED');
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                summary: currentSummary,
                registrations: wl,
                pagination: { page: 1, totalPages: 1, total: wl.length },
              },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/registrations/reg-self/attendance' && method === 'POST') {
          rosterRows = rosterRows.map((r) =>
            r._id === 'reg-self'
              ? { ...r, status: 'ATTENDED', attendanceMarkedAt: '2026-10-02T10:00:00.000Z' }
              : r
          );
          currentSummary = {
            ...currentSummary,
            confirmedCount: Math.max(0, currentSummary.confirmedCount - 1),
            attendedCount: 1,
            attendanceRate: 33.3,
          };
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: { registration: rosterRows[0], summary: currentSummary },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/registrations/reg-wl-1/promote' && method === 'POST') {
          rosterRows = rosterRows.map((r) =>
            r._id === 'reg-wl-1' ? { ...r, status: 'CONFIRMED', promotedFromWaitlist: true } : r
          );
          currentSummary = {
            ...currentSummary,
            waitlistedCount: 0,
            confirmedCount: currentSummary.confirmedCount + 1,
            eligibleConfirmedCount: currentSummary.eligibleConfirmedCount + 1,
          };
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: { registration: { _id: 'reg-wl-1', status: 'CONFIRMED' }, summary: currentSummary },
            }),
          });
          return true;
        }
        if (pathname === '/api/v1/events/evt-1/report/export' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'text/csv; charset=utf-8',
            body: 'Full Name,Email,Registration Status\r\nAda Lovelace,ada@pcu.edu,ATTENDED',
          });
          return true;
        }
        return false;
      },
    });

    await page.goto('/clubs/club-1/events/evt-1');
    await expect(page.getByText('Autonomous Drone Lab')).toBeVisible();

    // 1. Organizer opens Registration Settings modal, enables & expands capacity
    await page.getByRole('button', { name: /Registration Settings/i }).click();
    await page.getByLabel(/Enable event registration/i).check();
    await page.getByLabel(/Seat Capacity/i).fill('5');
    await page.getByRole('button', { name: /Save Registration Settings/i }).click();

    // 2. Attendee self-registers and receives single-use pass code
    await page.getByRole('button', { name: /Register for Event/i }).click();
    await expect(page.getByText('Your Status: CONFIRMED')).toBeVisible();
    await expect(page.getByText('cr_tkt_e2epass9988')).toBeVisible();

    // 3. Organizer opens Attendees tab, checks in attendee, promotes waitlist, and triggers CSV export
    await page.getByRole('button', { name: /^Attendees$/i }).click();
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible();
    await page.getByRole('button', { name: /^Check In$/i }).first().click();
    await expect(page.getByRole('button', { name: /Revert Check-In/i })).toBeVisible();

    await page.getByRole('button', { name: /^Waitlist/i }).click();
    await expect(page.getByText('Grace Hopper')).toBeVisible();
    await page.getByRole('button', { name: /Promote to Confirmed/i }).click();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export CSV/i }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('-attendance-report.csv');
  });

  test('Package 7B Projects, Milestones, Meetings, Decisions & Follow-up Actions E2E journey (route-mocked) + private access denial', async ({
    page,
  }) => {
    let projects = [];
    let milestones = [];
    let projectTasks = [];
    let linkedEvents = [];
    let meetings = [];
    let participants = [
      {
        _id: 'part-ada',
        userId: { _id: 'user-1', fullName: 'Ada Lovelace', email: 'ada@pcu.edu' },
        roleLabel: 'Organizer',
        attendanceStatus: 'INVITED',
      },
    ];
    let agendaItems = [];
    let minutesStatus = 'DRAFT';
    let minutesSummary = '';
    let decisions = [];
    let unauthorizedMode = false;

    await installApiMocks(page, {
      handle: async (route, { method, pathname, req }) => {
        if (pathname === '/api/v1/auth/me' && unauthorizedMode) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                user: {
                  ...MOCK_USER,
                  _id: 'user-outsider',
                  fullName: 'Outside Viewer',
                  memberships: [
                    {
                      clubId: MOCK_CLUB,
                      clubRole: 'CUSTOM_MEMBER',
                      status: 'ACTIVE',
                      capabilities: ['club.view_overview', 'meetings.view'],
                    },
                  ],
                },
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                club: MOCK_CLUB,
                departments: [{ _id: 'dept-1', name: 'Robotics Hardware' }],
                positions: [{ _id: 'pos-1', name: 'Initiative Lead' }],
                metrics: { memberCount: 2 },
                leadership: [],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/members` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                members: [
                  { userId: { _id: 'user-1', fullName: 'Ada Lovelace', email: 'ada@pcu.edu' }, status: 'ACTIVE' },
                  { userId: { _id: 'user-2', fullName: 'Grace Hopper', email: 'grace@pcu.edu' }, status: 'ACTIVE' },
                ],
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/projects` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: { projects, pagination: { page: 1, totalPages: 1, total: projects.length } },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/projects` && method === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          const newProj = {
            _id: 'proj-e2e-1',
            title: body.title,
            description: body.description || '',
            status: 'ACTIVE',
            priority: body.priority || 'HIGH',
            ownerId: { _id: 'user-1', fullName: 'Ada Lovelace' },
            academicTermId: { name: 'Fall 2026' },
            progress: { progressPercent: 0, milestonesTotal: 0, milestonesCompleted: 0, overdueMilestones: 0, tasksTotal: 0, tasksDone: 0, overdueTasks: 0 },
          };
          projects = [newProj];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { project: newProj } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/projects/proj-e2e-1` && method === 'GET') {
          const doneCount = projectTasks.filter((t) => t.status === 'DONE').length;
          const progressPercent = projectTasks.length + milestones.length > 0
            ? Math.round(((doneCount + milestones.filter((m) => m.status === 'COMPLETED').length) / (projectTasks.length + milestones.length)) * 100)
            : 0;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                project: {
                  ...projects[0],
                  progress: {
                    progressPercent,
                    milestonesTotal: milestones.length,
                    milestonesCompleted: milestones.filter((m) => m.status === 'COMPLETED').length,
                    overdueMilestones: 0,
                    tasksTotal: projectTasks.length,
                    tasksDone: doneCount,
                    overdueTasks: 0,
                  },
                },
                milestones,
                tasks: projectTasks,
                linkedEvents,
                linkedMeetings: meetings,
                linkedDecisions: decisions,
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/projects/proj-e2e-1/milestones` && method === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          const ms = { _id: 'ms-e2e-1', title: body.title, status: 'NOT_STARTED', ownerId: { fullName: 'Ada Lovelace' } };
          milestones = [ms];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { milestone: ms } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/projects/proj-e2e-1/events/evt-1` && method === 'POST') {
          linkedEvents = [{ _id: 'evt-1', title: 'Autonomous Drone Lab', eventType: 'WORKSHOP', status: 'APPROVED' }];
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { event: linkedEvents[0] } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings` && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: { meetings, pagination: { page: 1, totalPages: 1, total: meetings.length } } }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings` && method === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          const mtg = {
            _id: 'mtg-e2e-1',
            title: body.title,
            status: 'SCHEDULED',
            visibility: body.visibility || 'PRIVATE',
            minutesStatus: 'DRAFT',
            meetingType: body.meetingType || 'PROJECT_REVIEW',
            scheduledStart: body.scheduledStart,
            scheduledEnd: body.scheduledEnd,
            projectId: projects[0] || null,
            organizerId: { fullName: 'Ada Lovelace' },
          };
          meetings = [mtg];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { meeting: mtg } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1` && method === 'GET') {
          if (unauthorizedMode) {
            await route.fulfill({
              status: 403,
              contentType: 'application/json',
              body: JSON.stringify({
                success: false,
                error: { code: 'FORBIDDEN_PRIVATE_MEETING', message: 'Private meeting minutes and participant records are restricted to invited participants and meeting organizers.' },
              }),
            });
            return true;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                meeting: { ...meetings[0], agendaItems, minutesStatus, minutesSummary, discussionNotes: 'Reviewed lab milestones.', minutesFinalizedAt: minutesStatus === 'FINALIZED' ? '2026-11-20T12:00:00.000Z' : null, minutesFinalizedById: { fullName: 'Ada Lovelace' }, minutesRevisions: [] },
                participants,
                attendanceSummary: { totalParticipants: participants.length, invited: participants.filter((p) => p.attendanceStatus === 'INVITED').length, attended: participants.filter((p) => p.attendanceStatus === 'ATTENDED').length, absent: 0, excused: 0 },
                decisions,
                followUpActions: projectTasks,
              },
            }),
          });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1/participants` && method === 'POST') {
          participants = [...participants, { _id: 'part-grace', userId: { _id: 'user-2', fullName: 'Grace Hopper', email: 'grace@pcu.edu' }, roleLabel: 'Participant', attendanceStatus: 'INVITED' }];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { participant: participants[1] } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1/participants/part-grace/attendance` && method === 'POST') {
          participants = participants.map((p) => (p._id === 'part-grace' ? { ...p, attendanceStatus: 'ATTENDED' } : p));
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { participant: participants[1] } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1/agenda` && method === 'PUT') {
          const body = JSON.parse(req.postData() || '{}');
          agendaItems = body.agendaItems || [];
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { meeting: { ...meetings[0], agendaItems } } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1/minutes` && method === 'PUT') {
          const body = JSON.parse(req.postData() || '{}');
          minutesSummary = body.minutesSummary;
          if (body.finalize) minutesStatus = 'FINALIZED';
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { meeting: { ...meetings[0], minutesStatus, minutesSummary } } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/decisions` && method === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          const dec = { _id: 'dec-e2e-1', title: body.title, summary: body.summary, outcome: body.outcome || 'APPROVED' };
          decisions = [dec];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { decision: dec } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/meetings/mtg-e2e-1/follow-ups` && method === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          const act = { _id: 'act-e2e-1', title: body.title, status: 'TODO', priority: body.priority || 'HIGH', assigneeId: { _id: 'user-2', fullName: 'Grace Hopper' }, projectId: projects[0] };
          projectTasks = [act];
          await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { action: act, task: act } }) });
          return true;
        }
        if (pathname === `/api/v1/clubs/${MOCK_CLUB._id}/project-tasks/act-e2e-1` && method === 'PUT') {
          const body = JSON.parse(req.postData() || '{}');
          projectTasks = projectTasks.map((t) => (t._id === 'act-e2e-1' ? { ...t, status: body.status } : t));
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { task: projectTasks[0] } }) });
          return true;
        }
        return false;
      },
    });

    // 1. Create project
    await page.goto('/clubs/club-1/projects');
    await page.getByRole('button', { name: /New Project/i }).click();
    await page.getByLabel(/Project Title/i).fill('Lunar Rover Prototype');
    await page.getByRole('button', { name: /^Create Project$/i }).click();
    await expect(page.getByText('Lunar Rover Prototype')).toBeVisible();

    // 2-3. Open project, add milestone & link event
    await page.getByRole('button', { name: /Open Project Workspace/i }).click();
    await page.getByRole('button', { name: /Add Milestone/i }).click();
    await page.getByLabel(/Milestone Title/i).fill('Wheel Assembly Freeze');
    await page.getByRole('button', { name: /Create Milestone/i }).click();
    await expect(page.getByText('Wheel Assembly Freeze')).toBeVisible();

    await page.getByRole('button', { name: /Linked Events/i }).click();
    await page.getByRole('button', { name: /Link Event/i }).click();
    await page.getByLabel(/Select Event/i).selectOption('evt-1');
    await page.getByRole('button', { name: /^Link Event$/i }).last().click();
    await expect(page.getByText('Autonomous Drone Lab')).toBeVisible();

    // 4. Schedule meeting for project
    await page.goto('/clubs/club-1/meetings');
    await page.getByRole('button', { name: /Schedule Meeting/i }).first().click();
    await page.getByLabel(/Meeting Title/i).fill('Rover Wheel Review Sync');
    await page.getByLabel(/Visibility/i).selectOption('PRIVATE');
    await page.getByLabel(/Project \(Optional\)/i).selectOption('proj-e2e-1');
    await page.getByLabel(/Start Date & Time/i).fill('2026-12-05T10:00');
    await page.getByLabel(/End Date & Time/i).fill('2026-12-05T11:00');
    await page.getByRole('button', { name: /^Schedule Meeting$/i }).last().click();
    await expect(page.getByText('Rover Wheel Review Sync')).toBeVisible();

    // 5-10. Open meeting, add participant, record attendance, prepare agenda, finalize minutes, record decision, assign follow-up
    await page.getByRole('button', { name: /Open Meeting/i }).click();
    await page.getByLabel(/Add Participant/i).selectOption('user-2');
    await page.getByRole('button', { name: /^Add$/i }).click();
    await expect(page.locator('span', { hasText: 'Grace Hopper' })).toBeVisible();
    await page.getByRole('button', { name: /^Present$/i }).nth(1).click();

    await page.getByRole('button', { name: /^Agenda/i }).click();
    await page.getByLabel(/Add Agenda Topic/i).fill('Review wheel traction tests');
    await page.getByRole('button', { name: /Add Item/i }).click();
    await page.getByRole('button', { name: /Save Agenda/i }).click();

    await page.getByRole('button', { name: /^Minutes/i }).click();
    await page.getByLabel(/Executive Minutes Summary/i).fill('Approved rocker-bogie suspension spec.');
    await page.getByRole('button', { name: /Finalize Minutes/i }).click();
    await expect(page.getByRole('button', { name: /Amend Finalized Minutes/i })).toBeVisible();

    await page.getByRole('button', { name: /^Decisions/i }).click();
    await page.getByRole('button', { name: /Record Decision/i }).click();
    await page.getByLabel(/Decision Title/i).fill('Select 3D-Printed Nylon Hubs');
    await page.getByLabel(/Summary & Resolution/i).fill('Use carbon-reinforced nylon hubs for weight savings.');
    await page.getByRole('button', { name: /Save Decision/i }).click();
    await expect(page.getByText('Select 3D-Printed Nylon Hubs')).toBeVisible();

    await page.getByRole('button', { name: /^Follow-Ups/i }).click();
    await page.getByRole('button', { name: /Add Follow-Up Action/i }).click();
    await page.getByLabel(/Action Title/i).fill('Order carbon-nylon filament spools');
    await page.getByLabel(/Assign To Member/i).selectOption('user-2');
    await page.getByRole('button', { name: /Create Follow-Up Action/i }).click();
    await expect(page.getByText('Order carbon-nylon filament spools')).toBeVisible();

    // 11-13. Navigate to Project, verify action appears, complete action, verify progress bar updates (50%)
    await page.goto('/clubs/club-1/projects/proj-e2e-1');
    await page.getByRole('button', { name: /Tasks & Actions/i }).click();
    await expect(page.getByText('Order carbon-nylon filament spools')).toBeVisible();
    await page.getByRole('button', { name: /Mark Done/i }).click();
    await expect(page.getByText('50%')).toBeVisible();

    // 14. Unauthorized user denied private operational meeting details
    unauthorizedMode = true;
    await page.goto('/clubs/club-1/meetings/mtg-e2e-1');
    await expect(page.getByRole('alert')).toContainText(/Private meeting minutes/i);
  });
});
