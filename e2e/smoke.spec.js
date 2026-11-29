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
});
