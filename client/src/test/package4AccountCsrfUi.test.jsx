import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { apiClient, resetCsrfCache } from '../lib/apiClient';
import { ForgotPassword } from '../pages/ForgotPassword';
import { ResetPassword } from '../pages/ResetPassword';
import { VerifyEmail } from '../pages/VerifyEmail';
import { AccountSettings } from '../pages/AccountSettings';
import { AcceptInvitation } from '../pages/AcceptInvitation';
import { Onboarding } from '../pages/Onboarding';

const mockToast = { addToast: vi.fn() };

function jsonRes(body, ok = true, status = 200) {
  return {
    ok,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

function renderRoute(ui, { route = '/', routePath = '*', authValue = null } = {}) {
  const tree = (
    <MemoryRouter initialEntries={[route]}>
      <ToastContext.Provider value={mockToast}>
        <AuthContext.Provider
          value={
            authValue || {
              user: null,
              loading: false,
              campus: null,
              memberships: [],
              refreshUser: vi.fn(),
              switchClub: vi.fn(),
              logout: vi.fn(),
            }
          }
        >
          <Routes>
            <Route path={routePath} element={ui} />
            <Route path="/login" element={<div>Login View</div>} />
            <Route path="/onboarding" element={<div>Onboarding View</div>} />
            <Route path="*" element={ui} />
          </Routes>
        </AuthContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>
  );
  return render(tree);
}

describe('Package 4: CSRF Client Integration, Recovery, Verification & Account Lifecycle UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCsrfCache();
    global.fetch = vi.fn();
    document.cookie = 'cr_csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  afterEach(() => {
    document.cookie = 'cr_csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('attaches X-CSRF-Token on same-origin mutations, omits credentials on external URLs, and retries once on CSRF_TOKEN_INVALID', async () => {
    document.cookie = 'cr_csrf_token=nonce123.sig456; path=/';

    global.fetch
      .mockResolvedValueOnce(jsonRes({ success: true }))
      .mockResolvedValueOnce(jsonRes({ ok: true }));

    await apiClient.post('/api/v1/clubs/c1/events', { title: 'Workshop' });
    const [, firstInit] = global.fetch.mock.calls[0];
    expect(firstInit.credentials).toBe('include');
    expect(firstInit.headers.get('X-CSRF-Token')).toBe('nonce123.sig456');

    await apiClient.post('https://third-party.example.com/webhook', { ping: 1 });
    const [, extInit] = global.fetch.mock.calls[1];
    expect(extInit.credentials).toBe('omit');
    expect(extInit.headers.get('X-CSRF-Token')).toBeNull();

    // Auto-refresh & single retry on 403 CSRF_TOKEN_INVALID
    global.fetch
      .mockResolvedValueOnce(
        jsonRes({ success: false, error: { code: 'CSRF_TOKEN_INVALID', message: 'Stale' } }, false, 403)
      )
      .mockResolvedValueOnce(
        jsonRes({ success: true, data: { csrfToken: 'freshNonce.freshSig' } })
      )
      .mockResolvedValueOnce(jsonRes({ success: true, data: { saved: true } }));

    const retried = await apiClient.post('/api/v1/auth/account/profile', { fullName: 'Updated' });
    expect(retried.data.saved).toBe(true);
    expect(global.fetch.mock.calls[4][1].headers.get('X-CSRF-Token')).toBe('freshNonce.freshSig');
  });

  it('submits ForgotPassword and ResetPassword workflows cleanly', async () => {
    global.fetch.mockResolvedValueOnce(
      jsonRes({ success: true, message: 'If an account matches that email, a password reset link has been sent.' })
    );

    renderRoute(<ForgotPassword />, { route: '/forgot-password', routePath: '/forgot-password' });
    fireEvent.change(screen.getByLabelText(/Account Email/i), {
      target: { value: 'student@alpha.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Recovery Link/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/password reset link has been sent/i);
    });

    global.fetch.mockResolvedValueOnce(
      jsonRes({ success: true, message: 'Password has been reset cleanly.' })
    );

    renderRoute(<ResetPassword />, {
      route: '/reset-password?token=reset_tok_abcdef_123456',
      routePath: '/reset-password',
    });

    fireEvent.change(screen.getByLabelText(/^New Password$/i), {
      target: { value: 'StrongNewPass123!' },
    });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), {
      target: { value: 'StrongNewPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password/i }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/auth/reset-password',
        expect.objectContaining({ method: 'POST' })
      );
      expect(screen.getByText(/Password has been reset cleanly/i)).toBeInTheDocument();
    });
  });

  it('auto-verifies email from token query param and supports resend on error in VerifyEmail', async () => {
    const refreshMock = vi.fn();
    global.fetch
      .mockResolvedValueOnce(
        jsonRes({ success: false, error: { code: 'VERIFICATION_TOKEN_EXPIRED', message: 'Verification expired.' } }, false, 410)
      )
      .mockResolvedValueOnce(
        jsonRes({ success: true, message: 'Verification email sent.' })
      );

    renderRoute(<VerifyEmail />, {
      route: '/verify-email?token=expired_verify_tok_1234',
      routePath: '/verify-email',
      authValue: {
        user: { _id: 'u1', email: 'nia@alpha.edu', isEmailVerified: false },
        loading: false,
        refreshUser: refreshMock,
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Verification expired/i);
    });

    fireEvent.click(screen.getByRole('button', { name: /Resend Link/i }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/auth/resend-verification',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('renders AccountSettings profile update, ownership warning, and deletion confirmation modal', async () => {
    const refreshUser = vi.fn();
    const logout = vi.fn();

    global.fetch
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            account: {
              _id: 'u1',
              fullName: 'Vikram Patel',
              email: 'vikram@alpha.edu',
              department: 'CS',
              phone: '555-1111',
              isEmailVerified: true,
              hasPassword: true,
              ownedActiveClubCount: 1,
            },
          },
        })
      )
      .mockResolvedValueOnce(jsonRes({ success: true, data: { user: { fullName: 'Vikram Updated' } } }))
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            account: {
              _id: 'u1',
              fullName: 'Vikram Updated',
              email: 'vikram@alpha.edu',
              department: 'CS',
              phone: '555-1111',
              isEmailVerified: true,
              hasPassword: true,
              ownedActiveClubCount: 1,
            },
          },
        })
      );

    renderRoute(<AccountSettings />, {
      route: '/account',
      routePath: '/account',
      authValue: {
        user: { _id: 'u1', fullName: 'Vikram Patel', email: 'vikram@alpha.edu', isEmailVerified: true },
        loading: false,
        refreshUser,
        logout,
      },
    });

    await waitFor(() => {
      expect(screen.getByText(/primary workspace owner of 1 active organization/i)).toBeInTheDocument();
      expect(screen.getByText(/Transfer workspace ownership/i)).toBeInTheDocument();
      expect(screen.getByText(/Email Verified/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Vikram Updated' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/auth/account/profile',
        expect.objectContaining({ method: 'PATCH' })
      );
      expect(refreshUser).toHaveBeenCalled();
    });

    // Opens Account Deletion confirmation modal cleanly
    fireEvent.click(screen.getByRole('button', { name: /Delete & Anonymize Account/i }));
    expect(screen.getByText(/Account deletion is irreversible/i)).toBeInTheDocument();
  });

  it('supports invitation Decline in AcceptInvitation and Join Request Withdraw in Onboarding', async () => {
    global.fetch.mockResolvedValueOnce(
      jsonRes({ success: true, message: 'Declined invitation to Design Guild.' })
    );

    renderRoute(<AcceptInvitation />, {
      route: '/invitations/accept?token=inv_decline_tok_123456',
      routePath: '/invitations/accept',
      authValue: {
        user: { _id: 'u2', email: 'maya@alpha.edu' },
        loading: false,
        refreshUser: vi.fn(),
        switchClub: vi.fn(),
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Decline Invitation/i }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/invitations/decline',
        expect.objectContaining({ method: 'POST' })
      );
      expect(screen.getByText(/Invitation Declined/i)).toBeInTheDocument();
    });

    global.fetch
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            campusPolicy: { allowStudentClubCreation: true },
            draftClubs: [],
            pendingInvitations: [],
            campusOrganizations: [],
            joinRequests: [
              { _id: 'jr-1', status: 'PENDING', clubId: { _id: 'club-7', name: 'Solar Racing' } },
            ],
            campusRequests: [],
          },
        })
      )
      .mockResolvedValueOnce(jsonRes({ success: true, message: 'Join request withdrawn cleanly.' }))
      .mockResolvedValueOnce(
        jsonRes({
          success: true,
          data: {
            campusPolicy: { allowStudentClubCreation: true },
            draftClubs: [],
            pendingInvitations: [],
            campusOrganizations: [],
            joinRequests: [
              { _id: 'jr-1', status: 'WITHDRAWN', clubId: { _id: 'club-7', name: 'Solar Racing' } },
            ],
            campusRequests: [],
          },
        })
      );

    renderRoute(<Onboarding />, {
      route: '/onboarding',
      routePath: '/onboarding',
      authValue: {
        user: { _id: 'u2', fullName: 'Maya Student', email: 'maya@alpha.edu', campusRole: 'STUDENT' },
        campus: { name: 'Alpha U' },
        memberships: [],
        refreshUser: vi.fn(),
        switchClub: vi.fn(),
      },
    });

    const withdrawBtn = await screen.findByRole('button', { name: /Withdraw/i });
    fireEvent.click(withdrawBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/clubs/club-7/join-requests/jr-1/withdraw',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });
});
