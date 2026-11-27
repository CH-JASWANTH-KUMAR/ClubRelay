import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';

function CapabilityProbe({ checks }) {
  const { hasClubCapability, loading } = useAuth();
  if (loading) return <div>loading</div>;
  return (
    <div>
      {checks.map((c) => (
        <span key={`${c.cap}-${c.clubId}`} data-testid={`${c.cap}:${c.clubId}`}>
          {String(hasClubCapability(c.cap, c.clubId))}
        </span>
      ))}
    </div>
  );
}

describe('AuthContext Capability Resolution Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('uses explicit capability lists for custom positions and restricts Campus Admin to governance on own campus only', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          user: {
            _id: 'admin-1',
            campusRole: 'CAMPUS_ADMIN',
            campusId: { _id: 'campus-a', name: 'Alpha U' },
            memberships: [
              {
                clubId: { _id: 'club-a', campusId: 'campus-a', structureMode: 'CUSTOM' },
                capabilities: ['club.view_overview', 'events.view'],
                clubRole: 'CUSTOM_MEMBER',
              },
              {
                clubId: { _id: 'club-b', campusId: 'campus-b', structureMode: 'CUSTOM' },
                capabilities: ['club.view_overview'],
                clubRole: 'CUSTOM_MEMBER',
              },
              {
                clubId: { _id: 'club-indep', campusId: null, structureMode: 'CUSTOM' },
                capabilities: ['club.view_overview'],
                clubRole: 'CUSTOM_MEMBER',
              },
            ],
          },
        },
      }),
    });

    const checks = [
      { cap: 'club.manage_settings', clubId: 'club-a' },
      { cap: 'events.create', clubId: 'club-a' },
      { cap: 'club.manage_settings', clubId: 'club-b' },
      { cap: 'club.manage_settings', clubId: 'club-indep' },
    ];

    render(
      <AuthProvider>
        <CapabilityProbe checks={checks} />
      </AuthProvider>
    );

    await waitFor(() => {
      // Governance allowed on own campus club
      expect(screen.getByTestId('club.manage_settings:club-a').textContent).toBe('true');
      // Operational authoring NOT blindly granted to Campus Admin
      expect(screen.getByTestId('events.create:club-a').textContent).toBe('false');
      // Cross-campus and independent orgs denied governance override
      expect(screen.getByTestId('club.manage_settings:club-b').textContent).toBe('false');
      expect(screen.getByTestId('club.manage_settings:club-indep').textContent).toBe('false');
    });
  });

  it('never falls back to SECRETARY or CORE_TEAM wildcards on CUSTOM memberships missing capabilities', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          user: {
            _id: 'stud-1',
            campusRole: 'STUDENT',
            campusId: { _id: 'campus-a', name: 'Alpha U' },
            memberships: [
              {
                clubId: { _id: 'club-custom', campusId: 'campus-a', structureMode: 'CUSTOM' },
                clubRole: 'SECRETARY',
              },
            ],
          },
        },
      }),
    });

    const checks = [
      { cap: 'club.view_overview', clubId: 'club-custom' },
      { cap: 'events.create', clubId: 'club-custom' },
    ];

    render(
      <AuthProvider>
        <CapabilityProbe checks={checks} />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('club.view_overview:club-custom').textContent).toBe('false');
      expect(screen.getByTestId('events.create:club-custom').textContent).toBe('false');
    });
  });
});

