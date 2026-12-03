import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { AttachmentManager } from '../components/attachments/AttachmentManager';
import { EventDetail } from '../pages/EventDetail';
import { KnowledgeBase } from '../pages/KnowledgeBase';
import { HandoverCenter } from '../pages/HandoverCenter';

const mockToast = { addToast: vi.fn() };

function jsonRes(body, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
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
              user: { _id: 'u1', fullName: 'Ada Lovelace', campusRole: 'STUDENT', campusId: { _id: 'camp1', name: 'PCU' } },
              activeClub: { _id: 'club1', name: 'Robotics' },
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

describe('Optional Attachments Feature Flag (Frontend UI)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders nothing and makes zero attachment requests in AttachmentManager when VITE_ATTACHMENTS_ENABLED=false', () => {
    vi.stubEnv('VITE_ATTACHMENTS_ENABLED', 'false');

    const { container } = renderWithCtx(
      <AttachmentManager clubId="club1" parentType="EVENT" parentId="evt1" canUpload canDelete />
    );

    expect(container.firstChild).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('hides the Documents tab and skips attachment API calls on EventDetail when VITE_ATTACHMENTS_ENABLED=false', async () => {
    vi.stubEnv('VITE_ATTACHMENTS_ENABLED', 'false');

    global.fetch.mockImplementation(async (url) => {
      const str = String(url);
      if (str.includes('/events/evt1')) {
        return jsonRes({
          success: true,
          data: {
            event: {
              _id: 'evt1',
              title: 'Robotics Showcase',
              status: 'APPROVED',
              dateTime: new Date().toISOString(),
              venue: 'Main Hall',
              category: 'Workshop',
              tasks: [],
              approvals: [],
            },
          },
        });
      }
      return jsonRes({ success: true, data: { items: [], tasks: [], approvals: [], summary: {} } });
    });

    renderWithCtx(<EventDetail />, {
      route: '/clubs/club1/events/evt1',
      routePath: '/clubs/:clubId/events/:eventId',
    });

    await waitFor(() => {
      expect(screen.getByText('Robotics Showcase')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /Documents/i })).toBeNull();
    const attachmentCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/attachments'));
    expect(attachmentCalls).toHaveLength(0);
  });

  it('renders KnowledgeBase normally without attachment upload/download UI when VITE_ATTACHMENTS_ENABLED=false', async () => {
    vi.stubEnv('VITE_ATTACHMENTS_ENABLED', 'false');

    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          items: [
            {
              _id: 'k1',
              title: 'Safety Runbook',
              category: 'SOP',
              content: 'Follow lab safety procedures.',
              tags: ['safety'],
              version: 1,
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      })
    );

    renderWithCtx(<KnowledgeBase />, {
      route: '/clubs/club1/knowledge',
      routePath: '/clubs/:clubId/knowledge',
    });

    await waitFor(() => {
      expect(screen.getAllByText('Follow lab safety procedures.').length).toBeGreaterThan(0);
    });

    expect(screen.queryByText('Supporting Documents & Playbook Files')).toBeNull();
    const attachmentCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/attachments'));
    expect(attachmentCalls).toHaveLength(0);
  });

  it('renders HandoverCenter without Manage Handover Files button or attachment panel when VITE_ATTACHMENTS_ENABLED=false', async () => {
    vi.stubEnv('VITE_ATTACHMENTS_ENABLED', 'false');

    const handoverObj = {
      _id: 'h1',
      status: 'IN_PROGRESS',
      fromTermId: { _id: 't1', name: '2026-2027' },
      toTermId: { _id: 't2', name: '2027-2028' },
      sections: {
        roleResponsibilities: { content: 'Lead weekly syncs', completed: true },
        importantDocuments: { content: 'Shared Drive link in vault', completed: false },
      },
      outgoingLeaders: [],
      incomingLeaders: [],
    };

    global.fetch.mockImplementation(async (url) => {
      const str = String(url);
      if (str.includes('/terms')) {
        return jsonRes({ success: true, data: { terms: [{ _id: 't1', name: '2026-2027', isCurrent: true }] } });
      }
      if (str.includes('/handovers/h1')) {
        return jsonRes({ success: true, data: { handover: handoverObj } });
      }
      if (str.includes('/handovers')) {
        return jsonRes({
          success: true,
          data: {
            handovers: [handoverObj],
          },
        });
      }
      return jsonRes({ success: true, data: { items: [], positions: [], members: [] } });
    });

    renderWithCtx(<HandoverCenter />, {
      route: '/clubs/club1/handover',
      routePath: '/clubs/:clubId/handover',
    });

    await waitFor(() => {
      expect(screen.getByText(/Save Section Draft/i)).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /Manage Handover Files/i })).toBeNull();
    expect(screen.queryByText('Handover Continuity Documents')).toBeNull();
    const attachmentCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/attachments'));
    expect(attachmentCalls).toHaveLength(0);
  });

  it('hides AttachmentManager cleanly if the server responds with 503 ATTACHMENTS_DISABLED', async () => {
    global.fetch.mockResolvedValueOnce(
      jsonRes(
        {
          success: false,
          error: { code: 'ATTACHMENTS_DISABLED', message: 'File attachments are temporarily unavailable.' },
        },
        false,
        503
      )
    );

    const { container } = renderWithCtx(
      <AttachmentManager clubId="club1" parentType="EVENT" parentId="evt1" canUpload canDelete />
    );

    await waitFor(() => {
      expect(container.firstChild).toBeNull();
    });
  });
});
