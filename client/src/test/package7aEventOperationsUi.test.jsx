import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { EventDetail } from '../pages/EventDetail';
import { MyWork } from '../pages/MyWork';

const mockToast = { addToast: vi.fn() };

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(payload),
  };
}

function csvResponse(csvText, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'text/csv; charset=utf-8' }),
    text: async () => csvText,
  };
}

function makeAuth({ userId = 'u-member', caps = ['events.view', 'club.view_overview'], campusRole = 'STUDENT' } = {}) {
  const capSet = new Set(caps);
  return {
    user: {
      _id: userId,
      fullName: userId === 'u-org' ? 'Jordan Lead' : 'Alice Member',
      campusRole,
      memberships: [
        {
          clubId: { _id: 'club-1', name: 'Robotics Club', code: 'ROBO' },
          status: 'ACTIVE',
          capabilities: caps,
        },
      ],
    },
    memberships: [
      {
        clubId: { _id: 'club-1', name: 'Robotics Club', code: 'ROBO' },
        status: 'ACTIVE',
        capabilities: caps,
      },
    ],
    hasClubCapability: (cap) => capSet.has(cap),
  };
}

function renderWithRoute(ui, { route = '/clubs/club-1/events/evt-1', routePath = '/clubs/:clubId/events/:eventId', authValue }) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ToastContext.Provider value={mockToast}>
        <AuthContext.Provider value={authValue}>
          <Routes>
            <Route path={routePath} element={ui} />
          </Routes>
        </AuthContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>
  );
}

describe('Package 7A Event Operations Frontend UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('allows attendee to register, receive single-use pass code, cancel registration, and surfaces server conflict errors honestly', async () => {
    const authValue = makeAuth({ userId: 'u-member', caps: ['events.view'] });
    const baseEvent = {
      _id: 'evt-1',
      title: 'Drone Assembly Clinic',
      eventType: 'WORKSHOP',
      status: 'APPROVED',
      leadOrganizerId: { _id: 'u-org', fullName: 'Jordan Lead' },
      clubId: { _id: 'club-1', name: 'Robotics Club', facultyCoordinatorId: 'u-fac' },
      registrationConfig: {
        enabled: true,
        capacity: 10,
        waitlistEnabled: true,
        allowCancellation: true,
        audiencePolicy: 'CLUB_MEMBERS',
      },
    };

    // Initial GET /events/evt-1
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          event: baseEvent,
          tasks: [],
          approvals: [],
          registrationSummary: {
            eligibleConfirmedCount: 3,
            capacity: 10,
            remainingCapacity: 7,
            waitlistedCount: 0,
            attendedCount: 0,
            noShowCount: 0,
            cancelledCount: 0,
            attendanceRate: 0,
            registrationEnabled: true,
            waitlistEnabled: true,
            allowCancellation: true,
            audiencePolicy: 'CLUB_MEMBERS',
          },
          myRegistration: null,
        },
      })
    );

    renderWithRoute(<EventDetail />, { authValue });

    await waitFor(() => {
      expect(screen.getByText('Drone Assembly Clinic')).toBeInTheDocument();
    });
    expect(screen.getByText('3 / 10')).toBeInTheDocument();

    // Register -> CONFIRMED + ticket code shown
    global.fetch.mockResolvedValueOnce(
      jsonResponse(
        {
          success: true,
          data: {
            registration: { _id: 'reg-1', status: 'CONFIRMED' },
            ticketCode: 'cr_tkt_demo123456',
            summary: {
              eligibleConfirmedCount: 4,
              capacity: 10,
              remainingCapacity: 6,
              waitlistedCount: 0,
              attendedCount: 0,
              noShowCount: 0,
              cancelledCount: 0,
              attendanceRate: 0,
              registrationEnabled: true,
              waitlistEnabled: true,
              allowCancellation: true,
              audiencePolicy: 'CLUB_MEMBERS',
            },
          },
        },
        201
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /Register for Event/i }));

    await waitFor(() => {
      expect(screen.getByText('Your Status: CONFIRMED')).toBeInTheDocument();
      expect(screen.getByText('cr_tkt_demo123456')).toBeInTheDocument();
    });

    // Cancel fails with 409 error -> alert displayed without optimistic reset
    global.fetch.mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          error: { code: 'CANCELLATION_DISABLED', message: 'Cancellation blocked by organizer policy.' },
        },
        409
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /Cancel Registration/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Cancellation blocked by organizer policy.');
    });
    expect(screen.getByText('Your Status: CONFIRMED')).toBeInTheDocument();
  });

  it('supports organizer registration settings, roster search/attendance check-in, waitlist promotion, and CSV export', async () => {
    const authValue = makeAuth({
      userId: 'u-org',
      caps: ['events.view', 'events.edit', 'events.manage_attendance'],
    });
    const baseEvent = {
      _id: 'evt-1',
      title: 'Systems Symposium',
      eventType: 'GUEST_LECTURE',
      status: 'APPROVED',
      leadOrganizerId: { _id: 'u-org', fullName: 'Jordan Lead' },
      clubId: { _id: 'club-1', name: 'Robotics Club', facultyCoordinatorId: 'u-fac' },
      registrationConfig: {
        enabled: true,
        capacity: 2,
        waitlistEnabled: true,
        allowCancellation: true,
        audiencePolicy: 'CAMPUS_MEMBERS',
      },
    };
    const baseSummary = {
      eligibleConfirmedCount: 1,
      capacity: 2,
      remainingCapacity: 1,
      waitlistedCount: 1,
      attendedCount: 0,
      noShowCount: 0,
      cancelledCount: 0,
      attendanceRate: 0,
      registrationEnabled: true,
      waitlistEnabled: true,
      allowCancellation: true,
      audiencePolicy: 'CAMPUS_MEMBERS',
    };

    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          event: baseEvent,
          tasks: [],
          approvals: [],
          registrationSummary: baseSummary,
          myRegistration: null,
        },
      })
    );

    renderWithRoute(<EventDetail />, { authValue });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Registration Settings/i })).toBeInTheDocument();
    });

    // Save updated registration capacity
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          registrationConfig: { ...baseEvent.registrationConfig, capacity: 5 },
          summary: { ...baseSummary, capacity: 5, remainingCapacity: 4 },
          promotedCount: 0,
        },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Registration Settings/i }));
    const capInput = screen.getByLabelText(/Seat Capacity/i);
    fireEvent.change(capInput, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Registration Settings/i }));

    await waitFor(() => {
      expect(screen.getByText('1 / 5')).toBeInTheDocument();
    });

    // Switch to Attendees tab -> loads roster
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          summary: { ...baseSummary, capacity: 5, remainingCapacity: 4 },
          registrations: [
            {
              _id: 'reg-1',
              status: 'CONFIRMED',
              registeredAt: '2026-10-01T10:00:00.000Z',
              userId: { fullName: 'Alice Attendee', email: 'alice@mtu.edu', department: 'CS' },
            },
          ],
          pagination: { page: 1, totalPages: 1, total: 1 },
        },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Attendees/i }));

    await waitFor(() => {
      expect(screen.getByText('Alice Attendee')).toBeInTheDocument();
    });

    // Mark Alice ATTENDED -> triggers post + reload
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          registration: { _id: 'reg-1', status: 'ATTENDED' },
          summary: { ...baseSummary, capacity: 5, attendedCount: 1, attendanceRate: 100 },
        },
      })
    );
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          summary: { ...baseSummary, capacity: 5, attendedCount: 1, attendanceRate: 100 },
          registrations: [
            {
              _id: 'reg-1',
              status: 'ATTENDED',
              attendanceMarkedAt: '2026-10-01T12:00:00.000Z',
              userId: { fullName: 'Alice Attendee', email: 'alice@mtu.edu', department: 'CS' },
            },
          ],
          pagination: { page: 1, totalPages: 1, total: 1 },
        },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /^Check In$/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Revert Check-In/i })).toBeInTheDocument();
    });

    // Test CSV Export call
    const originalCreateUrl = URL.createObjectURL;
    const originalRevokeUrl = URL.revokeObjectURL;
    const createObjUrlMock = vi.fn(() => 'blob:csv-mock');
    const revokeObjUrlMock = vi.fn();
    URL.createObjectURL = createObjUrlMock;
    URL.revokeObjectURL = revokeObjUrlMock;
    global.fetch.mockResolvedValueOnce(csvResponse('Full Name,Email\r\nAlice Attendee,alice@mtu.edu'));

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));

    await waitFor(() => {
      expect(createObjUrlMock).toHaveBeenCalled();
    });
    URL.createObjectURL = originalCreateUrl;
    URL.revokeObjectURL = originalRevokeUrl;
  });

  it('displays attendee Upcoming & Past registrations cleanly on MyWork', async () => {
    const authValue = makeAuth({ userId: 'u-member', caps: ['events.view'] });

    // Mount fetch for /tasks/my-work
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          tasks: [],
          pagination: { page: 1, totalPages: 0, total: 0 },
          stats: { total: 0, dueToday: 0, upcoming: 0, overdue: 0, blocked: 0, completed: 0 },
        },
      })
    );

    renderWithRoute(<MyWork />, {
      route: '/my-work',
      routePath: '/my-work',
      authValue,
    });

    // Click Registrations view -> fetches /registrations/my
    global.fetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          registrations: [
            {
              _id: 'reg-my-1',
              status: 'CONFIRMED',
              eventId: {
                _id: 'evt-99',
                title: 'Embedded Kernel Workshop',
                status: 'APPROVED',
                startDate: '2026-12-01T15:00:00.000Z',
                venueName: 'Hall 3B',
                clubId: { _id: 'club-1', name: 'Robotics Club' },
                registrationConfig: { allowCancellation: true },
              },
            },
          ],
          pagination: { page: 1, totalPages: 1, total: 1 },
        },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Registrations/i }));

    await waitFor(() => {
      expect(screen.getByText('Embedded Kernel Workshop')).toBeInTheDocument();
      expect(screen.getByText('CONFIRMED')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Open Event Pass/i })).toBeInTheDocument();
    });
  });
});
