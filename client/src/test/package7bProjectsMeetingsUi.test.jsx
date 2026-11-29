import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { ProjectsList } from '../pages/ProjectsList';
import { ProjectDetail } from '../pages/ProjectDetail';
import { MeetingsList } from '../pages/MeetingsList';
import { MeetingDetail } from '../pages/MeetingDetail';

const mockToast = { addToast: vi.fn() };

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(payload),
  };
}

function makeAuth(caps = ['club.view_overview', 'projects.view', 'projects.create', 'projects.edit', 'projects.manage_tasks', 'events.edit', 'meetings.view', 'meetings.create', 'meetings.edit', 'meetings.manage_attendance', 'decisions.view', 'decisions.record']) {
  const capSet = new Set(caps);
  return {
    user: {
      _id: 'u-1',
      fullName: 'Jordan Lead',
      campusRole: 'STUDENT',
      memberships: [{ clubId: { _id: 'club-1', name: 'Robotics Club', code: 'ROBO' }, status: 'ACTIVE', capabilities: caps }],
    },
    memberships: [{ clubId: { _id: 'club-1', name: 'Robotics Club', code: 'ROBO' }, status: 'ACTIVE', capabilities: caps }],
    hasClubCapability: (c) => capSet.has(c),
  };
}

function renderPage(ui, { route, routePath, auth }) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ToastContext.Provider value={mockToast}>
        <AuthContext.Provider value={auth}>
          <Routes>
            <Route path={routePath} element={ui} />
          </Routes>
        </AuthContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>
  );
}

describe('Package 7B Projects & Meetings Frontend UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('renders ProjectsList, hides creation for view-only users, and allows authorized project creation', async () => {
    // 1. View-only member does not see New Project button
    global.fetch.mockImplementation((url) => {
      if (String(url).includes('/projects?')) {
        return Promise.resolve(jsonResponse({ success: true, data: { projects: [], pagination: { page: 1, totalPages: 0, total: 0 } } }));
      }
      if (String(url).includes('/clubs/club-1/members')) {
        return Promise.resolve(jsonResponse({ success: true, data: { members: [] } }));
      }
      return Promise.resolve(jsonResponse({ success: true, data: { club: { _id: 'club-1' }, departments: [], positions: [] } }));
    });

    const { unmount } = renderPage(<ProjectsList />, {
      route: '/clubs/club-1/projects',
      routePath: '/clubs/:clubId/projects',
      auth: makeAuth(['club.view_overview', 'projects.view']),
    });
    await waitFor(() => expect(screen.getByText(/No projects match your current filters/i)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /New Project/i })).not.toBeInTheDocument();
    unmount();

    // 2. Authorized organizer creates a project
    let projects = [];
    global.fetch.mockImplementation((url, init = {}) => {
      const u = String(url);
      const m = (init.method || 'GET').toUpperCase();
      if (u.includes('/projects?') && m === 'GET') {
        return Promise.resolve(jsonResponse({ success: true, data: { projects, pagination: { page: 1, totalPages: 1, total: projects.length } } }));
      }
      if (u.endsWith('/projects') && m === 'POST') {
        projects = [{ _id: 'p-1', title: 'Autonomous Rover v2', status: 'PLANNED', priority: 'HIGH', ownerId: { fullName: 'Jordan Lead' }, progress: { progressPercent: 0, milestonesTotal: 0, milestonesCompleted: 0, tasksTotal: 0, tasksDone: 0, overdueMilestones: 0, overdueTasks: 0 } }];
        return Promise.resolve(jsonResponse({ success: true, data: { project: projects[0] } }, 201));
      }
      if (u.includes('/members')) return Promise.resolve(jsonResponse({ success: true, data: { members: [] } }));
      return Promise.resolve(jsonResponse({ success: true, data: { club: { _id: 'club-1' }, departments: [], positions: [] } }));
    });

    renderPage(<ProjectsList />, {
      route: '/clubs/club-1/projects',
      routePath: '/clubs/:clubId/projects',
      auth: makeAuth(),
    });

    await waitFor(() => expect(screen.getByRole('button', { name: /New Project/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /New Project/i }));
    fireEvent.change(screen.getByLabelText(/Project Title/i), { target: { value: 'Autonomous Rover v2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Create Project$/i }));

    await waitFor(() => expect(screen.getByText('Autonomous Rover v2')).toBeInTheDocument());
  });

  it('manages milestones, incomplete-milestone closure prompt, and tasks inside ProjectDetail', async () => {
    let milestones = [{ _id: 'ms-1', title: 'Chassis CAD', status: 'IN_PROGRESS', dueDate: null }];
    let tasks = [];

    global.fetch.mockImplementation((url, init = {}) => {
      const u = String(url);
      const m = (init.method || 'GET').toUpperCase();
      if (u.endsWith('/projects/p-1') && m === 'GET') {
        return Promise.resolve(jsonResponse({
          success: true,
          data: {
            project: { _id: 'p-1', title: 'Rover v2', status: 'ACTIVE', ownerId: { fullName: 'Jordan Lead' }, progress: { progressPercent: 25, milestonesTotal: 1, milestonesCompleted: 0, overdueMilestones: 0, tasksTotal: tasks.length, tasksDone: 0, overdueTasks: 0 } },
            milestones,
            tasks,
            linkedEvents: [],
            linkedMeetings: [],
            linkedDecisions: [],
          },
        }));
      }
      if (u.endsWith('/projects/p-1/milestones/ms-1') && m === 'PUT') {
        milestones = [{ ...milestones[0], status: 'COMPLETED' }];
        return Promise.resolve(jsonResponse({ success: true, data: { milestone: milestones[0] } }));
      }
      if (u.endsWith('/projects/p-1/status') && m === 'POST') {
        const body = JSON.parse(init.body || '{}');
        if (!body.forceCloseWithIncompleteMilestones) {
          return Promise.resolve(jsonResponse({
            success: false,
            error: { code: 'INCOMPLETE_PROJECT_MILESTONES', message: 'Incomplete milestones remain.', details: { incompleteMilestones: milestones } },
          }, 409));
        }
        return Promise.resolve(jsonResponse({ success: true, data: { project: { _id: 'p-1', status: 'COMPLETED' } } }));
      }
      if (u.endsWith('/project-tasks') && m === 'POST') {
        tasks = [{ _id: 'pt-1', title: 'Order LiDAR unit', status: 'TODO', priority: 'HIGH', assigneeId: { fullName: 'Jordan Lead' } }];
        return Promise.resolve(jsonResponse({ success: true, data: { task: tasks[0] } }, 201));
      }
      if (u.includes('/members')) return Promise.resolve(jsonResponse({ success: true, data: { members: [] } }));
      if (u.includes('/events')) return Promise.resolve(jsonResponse({ success: true, data: { events: [] } }));
      return Promise.resolve(jsonResponse({ success: true, data: { club: { _id: 'club-1' }, positions: [] } }));
    });

    renderPage(<ProjectDetail />, {
      route: '/clubs/club-1/projects/p-1',
      routePath: '/clubs/:clubId/projects/:projectId',
      auth: makeAuth(),
    });

    await waitFor(() => expect(screen.getByText('Chassis CAD')).toBeInTheDocument());

    // Attempting Complete Project prompts explicit closure modal on 409
    fireEvent.click(screen.getByRole('button', { name: /Complete Project/i }));
    await waitFor(() => expect(screen.getByText('Incomplete Milestones Remaining')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Switch to Tasks tab and add a task
    fireEvent.click(screen.getByRole('button', { name: /Tasks & Actions/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add Task/i }));
    fireEvent.change(screen.getByLabelText(/Task Title/i), { target: { value: 'Order LiDAR unit' } });
    fireEvent.click(screen.getByRole('button', { name: /^Create Task$/i }));

    await waitFor(() => expect(screen.getByText('Order LiDAR unit')).toBeInTheDocument());
  });

  it('supports MeetingsList scheduling and MeetingDetail participants, agenda, finalized minutes, decisions & follow-ups', async () => {
    let minutesStatus = 'DRAFT';
    let decisions = [];
    let followUpActions = [];
    let participants = [{ _id: 'part-1', userId: { _id: 'u-1', fullName: 'Jordan Lead', email: 'jordan@mtu.edu' }, roleLabel: 'Organizer', attendanceStatus: 'INVITED' }];

    global.fetch.mockImplementation((url, init = {}) => {
      const u = String(url);
      const m = (init.method || 'GET').toUpperCase();
      if (u.includes('/meetings?') && m === 'GET') {
        return Promise.resolve(jsonResponse({
          success: true,
          data: {
            meetings: [{ _id: 'm-1', title: 'Sprint Sync', status: 'SCHEDULED', minutesStatus: 'DRAFT', meetingType: 'GENERAL', visibility: 'CLUB_MEMBERS', scheduledStart: '2026-11-10T10:00:00.000Z', scheduledEnd: '2026-11-10T11:00:00.000Z', organizerId: { fullName: 'Jordan Lead' } }],
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        }));
      }
      if (u.endsWith('/meetings/m-1') && m === 'GET') {
        return Promise.resolve(jsonResponse({
          success: true,
          data: {
            meeting: { _id: 'm-1', title: 'Sprint Sync', status: 'IN_PROGRESS', minutesStatus, minutesFinalizedAt: minutesStatus === 'FINALIZED' ? '2026-11-10T11:05:00.000Z' : null, minutesFinalizedById: { fullName: 'Jordan Lead' }, minutesSummary: '', discussionNotes: '', scheduledStart: '2026-11-10T10:00:00.000Z', scheduledEnd: '2026-11-10T11:00:00.000Z', agendaItems: [], minutesRevisions: [] },
            participants,
            attendanceSummary: { totalParticipants: participants.length, invited: 0, attended: 1, absent: 0, excused: 0 },
            decisions,
            followUpActions,
          },
        }));
      }
      if (u.endsWith('/participants/part-1/attendance') && m === 'POST') {
        participants = [{ ...participants[0], attendanceStatus: 'ATTENDED' }];
        return Promise.resolve(jsonResponse({ success: true, data: { participant: participants[0] } }));
      }
      if (u.endsWith('/meetings/m-1/minutes') && m === 'PUT') {
        minutesStatus = 'FINALIZED';
        return Promise.resolve(jsonResponse({ success: true, data: { meeting: { _id: 'm-1', minutesStatus: 'FINALIZED' } } }));
      }
      if (u.endsWith('/decisions') && m === 'POST') {
        decisions = [{ _id: 'dec-1', title: 'Adopt KiCad 8', summary: 'Standardize PCB toolchain across club.', outcome: 'APPROVED' }];
        return Promise.resolve(jsonResponse({ success: true, data: { decision: decisions[0] } }, 201));
      }
      if (u.endsWith('/follow-ups') && m === 'POST') {
        followUpActions = [{ _id: 'act-1', title: 'Export Gerber files', status: 'TODO', assigneeId: { fullName: 'Jordan Lead' } }];
        return Promise.resolve(jsonResponse({ success: true, data: { action: followUpActions[0] } }, 201));
      }
      if (u.includes('/projects?')) return Promise.resolve(jsonResponse({ success: true, data: { projects: [] } }));
      if (u.includes('/members')) return Promise.resolve(jsonResponse({ success: true, data: { members: [] } }));
      return Promise.resolve(jsonResponse({ success: true, data: { club: { _id: 'club-1' }, positions: [] } }));
    });

    const { unmount } = renderPage(<MeetingsList />, {
      route: '/clubs/club-1/meetings',
      routePath: '/clubs/:clubId/meetings',
      auth: makeAuth(),
    });
    await waitFor(() => expect(screen.getByText('Sprint Sync')).toBeInTheDocument());
    unmount();

    renderPage(<MeetingDetail />, {
      route: '/clubs/club-1/meetings/m-1',
      routePath: '/clubs/:clubId/meetings/:meetingId',
      auth: makeAuth(),
    });

    await waitFor(() => expect(screen.getByText('Jordan Lead')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Present$/i }));
    await waitFor(() => expect(screen.getByText('ATTENDED')).toBeInTheDocument());

    // Finalize minutes
    fireEvent.click(screen.getByRole('button', { name: /Minutes \(DRAFT\)/i }));
    fireEvent.change(screen.getByLabelText(/Executive Minutes Summary/i), { target: { value: 'Toolchain aligned.' } });
    fireEvent.click(screen.getByRole('button', { name: /Finalize Minutes/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Amend Finalized Minutes/i })).toBeInTheDocument());

    // Record Decision
    fireEvent.click(screen.getByRole('button', { name: /^Decisions/i }));
    fireEvent.click(screen.getByRole('button', { name: /Record Decision/i }));
    fireEvent.change(screen.getByLabelText(/Decision Title/i), { target: { value: 'Adopt KiCad 8' } });
    fireEvent.change(screen.getByLabelText(/Summary & Resolution/i), { target: { value: 'Standardize PCB toolchain across club.' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Decision/i }));
    await waitFor(() => expect(screen.getByText('Adopt KiCad 8')).toBeInTheDocument());

    // Create Follow-Up Action
    fireEvent.click(screen.getByRole('button', { name: /Follow-Ups/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add Follow-Up Action/i }));
    fireEvent.change(screen.getByLabelText(/Action Title/i), { target: { value: 'Export Gerber files' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Follow-Up Action/i }));
    await waitFor(() => expect(screen.getByText('Export Gerber files')).toBeInTheDocument());
  });
});
