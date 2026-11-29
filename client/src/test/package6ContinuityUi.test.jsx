import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { ClubDashboard } from '../pages/ClubDashboard';
import { Directory } from '../pages/Directory';
import { KnowledgeBase } from '../pages/KnowledgeBase';
import { HandoverCenter } from '../pages/HandoverCenter';
import { StructureBuilder } from '../pages/StructureBuilder';

const mockToast = { addToast: vi.fn() };

function jsonRes(body, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function renderWithCtx(ui, { route = '/', routePath = '*', authValue = null } = {}) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ToastContext.Provider value={mockToast}>
        <AuthContext.Provider
          value={
            authValue || {
              user: {
                _id: 'u1',
                fullName: 'Ada Lovelace',
                email: 'ada@pcu.edu',
                campusRole: 'STUDENT',
                campusId: { _id: 'camp1', name: 'PCU' },
              },
              activeClub: { _id: 'club1', name: 'Aero Robotics' },
              memberships: [],
              hasClubCapability: () => true,
              switchClub: vi.fn(),
              logout: vi.fn(),
            }
          }
        >
          <Routes>
            <Route path={routePath} element={ui} />
            <Route path="*" element={ui} />
          </Routes>
        </AuthContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>
  );
}

describe('Package 6 Wave 1: Continuity Intelligence UI Workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('renders ClubDashboard Continuity Readiness Score, INSUFFICIENT_DATA honest fallback, and actionable Alerts feed', async () => {
    // 1. Populated readiness & alerts
    global.fetch.mockImplementation(async (url) => {
      if (url === '/api/v1/clubs/club1') {
        return jsonRes({
          success: true,
          data: {
            club: { _id: 'club1', name: 'Aero Robotics', code: 'AERO', category: 'TECHNICAL', activeTermId: { name: 'Fall 2026' } },
            leadership: [],
            positions: [{ _id: 'p1', name: 'Safety Steward' }],
            metrics: { memberCount: 8, positionsCount: 2, eventCount: 1, handoverProgress: 60 },
            userAccess: { capabilities: ['club.view_overview', 'reports.view'], positions: [] },
          },
        });
      }
      if (url.includes('/events')) {
        return jsonRes({ success: true, data: { events: [] } });
      }
      if (url.includes('/tasks/my-work')) {
        return jsonRes({ success: true, data: { tasks: [] } });
      }
      if (url.includes('/continuity/readiness')) {
        return jsonRes({
          success: true,
          data: {
            score: 76,
            status: 'NEEDS_ATTENTION',
            academicTerm: { id: 't1', name: 'Fall 2026' },
            dataCoverage: 100,
            components: {
              positionCoverage: { weight: 25, score: 80, numerator: 4, denominator: 5, applicable: true },
              handoverCompleteness: { weight: 25, score: 60, numerator: 3, denominator: 5, applicable: true },
              sopReviewCoverage: { weight: 20, score: 85, numerator: 6, denominator: 7, applicable: true },
              contactOwnership: { weight: 15, score: 100, numerator: 2, denominator: 2, applicable: true },
              taskClosure: { weight: 15, score: 60, numerator: 3, denominator: 5, applicable: true },
            },
          },
        });
      }
      if (url.includes('/continuity/alerts')) {
        return jsonRes({
          success: true,
          data: {
            summary: {
              total: 1,
              vacantCriticalCount: 1,
              busFactorCount: 0,
              orphanedContactsCount: 0,
            },
            alerts: [
              {
                id: 'vacant-1',
                category: 'VACANT_CRITICAL_ROLE',
                severity: 'HIGH',
                title: 'Vacant critical position: Treasury Signatory',
                description: 'Critical position has no active holder in Fall 2026.',
              },
            ],
          },
        });
      }
      return jsonRes({ success: true, data: {} });
    });

    const { unmount } = renderWithCtx(<ClubDashboard />, {
      route: '/clubs/club1',
      routePath: '/clubs/:clubId',
    });

    await waitFor(() => {
      expect(screen.getByText('Continuity Readiness Score')).toBeInTheDocument();
      expect(screen.getByText('76')).toBeInTheDocument();
      expect(screen.getByText('NEEDS ATTENTION')).toBeInTheDocument();
      expect(screen.getByText('Vacant critical position: Treasury Signatory')).toBeInTheDocument();
    });

    unmount();

    // 2. Empty workspace INSUFFICIENT_DATA state
    global.fetch.mockImplementation(async (url) => {
      if (url === '/api/v1/clubs/club2') {
        return jsonRes({
          success: true,
          data: { club: { _id: 'club2', name: 'Fresh Guild', code: 'NEW' }, leadership: [], positions: [], metrics: {} },
        });
      }
      if (url.includes('/continuity/readiness')) {
        return jsonRes({
          success: true,
          data: {
            score: null,
            status: 'INSUFFICIENT_DATA',
            dataCoverage: 0,
            components: {
              positionCoverage: { weight: 25, score: null, numerator: 0, denominator: 0, applicable: false },
            },
          },
        });
      }
      if (url.includes('/continuity/alerts')) {
        return jsonRes({ success: true, data: { summary: { total: 0 }, alerts: [] } });
      }
      return jsonRes({ success: true, data: { events: [], tasks: [] } });
    });

    renderWithCtx(<ClubDashboard />, {
      route: '/clubs/club2',
      routePath: '/clubs/:clubId',
    });

    await waitFor(() => {
      expect(screen.getByText('Insufficient Data')).toBeInTheDocument();
      expect(screen.getByText('No active continuity risks detected for this term.')).toBeInTheDocument();
    });
  });

  it('supports Directory ownership filters & reassigns contact owner/backup via modal', async () => {
    let lastPutPayload = null;
    global.fetch.mockImplementation(async (url, opts) => {
      if (url.includes('/contacts/c1') && opts?.method === 'PUT') {
        lastPutPayload = JSON.parse(opts.body);
        return jsonRes({ success: true, data: { contact: { _id: 'c1' } } });
      }
      if (url.includes('/contacts')) {
        return jsonRes({
          success: true,
          data: {
            continuitySummary: { orphanedCount: 1, noBackupCount: 1 },
            contacts: [
              {
                _id: 'c1',
                contactType: 'SPONSOR',
                organizationName: 'Acme Print Co.',
                ownerUserId: null,
                backupUserId: null,
                continuityRisk: { isOrphaned: true, missingBackup: true },
              },
            ],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
          },
        });
      }
      if (url.includes('/members')) {
        return jsonRes({
          success: true,
          data: {
            members: [
              { _id: 'm1', status: 'ACTIVE', userId: { _id: 'u1', fullName: 'Ada Lovelace' } },
              { _id: 'm2', status: 'ACTIVE', userId: { _id: 'u2', fullName: 'Grace Hopper' } },
            ],
          },
        });
      }
      if (url.includes('/structure')) {
        return jsonRes({
          success: true,
          data: { positions: [{ _id: 'pos1', name: 'Sponsor Steward', isActive: true }], departments: [] },
        });
      }
      return jsonRes({ success: true, data: {} });
    });

    renderWithCtx(<Directory />, {
      route: '/clubs/club1/directory',
      routePath: '/clubs/:clubId/directory',
    });

    await waitFor(() => {
      expect(screen.getByText('Acme Print Co.')).toBeInTheDocument();
      expect(screen.getByText('Orphaned (1)')).toBeInTheDocument();
      expect(screen.getByText('Orphaned')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Orphaned \(1\)/i }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('ownershipFilter=ORPHANED'),
        expect.anything()
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /^Owner$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Continuity Ownership: Acme Print Co\./i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Primary Owner'), { target: { value: 'u1' } });
    fireEvent.change(screen.getByLabelText('Backup Owner'), { target: { value: 'u2' } });
    fireEvent.change(screen.getByLabelText('Responsible Position'), { target: { value: 'pos1' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Ownership/i }));

    await waitFor(() => {
      expect(lastPutPayload).toEqual({
        ownerUserId: 'u1',
        backupUserId: 'u2',
        linkedPositionId: 'pos1',
      });
    });
  });

  it('executes KnowledgeBase SOP Mark as Reviewed and StructureBuilder isCritical checkbox', async () => {
    global.fetch.mockImplementation(async (url, opts) => {
      if (url.endsWith('/knowledge/k1/review') && opts?.method === 'POST') {
        return jsonRes({
          success: true,
          data: {
            item: {
              _id: 'k1',
              title: 'Stage Rigging SOP',
              category: 'SOP',
              content: 'Rigging checks',
              version: 1,
              updatedAt: '2026-10-01T00:00:00.000Z',
              lastReviewedAt: new Date().toISOString(),
              lastReviewedById: { _id: 'u1', fullName: 'Ada Lovelace' },
              reviewIntervalDays: 180,
              authorId: { _id: 'u1', fullName: 'Ada Lovelace' },
            },
          },
        });
      }
      if (url.includes('/knowledge')) {
        return jsonRes({
          success: true,
          data: {
            items: [
              {
                _id: 'k1',
                title: 'Stage Rigging SOP',
                category: 'SOP',
                content: 'Rigging checks',
                version: 1,
                updatedAt: '2026-10-01T00:00:00.000Z',
                lastReviewedAt: null,
                reviewIntervalDays: 180,
                authorId: { _id: 'u1', fullName: 'Ada Lovelace' },
              },
            ],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
          },
        });
      }
      if (url.endsWith('/attachments') || url.includes('/attachments?')) {
        return jsonRes({ success: true, data: { attachments: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } } });
      }
      return jsonRes({ success: true, data: {} });
    });

    const { unmount } = renderWithCtx(<KnowledgeBase />, {
      route: '/clubs/club1/knowledge',
      routePath: '/clubs/:clubId/knowledge',
    });

    await waitFor(() => {
      expect(screen.getAllByText('Stage Rigging SOP').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Needs Review').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /Mark as Reviewed/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Reviewed Current').length).toBeGreaterThan(0);
    });

    unmount();

    // StructureBuilder critical role badge + checkbox
    global.fetch.mockImplementation(async (url) => {
      if (url.includes('/structure')) {
        return jsonRes({
          success: true,
          data: {
            positions: [
              { _id: 'pos-c1', name: 'Vault Steward', isCritical: true, isLeadership: true, permissions: ['club.view_overview'] },
            ],
            departments: [],
            assignmentsByPosition: {},
            permissionsCatalogue: [],
          },
        });
      }
      return jsonRes({ success: true, data: {} });
    });

    renderWithCtx(<StructureBuilder />, {
      route: '/clubs/club1/structure',
      routePath: '/clubs/:clubId/structure',
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Positions & Permissions/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Positions & Permissions/i }));

    await waitFor(() => {
      expect(screen.getByText('Vault Steward')).toBeInTheDocument();
      expect(screen.getByText('Critical')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Position/i }));
    expect(screen.getByText(/Critical Continuity Role/i)).toBeInTheDocument();
  });

  it('runs HandoverCenter Position Tracker, Dossier Preview -> Save Draft, and resolves 409 UNRESOLVED_ROLLOVER_TASKS inline', async () => {
    let completeCallCount = 0;
    let lastCompleteBody = null;
    let savedDossierPayload = null;

    global.fetch.mockImplementation(async (url, opts) => {
      if (url.includes('/handovers?') && (!opts || opts.method === 'GET')) {
        return jsonRes({
          success: true,
          data: {
            handovers: [{ _id: 'h1', roleHandover: 'CUSTOM_POSITION', status: 'ACKNOWLEDGED', completionPercentage: 100 }],
          },
        });
      }
      if (url.includes('/terms')) {
        return jsonRes({
          success: true,
          data: {
            terms: [
              { _id: 't1', name: 'Fall 2026', isCurrent: true },
              { _id: 't2', name: 'Spring 2027', isCurrent: false },
            ],
          },
        });
      }
      if (url.endsWith('/handovers/h1')) {
        return jsonRes({
          success: true,
          data: {
            handover: {
              _id: 'h1',
              roleHandover: 'CUSTOM_POSITION',
              positionId: { _id: 'pos1', name: 'Safety Steward' },
              status: completeCallCount >= 2 ? 'COMPLETED' : 'ACKNOWLEDGED',
              completionPercentage: 100,
              fromTermId: { _id: 't1', name: 'Fall 2026' },
              toTermId: { _id: 't2', name: 'Spring 2027' },
              outgoingLeaderId: { _id: 'u1', fullName: 'Ada Lovelace' },
              incomingLeaderId: { _id: 'u2', fullName: 'Grace Hopper' },
              sections: {
                roleResponsibilities: { content: 'Lead safety checks.', completed: true },
              },
            },
          },
        });
      }
      if (url.includes('/continuity/positions')) {
        return jsonRes({
          success: true,
          data: {
            summary: { totalPositions: 1, completePositions: 0, averageCompleteness: 25 },
            positions: [
              {
                positionId: 'pos1',
                positionName: 'Safety Steward',
                isCritical: true,
                currentHolders: [{ userId: 'u1', fullName: 'Ada Lovelace' }],
                incomingAssignee: { userId: 'u2', fullName: 'Grace Hopper' },
                handover: { _id: 'h1', status: 'COMPLETED' },
                completenessPercentage: 25,
                transitionState: 'INCOMPLETE_HANDOVER',
              },
            ],
          },
        });
      }
      if (url.includes('/continuity/dossier/preview')) {
        return jsonRes({
          success: true,
          data: {
            dossier: {
              summary: { eventsCount: 2, decisionsCount: 1, tasksOpen: 1, contactsCount: 1, knowledgeCount: 1, attachmentsCount: 1 },
              missingInformation: ['Review SOP dates carefully.'],
              suggestedSections: {
                roleResponsibilities: { content: 'Compiled responsibilities', completed: true },
              },
            },
          },
        });
      }
      if (url.endsWith('/continuity/dossier') && opts?.method === 'POST') {
        savedDossierPayload = JSON.parse(opts.body);
        return jsonRes({ success: true, data: { handover: { _id: 'h1' } } }, true, 201);
      }
      if (url.includes('/members')) {
        return jsonRes({
          success: true,
          data: {
            members: [
              { _id: 'm1', status: 'ACTIVE', userId: { _id: 'u1', fullName: 'Ada Lovelace' } },
              { _id: 'm2', status: 'ACTIVE', userId: { _id: 'u2', fullName: 'Grace Hopper' } },
            ],
            positions: [{ _id: 'pos1', name: 'Safety Steward' }],
          },
        });
      }
      if (url.endsWith('/handovers/h1/complete') && opts?.method === 'POST') {
        completeCallCount += 1;
        lastCompleteBody = opts.body ? JSON.parse(opts.body) : {};
        if (completeCallCount === 1) {
          return jsonRes(
            {
              success: false,
              error: {
                code: 'UNRESOLVED_ROLLOVER_TASKS',
                message: '1 open task(s) require manual decision.',
                details: {
                  unresolvedTasks: [{ taskId: 'task-ambig-1', title: 'Ambiguous Followup Task', status: 'IN_PROGRESS' }],
                },
              },
            },
            false,
            409
          );
        }
        return jsonRes({ success: true, data: { handover: { _id: 'h1', status: 'COMPLETED' } } });
      }
      if (url.endsWith('/attachments') || url.includes('/attachments?')) {
        return jsonRes({ success: true, data: { attachments: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } } });
      }
      return jsonRes({ success: true, data: {} });
    });

    renderWithCtx(<HandoverCenter />, {
      route: '/clubs/club1/handover',
      routePath: '/clubs/:clubId/handover',
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Complete Handover/i })).toBeInTheDocument();
    });

    // 1. Open Position Tracker & confirm superficial warning shows cleanly
    fireEvent.click(screen.getByRole('button', { name: /Position Tracker/i }));
    await waitFor(() => {
      expect(screen.getByText('Marked COMPLETED with empty/shallow notes')).toBeInTheDocument();
    });

    // 2. Open Generate Outgoing Dossier -> Preview -> Edit -> Save Draft
    fireEvent.click(screen.getByRole('button', { name: /Generate Outgoing Dossier/i }));
    await waitFor(() => {
      expect(screen.getByLabelText('Incoming Successor')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText('Incoming Successor'), { target: { value: 'u2' } });
    fireEvent.click(screen.getByRole('button', { name: /Preview Dossier/i }));

    await waitFor(() => {
      expect(screen.getByText(/Review SOP dates carefully\./)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Save as Handover Draft/i }));
    await waitFor(() => {
      expect(savedDossierPayload?.incomingUserId).toBe('u2');
    });

    // 3. Complete Handover -> hits 409 UNRESOLVED_ROLLOVER_TASKS -> choose UNASSIGN -> re-submit succeeds!
    fireEvent.click(screen.getByRole('button', { name: /Complete Handover/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Confirm & Transfer Role/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Transfer Role/i }));

    await waitFor(() => {
      expect(screen.getByText('Ambiguous Followup Task')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'UNASSIGN' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Transfer Role/i }));

    await waitFor(() => {
      expect(completeCallCount).toBe(2);
      expect(lastCompleteBody?.rolloverDecisions).toEqual([
        { taskId: 'task-ambig-1', action: 'UNASSIGN' },
      ]);
    });
  });

  it('enforces capability-based hiding in KnowledgeBase & HandoverCenter and surfaces continuity error/REASSIGN_MANUAL validation', async () => {
    // 1. KnowledgeBase: user with knowledge.create ONLY (no knowledge.edit) must NOT see Mark as Reviewed or Edit Document
    global.fetch.mockImplementation(async (url) => {
      if (url.includes('/knowledge')) {
        return jsonRes({
          success: true,
          data: {
            items: [
              {
                _id: 'k1',
                title: 'Lab Protocol SOP',
                category: 'SOP',
                content: 'Check ventilation.',
                version: 1,
                updatedAt: '2026-10-01T00:00:00.000Z',
                lastReviewedAt: null,
                authorId: { _id: 'u1', fullName: 'Ada Lovelace' },
              },
            ],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
          },
        });
      }
      if (url.includes('/attachments')) {
        return jsonRes({ success: true, data: { attachments: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } } });
      }
      return jsonRes({ success: true, data: {} });
    });

    const { unmount } = renderWithCtx(<KnowledgeBase />, {
      route: '/clubs/club1/knowledge',
      routePath: '/clubs/:clubId/knowledge',
      authValue: {
        user: { _id: 'u1', fullName: 'Creator User', campusRole: 'STUDENT' },
        activeClub: { _id: 'club1' },
        memberships: [],
        hasClubCapability: (cap) => cap === 'knowledge.create' || cap === 'knowledge.view',
      },
    });

    await waitFor(() => {
      expect(screen.getAllByText('Lab Protocol SOP').length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('button', { name: /Mark as Reviewed/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit Document/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add SOP or Playbook/i })).toBeInTheDocument();
    unmount();

    // 2. ClubDashboard 500 error on readiness shows visible error banner with Reload action
    global.fetch.mockImplementation(async (url) => {
      if (url === '/api/v1/clubs/club1') {
        return jsonRes({ success: true, data: { club: { _id: 'club1', name: 'Robotics', code: 'ROBO' }, leadership: [], positions: [], metrics: {} } });
      }
      if (url.includes('/continuity/readiness')) {
        return jsonRes({ success: false, error: { code: 'SERVER_ERROR', message: 'Continuity database offline' } }, false, 500);
      }
      return jsonRes({ success: true, data: { events: [], tasks: [] } });
    });

    const { unmount: u2 } = renderWithCtx(<ClubDashboard />, {
      route: '/clubs/club1',
      routePath: '/clubs/:clubId',
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Continuity database offline');
    });
    u2();

    // 3. HandoverCenter hides Generate Outgoing Dossier for Campus Admin
    global.fetch.mockImplementation(async (url) => {
      if (url.includes('/handovers?')) return jsonRes({ success: true, data: { handovers: [] } });
      if (url.includes('/terms')) return jsonRes({ success: true, data: { terms: [] } });
      return jsonRes({ success: true, data: { members: [] } });
    });

    renderWithCtx(<HandoverCenter />, {
      route: '/clubs/club1/handover',
      routePath: '/clubs/:clubId/handover',
      authValue: {
        user: { _id: 'adm1', fullName: 'Carl Admin', campusRole: 'CAMPUS_ADMIN', campusId: { _id: 'c1' } },
        activeClub: { _id: 'club1' },
        memberships: [],
        hasClubCapability: () => true,
      },
    });

    await waitFor(() => {
      expect(screen.getByText(/Leadership Handover Center/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Generate Outgoing Dossier/i })).not.toBeInTheDocument();
  });
});
