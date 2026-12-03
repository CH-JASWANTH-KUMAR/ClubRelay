import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { ToastContext } from '../context/ToastContext';
import { Login } from '../pages/Login';
import { ForgotPassword } from '../pages/ForgotPassword';
import { VerifyEmail } from '../pages/VerifyEmail';
import { AccountSettings } from '../pages/AccountSettings';
import { Members } from '../pages/Members';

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
                isEmailVerified: false,
                emailVerificationRequired: false,
                campusId: { _id: 'camp1', name: 'PCU' },
              },
              activeClub: { _id: 'club1', name: 'Robotics' },
              memberships: [],
              loading: false,
              login: vi.fn(),
              register: vi.fn(),
              hasClubCapability: () => true,
              switchClub: vi.fn(),
              logout: vi.fn(),
              refreshUser: vi.fn(),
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

describe('Optional Email Delivery Feature Flag (Frontend UI)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows unverified-account notice on Register and hides Verify email link on Login when VITE_EMAIL_ENABLED=false', async () => {
    vi.stubEnv('VITE_EMAIL_ENABLED', 'false');
    global.fetch.mockResolvedValue(
      jsonRes({ success: true, data: { google: { enabled: false }, github: { enabled: false } } })
    );

    renderRoute(<Login initialTab="register" />, {
      route: '/register',
      routePath: '/register',
      authValue: {
        user: null,
        loading: false,
        login: vi.fn(),
        register: vi.fn(),
      },
    });

    expect(
      screen.getByText(/Email delivery is currently disabled for this showcase/i)
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Sign In/i }));
    expect(screen.queryByRole('link', { name: /Verify email/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Sign In to Workspace/i })).toBeTruthy();
  });

  it('shows unavailable notice on ForgotPassword and VerifyEmail without making email requests when VITE_EMAIL_ENABLED=false', () => {
    vi.stubEnv('VITE_EMAIL_ENABLED', 'false');

    const { unmount } = renderRoute(<ForgotPassword />, {
      route: '/forgot-password',
      routePath: '/forgot-password',
    });
    expect(
      screen.getByText(/Email-based password recovery is temporarily unavailable/i)
    ).toBeTruthy();
    expect(global.fetch).not.toHaveBeenCalled();
    unmount();

    renderRoute(<VerifyEmail />, {
      route: '/verify-email?token=abc123',
      routePath: '/verify-email',
    });
    expect(
      screen.getByText(/Email verification is temporarily unavailable/i)
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Resend Link/i })).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('hides Send Verification Email and Change Email form in AccountSettings when VITE_EMAIL_ENABLED=false', async () => {
    vi.stubEnv('VITE_EMAIL_ENABLED', 'false');
    global.fetch.mockResolvedValueOnce(
      jsonRes({
        success: true,
        data: {
          user: {
            _id: 'u1',
            fullName: 'Ada Lovelace',
            email: 'ada@pcu.edu',
            isEmailVerified: false,
            emailVerificationRequired: false,
            hasPassword: true,
            ownedActiveClubCount: 0,
          },
        },
      })
    );

    renderRoute(<AccountSettings />, {
      route: '/settings/account',
      routePath: '/settings/account',
    });

    await waitFor(() => {
      expect(screen.getByText(/Unverified \(Email Delivery Disabled\)/i)).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /Send Verification Email/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Update Email Address/i })).toBeNull();
  });

  it('hides Resend button on pending invitations in Members when VITE_EMAIL_ENABLED=false', async () => {
    vi.stubEnv('VITE_EMAIL_ENABLED', 'false');
    global.fetch.mockImplementation(async (url) => {
      const str = String(url);
      if (str.includes('/invitations')) {
        return jsonRes({
          success: true,
          data: {
            invitations: [
              {
                _id: 'inv1',
                email: 'peer@pcu.edu',
                status: 'PENDING',
                expiresAt: new Date(Date.now() + 86400000).toISOString(),
                intendedPositionIds: [],
              },
            ],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
          },
        });
      }
      return jsonRes({
        success: true,
        data: { members: [], positions: [], terms: [], joinRequests: [], items: [] },
      });
    });

    renderRoute(<Members />, {
      route: '/clubs/club1/members',
      routePath: '/clubs/:clubId/members',
    });

    const invTab = await screen.findByRole('button', { name: /Invitations/i });
    fireEvent.click(invTab);

    await waitFor(() => {
      expect(screen.getByText('peer@pcu.edu')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /^Resend$/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^Revoke$/i })).toBeTruthy();
  });
});
