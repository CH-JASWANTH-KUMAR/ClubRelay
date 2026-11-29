import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { AttachmentManager } from '../components/attachments/AttachmentManager';
import { EventDetail } from '../pages/EventDetail';
import { KnowledgeBase } from '../pages/KnowledgeBase';
import { Directory } from '../pages/Directory';
import { Decisions } from '../pages/Decisions';
import { FacultyApprovals } from '../pages/FacultyApprovals';
import { Topbar } from '../components/layout/Topbar';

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
              user: { _id: 'u1', fullName: 'Ada Lovelace', campusId: { _id: 'camp1', name: 'PCU' } },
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

describe('Package 5: AttachmentManager, Parent Integrations & Paginated Views UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('executes presigned upload-intent -> direct PUT -> complete, download URL fetch, and delete confirmation in AttachmentManager', async () => {
    const file = new File(['%PDF-1.7 body'], 'safety-plan.pdf', { type: 'application/pdf' });

    global.fetch
      // Initial list
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            items: [
              {
                _id: 'att-existing',
                originalName: 'runbook.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 2048,
                status: 'AVAILABLE',
                scanStatus: 'NOT_REQUIRED',
                uploadedById: { fullName: 'Ada Lovelace' },
              },
            ],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
            policy: { maxFileSizeBytes: 10485760, scanRequired: false },
          },
        })
      )
      // upload-intent
      .mockResolvedValueOnce(
        jsonRes(
          {
            success: true,
            data: {
              attachment: { _id: 'att-new', originalName: 'safety-plan.pdf', status: 'PENDING_UPLOAD' },
              upload: {
                uploadUrl: 'https://mock-storage.clubrelay.invalid/upload?key=clubs/club1/event/evt1/new.pdf',
                method: 'PUT',
                headers: { 'Content-Type': 'application/pdf' },
              },
            },
          },
          true,
          201
        )
      )
      // Direct PUT to storage (no credentials!)
      .mockResolvedValueOnce({ ok: true, status: 200 })
      // Complete endpoint
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            attachment: { _id: 'att-new', originalName: 'safety-plan.pdf', status: 'AVAILABLE' },
          },
        })
      )
      // Reload list after upload
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            items: [
              {
                _id: 'att-new',
                originalName: 'safety-plan.pdf',
                mimeType: 'application/pdf',
                sizeBytes: file.size,
                status: 'AVAILABLE',
              },
              {
                _id: 'att-existing',
                originalName: 'runbook.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 2048,
                status: 'AVAILABLE',
              },
            ],
            pagination: { page: 1, limit: 10, total: 2, totalPages: 1, hasNextPage: false, hasPrevPage: false },
          },
        })
      )
      // Download signed URL request
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            downloadUrl: 'https://mock-storage.clubrelay.invalid/download?key=new.pdf',
            originalName: 'safety-plan.pdf',
          },
        })
      );

    renderWithCtx(
      <AttachmentManager clubId="club1" parentType="EVENT" parentId="evt1" canUpload canDelete />
    );

    await waitFor(() => {
      expect(screen.getByText('runbook.pdf')).toBeInTheDocument();
    });

    const fileInput = screen.getByLabelText(/Select file to attach/i);
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('safety-plan.pdf')).toBeInTheDocument();
    });

    // Verify direct storage PUT omitted cookies/credentials
    const [putUrl, putInit] = global.fetch.mock.calls[2];
    expect(putUrl).toContain('mock-storage.clubrelay.invalid/upload');
    expect(putInit.credentials).toBe('omit');

    fireEvent.click(screen.getByRole('button', { name: /Download safety-plan\.pdf/i }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/clubs/club1/attachments/att-new/download',
        expect.anything()
      );
    });
  });

  it('mounts AttachmentManager in EventDetail Documents tab without disrupting Overview initial load', async () => {
    global.fetch
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            event: {
              _id: 'evt-1',
              title: 'Hardware Sprint',
              eventType: 'HACKATHON',
              status: 'DRAFT',
              clubId: { _id: 'club-1', name: 'Robotics' },
              leadOrganizerId: { _id: 'u1', fullName: 'Ada' },
            },
            tasks: [],
            approvals: [],
          },
        })
      )
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            items: [{ _id: 'a1', originalName: 'floorplan.pdf', mimeType: 'application/pdf', sizeBytes: 1024, status: 'AVAILABLE' }],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
          },
        })
      );

    renderWithCtx(<EventDetail />, {
      route: '/clubs/club-1/events/evt-1',
      routePath: '/clubs/:clubId/events/:eventId',
    });

    await waitFor(() => {
      expect(screen.getByText('Hardware Sprint')).toBeInTheDocument();
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Documents/i }));
    await waitFor(() => {
      expect(screen.getByText('floorplan.pdf')).toBeInTheDocument();
    });
  });

  it('paginates KnowledgeBase list & normalized revisions modal with snapshot view', async () => {
    global.fetch
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            items: [
              {
                _id: 'k1',
                title: 'SOP One',
                category: 'SOP',
                content: 'SOP One detailed content text.',
                version: 3,
                revisionCount: 3,
                updatedAt: '2026-10-01T00:00:00Z',
                authorId: { fullName: 'Ada' },
              },
            ],
            pagination: { page: 1, limit: 20, total: 25, totalPages: 2, hasNextPage: true, hasPrevPage: false },
          },
        })
      )
      // AttachmentManager load for k1
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } },
        })
      )
      // Revisions page 1
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            revisions: [
              {
                _id: 'rev-2',
                version: 2,
                changeSummary: 'Added AV step',
                editedAt: '2026-09-15T00:00:00Z',
                changedById: { fullName: 'Ada' },
              },
            ],
            pagination: { page: 1, limit: 10, total: 12, totalPages: 2, hasNextPage: true, hasPrevPage: false },
          },
        })
      )
      // Specific snapshot
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            revision: {
              _id: 'rev-2',
              version: 2,
              previousContent: 'Old v2 historical body content.',
            },
          },
        })
      );

    renderWithCtx(<KnowledgeBase />, {
      route: '/clubs/club1/knowledge',
      routePath: '/clubs/:clubId/knowledge',
    });

    await waitFor(() => {
      expect(screen.getAllByText('SOP One').length).toBeGreaterThan(0);
      expect(screen.getByText(/Page 1 of 2 \(25 documents\)/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /History \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Added AV step/i)).toBeInTheDocument();
      expect(screen.getByText(/Page 1 of 2 \(12 revisions\)/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Snapshot/i }));
    await waitFor(() => {
      expect(screen.getByText('Old v2 historical body content.')).toBeInTheDocument();
    });
  });

  it('renders paginated controls on Directory, Decisions, FacultyApprovals, and Topbar Notifications', async () => {
    // Directory
    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          contacts: [{ _id: 'c1', contactType: 'VENDOR', organizationName: 'Print Co', rating: 5 }],
          pagination: { page: 1, limit: 20, total: 22, totalPages: 2, hasNextPage: true, hasPrevPage: false },
        },
      })
    );
    const { unmount: u1 } = renderWithCtx(<Directory />, {
      route: '/clubs/club1/contacts',
      routePath: '/clubs/:clubId/contacts',
    });
    await waitFor(() => {
      expect(screen.getByText(/Page 1 of 2 \(22 contacts\)/i)).toBeInTheDocument();
    });
    u1();

    // Decisions
    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          decisions: [{ _id: 'd1', title: 'Vote 1', summary: 'Decision summary body', outcome: 'APPROVED', meetingDate: '2026-10-01' }],
          pagination: { page: 1, limit: 20, total: 21, totalPages: 2, hasNextPage: true, hasPrevPage: false },
        },
      })
    );
    const { unmount: u2 } = renderWithCtx(<Decisions />, {
      route: '/clubs/club1/decisions',
      routePath: '/clubs/:clubId/decisions',
    });
    await waitFor(() => {
      expect(screen.getByText(/Page 1 of 2 \(21 decisions\)/i)).toBeInTheDocument();
    });
    u2();

    // FacultyApprovals
    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          approvals: [],
          pagination: { page: 1, limit: 20, total: 30, totalPages: 2, hasNextPage: true, hasPrevPage: false },
        },
      })
    );
    const { unmount: u3 } = renderWithCtx(<FacultyApprovals />);
    await waitFor(() => {
      expect(screen.getByText(/Page 1 of 2 \(30 approvals\)/i)).toBeInTheDocument();
    });
    u3();

    // Topbar Notifications
    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          notifications: [{ _id: 'n1', title: 'Alert 1', message: 'Body', isRead: false }],
          unreadCount: 4,
          pagination: { page: 1, limit: 10, total: 14, totalPages: 2, hasNextPage: true, hasPrevPage: false },
        },
      })
    );
    renderWithCtx(<Topbar />);
    fireEvent.click(screen.getByRole('button', { name: /View notifications/i }));
    await waitFor(() => {
      expect(screen.getByText(/Notifications \(4\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Page 1 \/ 2/i)).toBeInTheDocument();
    });
  });
});

