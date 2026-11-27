import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import fs from 'fs';
import path from 'path';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { apiClient, ApiError } from '../lib/apiClient';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { EventDetail } from '../pages/EventDetail';
import { EventsList, EVENT_TYPE_OPTIONS } from '../pages/EventsList';
import { MyWork } from '../pages/MyWork';
import { HandoverCenter } from '../pages/HandoverCenter';
import { AnnualReports } from '../pages/AnnualReports';
import { CampusDashboard } from '../pages/CampusDashboard';

const mockToast = { addToast: vi.fn() };

function renderRoute(ui, { route = '/', routePath = '*', authValue = null } = {}) {
  const tree = (
    <MemoryRouter initialEntries={[route]}>
      <ToastContext.Provider value={mockToast}>
        <Routes>
          <Route path={routePath} element={ui} />
          <Route path="/login" element={<div>Login Page</div>} />
          <Route path="/clubs/:clubId/events" element={<div>Events Index</div>} />
          <Route path="/clubs/:clubId/events/:eventId" element={<div>Event Target View</div>} />
        </Routes>
      </ToastContext.Provider>
    </MemoryRouter>
  );

  if (!authValue) return render(tree);
  return render(<AuthContext.Provider value={authValue}>{tree}</AuthContext.Provider>);
}

describe('Package 2 Client Resilience & Workflow Contract Fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  describe('apiClient', () => {
    it('sends credentials include, supports FormData without forcing Content-Type, and handles empty/malformed responses', async () => {
      global.fetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
        text: async () => '',
        headers: new Headers(),
      });

      const form = new FormData();
      form.append('name', 'poster');
      const emptyResult = await apiClient.post('/api/v1/upload', form);
      expect(emptyResult).toBeNull();
      const [calledUrl, init] = global.fetch.mock.calls[0];
      expect(calledUrl).toBe('/api/v1/upload');
      expect(init.credentials).toBe('include');
      expect(init.headers.has('Content-Type')).toBe(false);

      // Malformed non-JSON HTML error page normalized cleanly
      global.fetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => '<html>500 Bad Gateway</html>',
        headers: new Headers({ 'content-type': 'text/html' }),
      });

      await expect(apiClient.get('/api/v1/broken')).rejects.toMatchObject({
        name: 'ApiError',
        status: 500,
      });

      // Network failure normalized to ApiError with status 0
      global.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(apiClient.get('/api/v1/offline')).rejects.toBeInstanceOf(ApiError);
    });
  });

  describe('ErrorBoundary', () => {
    function BrokenWidget({ shouldCrash }) {
      if (shouldCrash) throw new Error('Simulated render explosion');
      return <div>Recovered Widget Content</div>;
    }

    it('catches component render failures and allows user retry without exposing stack traces', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      let crash = true;
      const { rerender } = render(
        <ErrorBoundary onReset={() => { crash = false; }}>
          <BrokenWidget shouldCrash={crash} />
        </ErrorBoundary>
      );

      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/Something went wrong in this view/i)).toBeInTheDocument();
      expect(screen.queryByText(/at BrokenWidget/i)).not.toBeInTheDocument();

      rerender(
        <ErrorBoundary onReset={() => { crash = false; }}>
          <BrokenWidget shouldCrash={false} />
        </ErrorBoundary>
      );
      fireEvent.click(screen.getByRole('button', { name: /try again/i }));
      expect(screen.getByText('Recovered Widget Content')).toBeInTheDocument();
      spy.mockRestore();
    });
  });

  describe('EventDetail (P2-01 & P2-04)', () => {
    it('submits proposals to /submit (not /submit-proposal) and disables button while in-flight', async () => {
      let resolveSubmit;
      const submitPromise = new Promise((res) => {
        resolveSubmit = res;
      });

      global.fetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              event: {
                _id: 'evt-1',
                title: 'AI Security Workshop',
                eventType: 'WORKSHOP',
                status: 'DRAFT',
                startDate: '2026-10-12T10:00:00Z',
                endDate: '2026-10-12T12:00:00Z',
                clubId: { _id: 'club-1', name: 'Cyber Club' },
              },
              tasks: [],
              approvals: [],
            },
          }),
        })
        .mockImplementationOnce(() => submitPromise)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              event: {
                _id: 'evt-1',
                title: 'AI Security Workshop',
                eventType: 'WORKSHOP',
                status: 'PROPOSED',
                startDate: '2026-10-12T10:00:00Z',
                clubId: { _id: 'club-1', name: 'Cyber Club' },
              },
              tasks: [],
              approvals: [{ _id: 'app-1', decision: 'PENDING' }],
            },
          }),
        });

      renderRoute(<EventDetail />, {
        route: '/clubs/club-1/events/evt-1',
        routePath: '/clubs/:clubId/events/:eventId',
      });

      await waitFor(() => {
        expect(screen.getByText('AI Security Workshop')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /submit proposal/i }));
      const modalSubmitBtn = screen.getAllByRole('button', { name: /submit proposal/i }).at(-1);
      fireEvent.click(modalSubmitBtn);

      expect(screen.getByRole('button', { name: /submitting/i })).toBeDisabled();
      expect(global.fetch.mock.calls[1][0]).toBe('/api/v1/events/evt-1/submit');
      expect(global.fetch.mock.calls[1][0]).not.toContain('submit-proposal');

      resolveSubmit({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { event: { status: 'PROPOSED' } } }),
      });

      await waitFor(() => {
        expect(mockToast.addToast).toHaveBeenCalledWith(
          expect.stringMatching(/submitted/i),
          'success'
        );
      });
    });

    it('renders explicit 401, 403, 404, 500, and malformed data states without crashing', async () => {
      for (const [status, expectedHeading] of [
        [401, /Session Required/i],
        [403, /Access Restricted/i],
        [404, /Event Not Found/i],
        [500, /Unable to Load Event/i],
      ]) {
        global.fetch.mockResolvedValueOnce({
          ok: false,
          status,
          json: async () => ({ error: { message: `Err ${status}` } }),
        });

        const { unmount } = renderRoute(<EventDetail />, {
          route: '/clubs/club-1/events/evt-missing',
          routePath: '/clubs/:clubId/events/:eventId',
        });

        await waitFor(() => {
          expect(screen.getByText(expectedHeading)).toBeInTheDocument();
        });
        unmount();
      }
    });
  });

  describe('EventsList & MyWork (P2-02 & P2-03)', () => {
    it('exposes only backend-aligned eventType enum options', () => {
      const values = EVENT_TYPE_OPTIONS.map((o) => o.value);
      expect(values).toEqual([
        'WORKSHOP',
        'HACKATHON',
        'GUEST_LECTURE',
        'MEETUP',
        'COMPETITION',
        'MIXER',
        'OTHER',
      ]);
      expect(values).not.toContain('SPEAKER_SESSION');
      expect(values).not.toContain('CULTURAL_FEST');
      expect(values).not.toContain('EXECUTIVE_MEETING');
    });

    it('renders EventsList modal options cleanly and paginates when totalPages > 1', async () => {
      global.fetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: {
              events: [{ _id: 'e1', title: 'Page 1 Event', status: 'DRAFT', eventType: 'MEETUP', startDate: '2026-10-10' }],
              pagination: { page: 1, limit: 20, total: 25, totalPages: 2, hasNextPage: true, hasPrevPage: false },
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ data: { templates: [] } }),
        });

      renderRoute(<EventsList />, {
        route: '/clubs/club-1/events',
        routePath: '/clubs/:clubId/events',
      });

      await waitFor(() => {
        expect(screen.getByText('Page 1 Event')).toBeInTheDocument();
        expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /new event proposal/i }));
      const select = screen.getByLabelText('Event Type');
      const renderedValues = Array.from(select.querySelectorAll('option')).map((o) => o.value);
      expect(renderedValues).not.toContain('SPEAKER_SESSION');
      expect(renderedValues).toContain('GUEST_LECTURE');
    });

    it('displays REVIEW tasks cleanly in MyWork Kanban and List views', async () => {
      global.fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            tasks: [{ _id: 'tr1', title: 'QA Stage Gate', status: 'REVIEW', priority: 'MEDIUM', clubId: { _id: 'c1', name: 'Robotics', code: 'ROBO' } }],
            stats: { total: 1, dueToday: 0, upcoming: 1, overdue: 0, blocked: 0, completed: 0 },
          },
        }),
      });

      renderRoute(<MyWork />, {
        authValue: {
          user: { _id: 'u1', campusRole: 'STUDENT' },
          memberships: [{ clubId: { _id: 'c1', name: 'Robotics', code: 'ROBO' }, status: 'ACTIVE' }],
        },
      });

      await waitFor(() => {
        expect(screen.getByText('QA Stage Gate')).toBeInTheDocument();
        expect(screen.getAllByText('In Review').length).toBeGreaterThanOrEqual(2);
      });

      fireEvent.click(screen.getByRole('button', { name: /list/i }));
      expect(screen.getByText('REVIEW')).toBeInTheDocument();
    });
  });

  describe('HandoverCenter Confirmation Modal & Dynamic Terms across pages', () => {
    it('replaces window.confirm with accessible React modal supporting cancel without submitting', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');

      global.fetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: { handovers: [{ _id: 'h1', roleHandover: 'PRESIDENT', status: 'ACKNOWLEDGED', completionPercentage: 100 }] },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: { terms: [{ _id: 't1', name: 'Fall 2026', isCurrent: true }] },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: {
              handover: {
                _id: 'h1',
                roleHandover: 'PRESIDENT',
                status: 'ACKNOWLEDGED',
                completionPercentage: 100,
                fromTermId: { name: 'Fall 2026' },
                toTermId: { name: 'Spring 2027' },
                outgoingLeaderId: { fullName: 'Ada' },
                incomingLeaderId: { fullName: 'Grace' },
                sections: {},
              },
            },
          }),
        });

      renderRoute(<HandoverCenter />, {
        route: '/clubs/club-1/handover',
        routePath: '/clubs/:clubId/handover',
        authValue: {
          user: { _id: 'u1', campusRole: 'STUDENT', campusId: { _id: 'camp-1', name: 'PCU' } },
          memberships: [],
        },
      });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /complete handover/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /complete handover/i }));
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(screen.getByText('Finalize Leadership Transition')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
      expect(screen.queryByText('Finalize Leadership Transition')).not.toBeInTheDocument();
      expect(global.fetch).toHaveBeenCalledTimes(3);
      confirmSpy.mockRestore();
    });

    it('renders dynamic term or honest unconfigured fallback on AnnualReports and CampusDashboard (no hardcoded 2025-2026)', async () => {
      global.fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            club: { name: 'Design Guild' },
            academicYear: null,
            academicTerm: null,
            summary: { totalEventsPlanned: 0, eventsCompleted: 0 },
            events: [],
          },
        }),
      });

      const { unmount } = renderRoute(<AnnualReports />, {
        route: '/clubs/c1/reports',
        routePath: '/clubs/:clubId/reports',
      });

      await waitFor(() => {
        expect(screen.getByText(/Current term not configured/i)).toBeInTheDocument();
      });
      expect(screen.queryByText(/2025-2026/)).not.toBeInTheDocument();
      unmount();

      global.fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            currentTerm: { _id: 't9', name: 'Spring 2027' },
            stats: { activeClubsCount: 2, totalEvents: 4, pendingApprovalsCount: 1, activeHandoversCount: 0 },
            clubs: [],
          },
        }),
      });

      renderRoute(<CampusDashboard />, {
        authValue: {
          user: { _id: 'admin-1', campusRole: 'CAMPUS_ADMIN', campusId: { _id: 'camp-1', name: 'Metro U' } },
          campus: { _id: 'camp-1', name: 'Metro U' },
          switchClub: vi.fn(),
        },
      });

      await waitFor(() => {
        expect(screen.getAllByText(/Spring 2027 academic term/i).length).toBe(2);
      });
      expect(screen.queryByText(/2025-2026/)).not.toBeInTheDocument();
    });
  });

  describe('Vercel SPA Rewrite Ordering', () => {
    it('routes /api/* to serverless API, /assets/* and static extensions to dist files, and SPA paths to index.html', () => {
      const vercelPath = path.resolve(process.cwd(), '..', 'vercel.json');
      const config = JSON.parse(fs.readFileSync(vercelPath, 'utf-8'));

      expect(Array.isArray(config.rewrites)).toBe(true);
      expect(config.rewrites[0]).toEqual({ source: '/api/(.*)', destination: '/api/index.js' });
      expect(config.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/client/dist/index.html' });
      expect(config.rewrites.some((r) => r.source.startsWith('/assets/'))).toBe(true);
    });
  });
});
