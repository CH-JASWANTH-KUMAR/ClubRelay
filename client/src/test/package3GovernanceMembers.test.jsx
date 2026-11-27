import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { CampusDashboard } from '../pages/CampusDashboard';
import { Members } from '../pages/Members';

const mockToast = { addToast: vi.fn() };

function mockJsonResponse(body, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

function renderWithAuth(ui, authValue, initialRoute = '/campus') {
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <ToastContext.Provider value={mockToast}>
        <AuthContext.Provider value={authValue}>
          <Routes>
            <Route path="/campus" element={ui} />
            <Route path="/clubs/:clubId/members" element={ui} />
            <Route path="/my-work" element={<div>My Work Destination</div>} />
            <Route path="/onboarding" element={<div>Onboarding Wizard</div>} />
            <Route path="*" element={ui} />
          </Routes>
        </AuthContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>
  );
}

describe('Package 3 Governance & Member Lifecycle UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  describe('CampusDashboard Governance & Platform Provisioning Queues', () => {
    const campusAdminUser = {
      _id: 'u-campus-admin',
      fullName: 'Dean Admin',
      email: 'dean@alpha.edu',
      campusRole: 'CAMPUS_ADMIN',
      platformRole: 'NONE',
      campusId: { _id: 'campus-1', name: 'Alpha University' },
    };

    const platformOperatorUser = {
      _id: 'u-platform-op',
      fullName: 'Platform Admin',
      email: 'ops@clubrelay.app',
      campusRole: 'CAMPUS_ADMIN',
      platformRole: 'PLATFORM_ADMIN',
      campusId: { _id: 'campus-1', name: 'Alpha University' },
    };

    const regularStudent = {
      _id: 'u-student',
      fullName: 'Regular Student',
      email: 'student@alpha.edu',
      campusRole: 'STUDENT',
      platformRole: 'NONE',
      campusId: { _id: 'campus-1', name: 'Alpha University' },
    };

    it('hides governance tabs from plain students and enforces strict role gating', async () => {
      global.fetch.mockResolvedValue(
        mockJsonResponse({
          success: true,
          data: { campus: campusAdminUser.campusId, stats: {}, clubs: [], currentTerm: null },
        })
      );

      renderWithAuth(<CampusDashboard />, {
        user: regularStudent,
        switchClub: vi.fn(),
        refreshUser: vi.fn(),
      });

      await waitFor(() => {
        expect(screen.getByText(/Registered Student Organizations/i)).toBeInTheDocument();
      });

      expect(screen.queryByRole('button', { name: /Club Moderation Queue/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Campus Provisioning Queue/i })).not.toBeInTheDocument();
    });

    it('renders Club Moderation Queue for Campus Admin and executes transitions via modal without window.confirm', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockImplementation(() => true);

      global.fetch
        // initial /campus/dashboard
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { campus: campusAdminUser.campusId, stats: { activeClubsCount: 1 }, clubs: [] },
          })
        )
        // governance queue fetch on tab open
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: {
              clubs: [
                {
                  _id: 'club-pending-1',
                  name: 'Quantum Robotics',
                  code: 'QRB1',
                  category: 'TECHNICAL',
                  status: 'PENDING_REVIEW',
                  workspaceOwnerId: { fullName: 'Olivia Owner' },
                },
              ],
              pagination: { page: 1, totalPages: 1, total: 1 },
            },
          })
        )
        // POST reject
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { status: 'INACTIVE', club: { _id: 'club-pending-1', status: 'INACTIVE' } },
          })
        )
        // refresh queue + refresh campus dashboard
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { clubs: [], pagination: { page: 1, totalPages: 1, total: 0 } },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { campus: campusAdminUser.campusId, stats: { activeClubsCount: 1 }, clubs: [] },
          })
        );

      renderWithAuth(<CampusDashboard />, {
        user: campusAdminUser,
        switchClub: vi.fn(),
        refreshUser: vi.fn(),
      });

      const modTab = await screen.findByRole('button', { name: /Club Moderation Queue/i });
      expect(screen.queryByRole('button', { name: /Campus Provisioning Queue/i })).not.toBeInTheDocument();
      fireEvent.click(modTab);

      await waitFor(() => {
        expect(screen.getByText('Quantum Robotics')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Reject/i }));
      const reasonBox = await screen.findByPlaceholderText(
        /Document rationale for the institutional audit log/i
      );
      fireEvent.change(reasonBox, { target: { value: 'Charter missing advisor signature' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirm/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/v1/campuses/campus-1/governance/clubs/club-pending-1/reject',
          expect.objectContaining({ method: 'POST' })
        );
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      confirmSpy.mockRestore();
    });

    it('renders Campus Provisioning Queue for PLATFORM_ADMIN and provisions campus requests', async () => {
      global.fetch
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { campus: platformOperatorUser.campusId, stats: {}, clubs: [] },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: {
              requests: [
                {
                  _id: 'cr-1',
                  universityName: 'Gamma Polytechnic',
                  domain: 'gamma.edu',
                  email: 'dean@gamma.edu',
                  city: 'Boston',
                  status: 'SUBMITTED',
                },
              ],
              pagination: { page: 1, totalPages: 1, total: 1 },
            },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { campus: { _id: 'c-gamma', name: 'Gamma Polytechnic' }, request: { status: 'PROVISIONED' } },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { requests: [], pagination: { page: 1, totalPages: 1, total: 0 } },
          })
        );

      renderWithAuth(<CampusDashboard />, {
        user: platformOperatorUser,
        switchClub: vi.fn(),
        refreshUser: vi.fn(),
      });

      const crTab = await screen.findByRole('button', { name: /Campus Provisioning Queue/i });
      fireEvent.click(crTab);

      await waitFor(() => {
        expect(screen.getByText('Gamma Polytechnic')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Provision Campus/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/v1/governance/campus-requests/cr-1/approve',
          expect.objectContaining({ method: 'POST' })
        );
      });
    });
  });

  describe('Members Lifecycle UX (Leave, Remove, Vacant Positions, Pagination)', () => {
    const clubObj = {
      _id: 'club-1',
      name: 'Design Guild',
      code: 'DSGN',
      workspaceOwnerId: 'u-owner',
    };

    const ownerUser = {
      _id: 'u-owner',
      fullName: 'Olivia Owner',
      email: 'olivia@alpha.edu',
      campusRole: 'STUDENT',
      campusId: { _id: 'campus-1', name: 'Alpha University' },
    };

    const memberUser = {
      _id: 'u-member-2',
      fullName: 'Maya Regular',
      email: 'maya@alpha.edu',
      campusRole: 'STUDENT',
      campusId: { _id: 'campus-1', name: 'Alpha University' },
    };

    it('allows manager to remove another member, displays vacant positions, and disables owner self-leave', async () => {
      global.fetch
        .mockResolvedValueOnce(mockJsonResponse({ success: true, data: { terms: [] } }))
        .mockResolvedValueOnce(mockJsonResponse({ success: true, data: { joinRequests: [] } }))
        .mockResolvedValueOnce(mockJsonResponse({ success: true, data: { invitations: [] } }))
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: {
              members: [
                {
                  _id: 'cm-owner',
                  userId: ownerUser,
                  status: 'ACTIVE',
                  isWorkspaceOwner: true,
                  assignedPositions: [{ _id: 'a-1', status: 'ACTIVE', positionId: { _id: 'p-1', name: 'Studio Lead' } }],
                },
                {
                  _id: 'cm-2',
                  userId: memberUser,
                  status: 'ACTIVE',
                  isWorkspaceOwner: false,
                  assignedPositions: [],
                },
              ],
              positions: [
                { _id: 'p-1', name: 'Studio Lead' },
                { _id: 'p-vacant', name: 'Treasurer' },
              ],
              pagination: { page: 1, totalPages: 2, total: 22, hasPrevPage: false, hasNextPage: true },
            },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            message: 'Member removed from active organization roster.',
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: {
              members: [
                {
                  _id: 'cm-owner',
                  userId: ownerUser,
                  status: 'ACTIVE',
                  isWorkspaceOwner: true,
                  assignedPositions: [{ _id: 'a-1', status: 'ACTIVE', positionId: { _id: 'p-1', name: 'Studio Lead' } }],
                },
              ],
              positions: [
                { _id: 'p-1', name: 'Studio Lead' },
                { _id: 'p-vacant', name: 'Treasurer' },
              ],
              pagination: { page: 1, totalPages: 2, total: 21, hasPrevPage: false, hasNextPage: true },
            },
          })
        );

      renderWithAuth(
        <Members />,
        {
          user: ownerUser,
          activeClub: clubObj,
          hasClubCapability: () => true,
          refreshUser: vi.fn(),
        },
        '/clubs/club-1/members'
      );

      await waitFor(() => {
        expect(screen.getByText('Maya Regular')).toBeInTheDocument();
      });

      // Owner leave button is disabled until ownership is transferred
      const ownerLeaveBtn = screen.getByRole('button', { name: /Owner \(Transfer to Leave\)/i });
      expect(ownerLeaveBtn).toBeDisabled();

      // Vacant positions banner & Include Inactive / Left toggle & pagination visible
      expect(screen.getByText(/Vacant Positions \(1\):/i)).toBeInTheDocument();
      expect(screen.getAllByText('Treasurer').length).toBeGreaterThanOrEqual(2);
      expect(screen.getByLabelText(/Include Inactive \/ Left/i)).toBeInTheDocument();
      expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();

      // Remove non-owner member via modal
      fireEvent.click(screen.getByTitle('Remove member'));
      const reasonInput = await screen.findByPlaceholderText(/Reason for member removal/i);
      fireEvent.change(reasonInput, { target: { value: 'Inactive this semester' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirm Removal/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/v1/clubs/club-1/members/cm-2',
          expect.objectContaining({ method: 'DELETE' })
        );
      });
    });

    it('lets regular active members voluntarily leave via modal and hides admin remove controls', async () => {
      const refreshMock = vi.fn();
      global.fetch
        .mockResolvedValueOnce(mockJsonResponse({ success: true, data: { terms: [] } }))
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: {
              members: [
                {
                  _id: 'cm-owner',
                  userId: ownerUser,
                  status: 'ACTIVE',
                  isWorkspaceOwner: true,
                  positions: [{ _id: 'p-1', name: 'Studio Lead' }],
                },
                {
                  _id: 'cm-2',
                  userId: memberUser,
                  status: 'ACTIVE',
                  isWorkspaceOwner: false,
                  positions: [],
                },
              ],
              vacantPositions: [],
              pagination: { page: 1, totalPages: 1, total: 2 },
            },
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            success: true,
            data: { clubId: 'club-1', status: 'LEFT' },
          })
        );

      renderWithAuth(
        <Members />,
        {
          user: memberUser,
          activeClub: clubObj,
          hasClubCapability: (cap) => cap === 'club.view_overview' || cap === 'members.view',
          refreshUser: refreshMock,
        },
        '/clubs/club-1/members'
      );

      await waitFor(() => {
        expect(screen.getByText('Maya Regular')).toBeInTheDocument();
      });

      expect(screen.queryByTitle('Remove member')).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Include Inactive \/ Left/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Leave Club/i }));
      const noteInput = await screen.findByPlaceholderText(/Graduating or stepping down/i);
      fireEvent.change(noteInput, { target: { value: 'Graduating' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirm Leave/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/v1/clubs/club-1/leave',
          expect.objectContaining({ method: 'POST' })
        );
        expect(refreshMock).toHaveBeenCalled();
        expect(screen.getByText('My Work Destination')).toBeInTheDocument();
      });
    });
  });
});
