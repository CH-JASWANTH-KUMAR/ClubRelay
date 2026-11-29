import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { apiClient, resetCsrfCache } from '../lib/apiClient';

const CAMPUS_ADMIN_GOVERNANCE_PERMISSIONS = new Set([
  'club.view_overview',
  'club.manage_settings',
  'club.manage_structure',
  'club.manage_terms',
  'club.transfer_ownership',
  'members.view',
  'members.view_sensitive',
  'members.invite',
  'members.approve_requests',
  'members.manage',
  'members.assign_positions',
  'events.view',
  'projects.view',
  'tasks.view',
  'knowledge.view',
  'contacts.view',
  'decisions.view',
  'meetings.view',
  'announcements.view',
  'reports.view',
  'reports.export',
  'handover.view',
  'handover.manage_all',
  'handover.approve',
]);

const LEGACY_ROLE_FALLBACK_PERMISSIONS = {
  SECRETARY: new Set([
    'club.view_overview',
    'club.manage_settings',
    'club.manage_structure',
    'club.manage_terms',
    'members.view',
    'members.view_sensitive',
    'members.invite',
    'members.approve_requests',
    'members.manage',
    'members.assign_positions',
    'events.view',
    'events.create',
    'events.edit',
    'events.delete',
    'events.submit_for_approval',
    'events.approve_internal',
    'projects.view',
    'projects.create',
    'projects.edit',
    'projects.assign_tasks',
    'projects.manage_tasks',
    'meetings.view',
    'meetings.create',
    'meetings.edit',
    'meetings.manage_attendance',
    'tasks.view',
    'tasks.manage',
    'tasks.update_own',
    'knowledge.view',
    'knowledge.create',
    'knowledge.edit',
    'contacts.view',
    'contacts.create',
    'contacts.edit',
    'decisions.view',
    'decisions.record',
    'announcements.view',
    'announcements.publish',
    'reports.view',
    'reports.export',
    'handover.view',
    'handover.manage_own',
  ]),
  CORE_TEAM: new Set([
    'club.view_overview',
    'members.view',
    'events.view',
    'events.create',
    'events.edit',
    'events.submit_for_approval',
    'projects.view',
    'projects.create',
    'projects.edit',
    'projects.assign_tasks',
    'projects.manage_tasks',
    'meetings.view',
    'meetings.create',
    'meetings.edit',
    'meetings.manage_attendance',
    'tasks.view',
    'tasks.manage',
    'tasks.update_own',
    'knowledge.view',
    'knowledge.create',
    'knowledge.edit',
    'contacts.view',
    'contacts.create',
    'contacts.edit',
    'decisions.view',
    'meetings.view',
    'announcements.view',
    'reports.view',
    'handover.view',
    'handover.manage_own',
  ]),
  GENERAL_MEMBER: new Set([
    'club.view_overview',
    'members.view',
    'events.view',
    'projects.view',
    'tasks.view',
    'tasks.update_own',
    'knowledge.view',
    'contacts.view',
    'decisions.view',
    'meetings.view',
    'announcements.view',
    'reports.view',
  ]),
};

export const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [activeClub, setActiveClub] = useState(null);
  const [loading, setLoading] = useState(true);

  const fetchCurrentUser = useCallback(async () => {
    try {
      const json = await apiClient.get('/api/v1/auth/me');
      setUser(json?.data?.user || null);
      if (json?.data?.user?.memberships && json.data.user.memberships.length > 0) {
        const serverActiveId = json.data.user.lastActiveClubId;
        const storedClubId = localStorage.getItem('clubrelay_active_club');
        const matched =
          json.data.user.memberships.find((m) => m.clubId && m.clubId._id === serverActiveId) ||
          json.data.user.memberships.find((m) => m.clubId && m.clubId._id === storedClubId);
        setActiveClub(matched ? matched.clubId : json.data.user.memberships[0].clubId);
      } else {
        setActiveClub(null);
      }
    } catch {
      setUser(null);
      setActiveClub(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCurrentUser();
  }, [fetchCurrentUser]);

  const login = async (email, password) => {
    const json = await apiClient.post('/api/v1/auth/login', { email, password });
    setUser(json.data.user);
    if (json.data.user.memberships && json.data.user.memberships.length > 0) {
      const serverActiveId = json.data.user.lastActiveClubId;
      const storedClubId = localStorage.getItem('clubrelay_active_club');
      const matched =
        json.data.user.memberships.find((m) => m.clubId && m.clubId._id === serverActiveId) ||
        json.data.user.memberships.find((m) => m.clubId && m.clubId._id === storedClubId);
      const chosenClub = matched ? matched.clubId : json.data.user.memberships[0].clubId;
      setActiveClub(chosenClub);
      if (chosenClub && chosenClub._id) {
        localStorage.setItem('clubrelay_active_club', chosenClub._id);
      }
    } else {
      setActiveClub(null);
      localStorage.removeItem('clubrelay_active_club');
    }
    return json.data.user;
  };

  const register = async ({ fullName, email, password, accountType }) => {
    return apiClient.post('/api/v1/auth/register', {
      fullName,
      email,
      password,
      ...(accountType ? { accountType } : {}),
    });
  };

  const logout = async () => {
    try {
      await apiClient.post('/api/v1/auth/logout');
    } catch {
      // Clear local session state even if server logout call fails
    }
    setUser(null);
    setActiveClub(null);
    resetCsrfCache();
    localStorage.removeItem('clubrelay_active_club');
  };

  const switchClub = (club) => {
    setActiveClub(club);
    if (club && club._id) {
      localStorage.setItem('clubrelay_active_club', club._id);
      apiClient.put('/api/v1/auth/active-club', { clubId: club._id }).catch(() => {});
    }
  };

  const getMembershipForClub = useCallback(
    (targetClubId) => {
      const cid = targetClubId || activeClub?._id || user?.memberships?.[0]?.clubId?._id;
      if (!cid || !user?.memberships) return null;
      return user.memberships.find((m) => (m.clubId?._id || m.clubId) === cid) || null;
    },
    [user, activeClub]
  );

  const hasClubCapability = useCallback(
    (capability, targetClubId) => {
      if (!user) return false;
      const membership = getMembershipForClub(targetClubId);

      // Explicit resolved server capability array is always authoritative for club members/owners
      if (membership && Array.isArray(membership.capabilities)) {
        if (membership.capabilities.includes(capability)) return true;
      }

      // Campus Admin gets ONLY explicit campus governance permissions on same-campus clubs
      if (user.campusRole === 'CAMPUS_ADMIN') {
        const userCampusId = user.campusId?._id || user.campusId || null;
        const clubObj =
          membership?.clubId ||
          (activeClub && (!targetClubId || activeClub._id === targetClubId) ? activeClub : null);
        const clubCampusId = clubObj?.campusId?._id || clubObj?.campusId || null;
        if (
          userCampusId &&
          clubCampusId &&
          userCampusId.toString() === clubCampusId.toString() &&
          CAMPUS_ADMIN_GOVERNANCE_PERMISSIONS.has(capability)
        ) {
          return true;
        }
        return false;
      }

      if (!membership) return false;

      // In CUSTOM structure mode without a precomputed capabilities array, deny instead of assuming legacy roles
      if (membership.clubId?.structureMode === 'CUSTOM') {
        return false;
      }

      // Strictly legacy Membership fallback when server capabilities are absent in older mocks
      const role = membership.clubRole;
      if (role === 'PRESIDENT') return true;
      if (role && LEGACY_ROLE_FALLBACK_PERMISSIONS[role]) {
        return LEGACY_ROLE_FALLBACK_PERMISSIONS[role].has(capability);
      }
      return false;
    },
    [user, activeClub, getMembershipForClub]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        campus: user?.campusId,
        activeClub,
        memberships: user?.memberships || [],
        draftClubs: user?.draftClubs || [],
        pendingInvitationsCount: user?.pendingInvitationsCount || 0,
        loading,
        login,
        register,
        logout,
        switchClub,
        getMembershipForClub,
        hasClubCapability,
        refreshUser: fetchCurrentUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
