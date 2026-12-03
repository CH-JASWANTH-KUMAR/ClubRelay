import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { isEmailEnabled } from '../lib/features';
import { Card, CardHeader } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Avatar } from '../components/ui/EmptyState';
import { PageHeader } from '../components/layout/PageHeader';
import { PaginationBar } from '../components/ui/PaginationBar';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  UserPlus,
  UserMinus,
  LogOut,
  Search,
  Calendar,
  Mail,
  Copy,
  CheckCircle2,
  XCircle,
  Shield,
  Ban,
  RotateCcw,
  Plus,
  Clock,
  Inbox,
  Users,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { clsx } from 'clsx';

export function Members() {
  const { clubId } = useParams();
  const navigate = useNavigate();
  const { user, activeClub, hasClubCapability, refreshUser } = useAuth();
  const { addToast } = useToast();

  const canInvite = hasClubCapability('members.invite', clubId);
  const canApproveRequests = hasClubCapability('members.approve_requests', clubId);
  const canAssignPositions = hasClubCapability('members.assign_positions', clubId);
  const canManageMembers = hasClubCapability('members.manage', clubId);

  const [activeTab, setActiveTab] = useState('roster'); // 'roster' | 'requests' | 'invitations'
  const [members, setMembers] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [positions, setPositions] = useState([]);
  const [terms, setTerms] = useState([]);
  const [joinRequests, setJoinRequests] = useState([]);
  const [reqPagination, setReqPagination] = useState(null);
  const [reqPage, setReqPage] = useState(1);
  const [invitations, setInvitations] = useState([]);
  const [invPagination, setInvPagination] = useState(null);
  const [invPage, setInvPage] = useState(1);
  const [lastInviteUrl, setLastInviteUrl] = useState('');

  const [selectedTermId, setSelectedTermId] = useState('ALL');
  const [selectedPositionFilter, setSelectedPositionFilter] = useState('ALL');
  const [includeHistory, setIncludeHistory] = useState(false);
  const [includeAllStatus, setIncludeAllStatus] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);

  // Modals
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assignTargetMember, setAssignTargetMember] = useState(null);
  const [showApproveModal, setShowApproveModal] = useState(null);
  const [approvePositionId, setApprovePositionId] = useState('');
  const [removeTargetMember, setRemoveTargetMember] = useState(null);
  const [removeReason, setRemoveReason] = useState('');
  const [removingMember, setRemovingMember] = useState(false);
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [leaveReason, setLeaveReason] = useState('');
  const [leavingClub, setLeavingClub] = useState(false);

  const [inviteForm, setInviteForm] = useState({
    email: '',
    positionId: '',
    message: '',
  });
  const [assignForm, setAssignForm] = useState({
    positionId: '',
    academicTermId: '',
  });

  const listRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.member-row'), {
        opacity: [0, 1],
        translateY: [4, 0],
        duration: 280,
        delay: (el, i) => i * 25,
        ease: 'easeOutQuad',
      });
    },
    [members.length, selectedTermId, selectedPositionFilter, activeTab]
  );

  const fetchTerms = async () => {
    try {
      const campusId = user?.campusId?._id || user?.campusId;
      if (!campusId) return;
      const json = await apiClient.get(`/api/v1/campuses/${campusId}/terms`);
      const loaded = json.data?.terms || [];
      setTerms(loaded);
      const current = loaded.find((t) => t.isCurrent) || loaded[0];
      if (current) {
        setAssignForm((prev) => ({
          ...prev,
          academicTermId: prev.academicTermId || current._id,
        }));
      }
    } catch {
      // Optional term selector metadata handled gracefully
    }
  };

  const fetchMembers = async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '50');
      if (selectedTermId !== 'ALL') params.set('academicTermId', selectedTermId);
      if (includeHistory) params.set('includeHistory', 'true');
      if (includeAllStatus) params.set('includeAllStatus', 'true');
      const query = params.toString() ? `?${params.toString()}` : '';

      const json = await apiClient.get(`/api/v1/clubs/${clubId}/members${query}`);
      setMembers(json.data?.members || []);
      setPagination(json.data?.pagination || null);
      setPositions(json.data?.positions || []);
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to load club members'), 'error');
    } finally {
      setLoading(false);
    }
  };

  const fetchJoinRequests = async (targetPage = reqPage) => {
    if (!canApproveRequests) return;
    try {
      const json = await apiClient.get(
        `/api/v1/clubs/${clubId}/join-requests?page=${targetPage}&limit=20`
      );
      setJoinRequests(json.data?.joinRequests || []);
      setReqPagination(json.data?.pagination || null);
    } catch {
      // Ignored cleanly
    }
  };

  const fetchInvitations = async (targetPage = invPage) => {
    if (!canInvite) return;
    try {
      const json = await apiClient.get(
        `/api/v1/clubs/${clubId}/invitations?page=${targetPage}&limit=20`
      );
      setInvitations(json.data?.invitations || []);
      setInvPagination(json.data?.pagination || null);
    } catch {
      // Ignored cleanly
    }
  };

  useEffect(() => {
    if (clubId) {
      fetchTerms();
    }
  }, [clubId]);

  useEffect(() => {
    if (clubId) {
      fetchJoinRequests(reqPage);
    }
  }, [clubId, reqPage]);

  useEffect(() => {
    if (clubId) {
      fetchInvitations(invPage);
    }
  }, [clubId, invPage]);

  useEffect(() => {
    if (clubId) {
      fetchMembers();
    }
  }, [clubId, selectedTermId, includeHistory, includeAllStatus, page]);

  const handleSendInvite = async (e) => {
    e.preventDefault();
    try {
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/invitations`, {
        email: inviteForm.email.trim(),
        intendedPositionIds: inviteForm.positionId ? [inviteForm.positionId] : [],
        message: inviteForm.message.trim(),
      });

      setLastInviteUrl(`${window.location.origin}${json.data.inviteUrl}`);
      const deliveryMsg =
        json.data?.deliveryStatus === 'SENT'
          ? 'Email invitation delivered.'
          : json.data?.deliveryStatus === 'EMAIL_DISABLED'
          ? 'Email delivery is temporarily unavailable — share the generated invite link manually.'
          : 'Invitation created and queued for delivery.';
      addToast(`Invitation issued for ${inviteForm.email.trim()}. ${deliveryMsg}`, 'success');
      setInviteForm({ email: '', positionId: '', message: '' });
      fetchInvitations();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create invitation.'), 'error');
    }
  };

  const handleResendInvite = async (invId) => {
    try {
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/invitations/${invId}/resend`);
      addToast(json?.message || 'Invitation resent with a rotated token.', 'success');
      fetchInvitations();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not resend invitation.'), 'error');
    }
  };

  const handleRevokeInvite = async (invId) => {
    try {
      await apiClient.post(`/api/v1/clubs/${clubId}/invitations/${invId}/revoke`);
      addToast('Invitation revoked.', 'success');
      fetchInvitations();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not revoke invitation.'), 'error');
    }
  };

  const handleAssignPosition = async (e) => {
    e.preventDefault();
    if (!assignTargetMember || !assignForm.positionId) return;
    try {
      await apiClient.post(`/api/v1/clubs/${clubId}/assignments`, {
        userId: assignTargetMember.userId._id,
        positionId: assignForm.positionId,
        academicTermId: assignForm.academicTermId || null,
      });
      addToast('Position assigned successfully.', 'success');
      setShowAssignModal(false);
      fetchMembers();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to assign position.'), 'error');
    }
  };

  const handleEndAssignment = async (assignmentId) => {
    try {
      await apiClient.post(`/api/v1/clubs/${clubId}/assignments/${assignmentId}/end`, {
        reason: 'Ended from member directory',
      });
      addToast('Tenure ended and archived to history.', 'success');
      fetchMembers();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not end position tenure.'), 'error');
    }
  };

  const handleToggleSuspend = async (member) => {
    const uid = member.userId?._id;
    if (!uid) return;
    const isSuspended = member.status === 'SUSPENDED';
    try {
      await apiClient.post(
        `/api/v1/clubs/${clubId}/members/${uid}/${isSuspended ? 'reinstate' : 'suspend'}`,
        { reason: 'Updated by member administrator' }
      );
      addToast(isSuspended ? 'Member reinstated.' : 'Member suspended.', 'success');
      fetchMembers();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Action failed.'), 'error');
    }
  };

  const handleRemoveMember = async (e) => {
    e.preventDefault();
    if (!removeTargetMember || removingMember) return;
    try {
      setRemovingMember(true);
      await apiClient.delete(`/api/v1/clubs/${clubId}/members/${removeTargetMember._id}`, {
        body: { reason: removeReason.trim() || 'Removed by organization steward' },
      });
      addToast(
        `${removeTargetMember.userId?.fullName || 'Member'} removed; history preserved.`,
        'success'
      );
      setRemoveTargetMember(null);
      setRemoveReason('');
      fetchMembers();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to remove member.'), 'error');
    } finally {
      setRemovingMember(false);
    }
  };

  const handleLeaveClub = async (e) => {
    e.preventDefault();
    if (leavingClub) return;
    try {
      setLeavingClub(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/leave`, {
        reason: leaveReason.trim() || 'Voluntary departure',
      });
      addToast('You have left the organization cleanly.', 'success');
      setShowLeaveModal(false);
      setLeaveReason('');
      if (typeof refreshUser === 'function') {
        await refreshUser();
      }
      navigate('/my-work');
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not leave organization.'), 'error');
    } finally {
      setLeavingClub(false);
    }
  };

  const handleReviewJoinRequest = async (requestId, decision, assignIds = []) => {
    try {
      await apiClient.post(`/api/v1/clubs/${clubId}/join-requests/${requestId}/review`, {
        decision,
        assignPositionIds: assignIds,
      });
      addToast(`Request ${decision.toLowerCase()}.`, 'success');
      setShowApproveModal(null);
      setApprovePositionId('');
      fetchJoinRequests();
      fetchMembers();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to review request.'), 'error');
    }
  };

  const filteredMembers = useMemo(() => {
    return members.filter((m) => {
      const activePosIds = (m.assignedPositions || [])
        .filter((a) => a.status === 'ACTIVE')
        .map((a) => a.positionId?._id || a.positionId);

      const matchesPos =
        selectedPositionFilter === 'ALL' ||
        activePosIds.includes(selectedPositionFilter) ||
        m.clubRole === selectedPositionFilter;

      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        m.userId?.fullName?.toLowerCase().includes(q) ||
        m.userId?.email?.toLowerCase().includes(q) ||
        m.title?.toLowerCase().includes(q);

      return matchesPos && matchesSearch;
    });
  }, [members, selectedPositionFilter, searchQuery]);

  const vacantPositions = useMemo(() => {
    const occupiedIds = new Set();
    for (const m of members) {
      if (m.status !== 'ACTIVE') continue;
      for (const a of m.assignedPositions || []) {
        if (a.status === 'ACTIVE') {
          const pid = a.positionId?._id || a.positionId;
          if (pid) occupiedIds.add(pid);
        }
      }
    }
    return positions.filter((p) => !occupiedIds.has(p._id));
  }, [members, positions]);

  const currentUserMemberRecord = useMemo(
    () => members.find((m) => m.userId?._id === user?._id),
    [members, user?._id]
  );
  const isCurrentUserOwner = Boolean(
    currentUserMemberRecord?.isWorkspaceOwner ||
      (activeClub?.workspaceOwnerId && activeClub.workspaceOwnerId === user?._id)
  );
  const isCurrentUserActiveMember = Boolean(
    currentUserMemberRecord && currentUserMemberRecord.status === 'ACTIVE'
  );

  const pendingRequests = joinRequests.filter((r) => r.status === 'PENDING');
  const pendingInvites = invitations.filter((i) => i.status === 'PENDING');

  return (
    <div className="space-y-6 pb-12">
      <PageHeader
        title="Member Directory & Onboarding"
        subtitle="Manage active members, custom position assignments, term history, invitations, and join requests."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {isCurrentUserActiveMember && (
              <Button
                size="sm"
                variant="outline"
                disabled={isCurrentUserOwner}
                title={
                  isCurrentUserOwner
                    ? 'Transfer workspace ownership in Organization Settings before leaving'
                    : 'Leave this organization'
                }
                onClick={() => {
                  setLeaveReason('');
                  setShowLeaveModal(true);
                }}
              >
                <LogOut className="w-4 h-4 mr-1" />
                <span>{isCurrentUserOwner ? 'Owner (Transfer to Leave)' : 'Leave Club'}</span>
              </Button>
            )}
            {canApproveRequests && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setActiveTab('requests')}
              >
                <Inbox className="w-4 h-4 mr-1" />
                <span>Join Requests ({pendingRequests.length})</span>
              </Button>
            )}
            {canInvite && (
              <Button
                size="sm"
                onClick={() => {
                  setLastInviteUrl('');
                  setShowInviteModal(true);
                }}
              >
                <UserPlus className="w-4 h-4 mr-1" />
                <span>Invite Member</span>
              </Button>
            )}
          </div>
        }
      />

      {/* Real Tabs */}
      <div className="flex items-center gap-2 border-b border-border overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('roster')}
          className={clsx(
            'inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer',
            activeTab === 'roster'
              ? 'border-brand-600 text-brand-700'
              : 'border-transparent text-mutedSlate hover:text-ink'
          )}
        >
          <Users className="w-4 h-4" />
          <span>Roster ({members.length})</span>
        </button>

        {canApproveRequests && (
          <button
            type="button"
            onClick={() => setActiveTab('requests')}
            className={clsx(
              'inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer',
              activeTab === 'requests'
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-mutedSlate hover:text-ink'
            )}
          >
            <Inbox className="w-4 h-4" />
            <span>Join Requests ({pendingRequests.length})</span>
          </button>
        )}

        {canInvite && (
          <button
            type="button"
            onClick={() => setActiveTab('invitations')}
            className={clsx(
              'inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer',
              activeTab === 'invitations'
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-mutedSlate hover:text-ink'
            )}
          >
            <Mail className="w-4 h-4" />
            <span>Invitations ({pendingInvites.length})</span>
          </button>
        )}
      </div>

      {/* ROSTER TAB */}
      {activeTab === 'roster' && (
        <Card>
          <CardHeader
            title={`Organization Roster (${filteredMembers.length})`}
            subtitle="All active members with position tenures scoped to the selected academic term"
          />

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-5">
            <div className="relative flex-1 max-w-md">
              <Search className="w-3.5 h-3.5 text-charcoal-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, email, or position..."
                className="w-full text-xs pl-8 pr-3 py-2 rounded-lg border border-border bg-white focus:border-brand-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-charcoal-500" />
                <select
                  value={selectedTermId}
                  onChange={(e) => setSelectedTermId(e.target.value)}
                  aria-label="Filter by academic term"
                  className="text-xs rounded-lg border border-border bg-white px-2.5 py-1.5 focus:outline-none focus:border-brand-500 font-medium"
                >
                  <option value="ALL">All Academic Terms</option>
                  {terms.map((t) => (
                    <option key={t._id} value={t._id}>
                      {t.name} {t.isCurrent ? '(Current)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <select
                value={selectedPositionFilter}
                onChange={(e) => setSelectedPositionFilter(e.target.value)}
                aria-label="Filter by position"
                className="text-xs rounded-lg border border-border bg-white px-2.5 py-1.5 focus:outline-none focus:border-brand-500"
              >
                <option value="ALL">All Positions</option>
                {positions.map((pos) => (
                  <option key={pos._id} value={pos._id}>
                    {pos.name}
                  </option>
                ))}
              </select>

              <label className="inline-flex items-center gap-1.5 text-xs text-mutedSlate cursor-pointer px-2">
                <input
                  type="checkbox"
                  checked={includeHistory}
                  onChange={(e) => setIncludeHistory(e.target.checked)}
                  className="rounded border-border text-brand-600"
                />
                <span>Show Term History</span>
              </label>

              {canManageMembers && (
                <label className="inline-flex items-center gap-1.5 text-xs text-mutedSlate cursor-pointer px-2">
                  <input
                    type="checkbox"
                    checked={includeAllStatus}
                    onChange={(e) => {
                      setPage(1);
                      setIncludeAllStatus(e.target.checked);
                    }}
                    className="rounded border-border text-brand-600"
                  />
                  <span>Include Inactive / Left</span>
                </label>
              )}
            </div>
          </div>

          {vacantPositions.length > 0 && (
            <div className="mb-4 p-2.5 rounded-lg bg-subtle border border-border flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-charcoal-700">Vacant Positions ({vacantPositions.length}):</span>
              {vacantPositions.map((pos) => (
                <span
                  key={pos._id}
                  className="px-2 py-0.5 rounded-full bg-surface border border-border text-[11px] text-charcoal-700"
                >
                  {pos.name}
                </span>
              ))}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-charcoal-400">Loading organization roster...</div>
          ) : filteredMembers.length === 0 ? (
            <div className="py-12 text-center text-xs text-charcoal-400 border border-dashed border-border rounded-lg">
              No members match the selected filters.
            </div>
          ) : (
            <div ref={listRef} className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border text-[11px] font-semibold text-charcoal-500 uppercase tracking-wider">
                    <th className="py-2.5 px-3">Member</th>
                    <th className="py-2.5 px-3">Assigned Positions</th>
                    <th className="py-2.5 px-3 hidden sm:table-cell">Status</th>
                    {(canAssignPositions || canManageMembers) && (
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-xs">
                  {filteredMembers.map((m) => {
                    const activeAssignments = (m.assignedPositions || []).filter((a) => a.status === 'ACTIVE');
                    const pastAssignments = (m.assignedPositions || []).filter((a) => a.status !== 'ACTIVE');

                    return (
                      <tr key={m._id} className="member-row hover:bg-subtle/40 transition-colors">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar
                              name={m.userId?.fullName || 'Member'}
                              size="sm"
                              src={m.userId?.avatarUrl}
                            />
                            <div>
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-ink">{m.userId?.fullName}</span>
                                {m.isWorkspaceOwner && (
                                  <Badge variant="proposed" size="sm">Owner</Badge>
                                )}
                              </div>
                              <div className="text-[11px] text-mutedSlate">
                                {m.userId?.email} {m.userId?.department ? `· ${m.userId.department}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1.5">
                            {activeAssignments.length > 0 ? (
                              activeAssignments.map((a) => (
                                <span
                                  key={a._id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-50 text-brand-800 border border-brand-200 text-[11px] font-semibold"
                                >
                                  <span>{a.positionId?.name || m.title}</span>
                                  {canAssignPositions && (
                                    <button
                                      type="button"
                                      onClick={() => handleEndAssignment(a._id)}
                                      title="End tenure"
                                      className="text-brand-600 hover:text-coral-700 ml-0.5 cursor-pointer"
                                    >
                                      &times;
                                    </button>
                                  )}
                                </span>
                              ))
                            ) : (
                              <Badge variant="default" size="sm">
                                {m.title || String(m.clubRole || 'Member').replace('_', ' ')}
                              </Badge>
                            )}
                          </div>
                          {includeHistory && pastAssignments.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {pastAssignments.map((a) => (
                                <span
                                  key={a._id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-subtle text-mutedSlate text-[10px]"
                                >
                                  <Clock className="w-2.5 h-2.5" />
                                  <span>
                                    Past: {a.positionId?.name} ({a.academicTermId?.name || 'Prior term'})
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 hidden sm:table-cell">
                          <Badge variant={m.status === 'ACTIVE' ? 'approved' : 'urgent'} size="sm">
                            {m.status}
                          </Badge>
                        </td>
                        {(canAssignPositions || canManageMembers) && (
                          <td className="py-3 px-3 text-right whitespace-nowrap space-x-1">
                            {canAssignPositions && positions.length > 0 && m.status === 'ACTIVE' && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setAssignTargetMember(m);
                                  setAssignForm((prev) => ({
                                    ...prev,
                                    positionId: positions[0]?._id || '',
                                  }));
                                  setShowAssignModal(true);
                                }}
                              >
                                <Plus className="w-3 h-3 mr-1" />
                                <span>Assign Position</span>
                              </Button>
                            )}
                            {canManageMembers && !m.isWorkspaceOwner && m.userId?._id !== user?._id && m.status !== 'LEFT' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleToggleSuspend(m)}
                                  title={m.status === 'SUSPENDED' ? 'Reinstate member' : 'Suspend member'}
                                >
                                  {m.status === 'SUSPENDED' ? (
                                    <RotateCcw className="w-3.5 h-3.5 text-mint-700" />
                                  ) : (
                                    <Ban className="w-3.5 h-3.5 text-coral-700" />
                                  )}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setRemoveReason('');
                                    setRemoveTargetMember(m);
                                  }}
                                  title="Remove member"
                                >
                                  <UserMinus className="w-3.5 h-3.5 text-red-600" />
                                </Button>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {pagination && pagination.totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-charcoal-600 pt-4 border-t border-border mt-4">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!pagination.hasPrevPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Previous
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!pagination.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* JOIN REQUESTS TAB */}
      {activeTab === 'requests' && canApproveRequests && (
        <Card>
          <CardHeader
            title={`Incoming Join Requests (${joinRequests.length})`}
            subtitle="Review prospective members requesting to join this organization"
          />
          {joinRequests.length === 0 ? (
            <div className="py-10 text-center text-xs text-mutedSlate border border-dashed border-border rounded-xl">
              No join requests received yet.
            </div>
          ) : (
            <div className="space-y-3">
              {joinRequests.map((reqItem) => (
                <div
                  key={reqItem._id}
                  className="p-4 rounded-xl border border-border bg-canvas/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-heading text-sm font-bold text-ink">
                        {reqItem.userId?.fullName}
                      </span>
                      <Badge
                        variant={
                          reqItem.status === 'APPROVED'
                            ? 'approved'
                            : reqItem.status === 'REJECTED'
                            ? 'urgent'
                            : 'proposed'
                        }
                        size="sm"
                      >
                        {reqItem.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-mutedSlate">
                      {reqItem.userId?.email} {reqItem.userId?.department ? `· ${reqItem.userId.department}` : ''}
                    </p>
                    {reqItem.message && (
                      <p className="text-xs text-ink bg-white border border-border rounded-lg px-3 py-1.5 mt-1">
                        {reqItem.message}
                      </p>
                    )}
                  </div>

                  {reqItem.status === 'PENDING' && (
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => handleReviewJoinRequest(reqItem._id, 'REJECTED')}
                      >
                        <XCircle className="w-3.5 h-3.5 mr-1 text-coral-700" />
                        <span>Decline</span>
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          if (positions.length > 0) {
                            setShowApproveModal(reqItem);
                          } else {
                            handleReviewJoinRequest(reqItem._id, 'APPROVED');
                          }
                        }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                        <span>Approve</span>
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <PaginationBar
            pagination={reqPagination}
            onPageChange={(nextPage) => setReqPage(nextPage)}
            itemLabel="requests"
          />
        </Card>
      )}

      {/* INVITATIONS TAB */}
      {activeTab === 'invitations' && canInvite && (
        <Card>
          <CardHeader
            title={`Member Invitations (${invitations.length})`}
            subtitle="Track single-use expiring invite links issued by organization stewards"
            action={
              <Button
                size="sm"
                onClick={() => {
                  setLastInviteUrl('');
                  setShowInviteModal(true);
                }}
              >
                <UserPlus className="w-3.5 h-3.5 mr-1" />
                <span>New Invite</span>
              </Button>
            }
          />
          {invitations.length === 0 ? (
            <div className="py-10 text-center text-xs text-mutedSlate border border-dashed border-border rounded-xl">
              No invitations issued yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {invitations.map((inv) => (
                <div
                  key={inv._id}
                  className="p-3.5 rounded-xl border border-border bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-ink">{inv.email}</span>
                      <Badge
                        variant={
                          inv.status === 'ACCEPTED'
                            ? 'approved'
                            : inv.status === 'PENDING'
                            ? 'proposed'
                            : 'urgent'
                        }
                        size="sm"
                      >
                        {inv.status}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-mutedSlate mt-0.5">
                      Expires {new Date(inv.expiresAt).toLocaleDateString()}
                      {inv.intendedPositionIds?.length > 0
                        ? ` · Roles: ${inv.intendedPositionIds.map((p) => p.name).join(', ')}`
                        : ''}
                    </p>
                  </div>
                  {inv.status === 'PENDING' && (
                    <div className="flex items-center gap-2 shrink-0">
                      {isEmailEnabled() && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleResendInvite(inv._id)}
                        >
                          Resend
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => handleRevokeInvite(inv._id)}
                      >
                        Revoke
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <PaginationBar
            pagination={invPagination}
            onPageChange={(nextPage) => setInvPage(nextPage)}
            itemLabel="invitations"
          />
        </Card>
      )}

      {/* Invite Member Modal */}
      <Modal
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
        title="Invite Member by Email"
      >
        <div className="space-y-4">
          <form onSubmit={handleSendInvite} className="space-y-4">
            <Input
              label="Recipient Email *"
              type="email"
              value={inviteForm.email}
              onChange={(e) => setInviteForm((p) => ({ ...p, email: e.target.value }))}
              placeholder="teammate@university.edu"
              required
            />
            <Select
              label="Pre-assigned Position (Optional)"
              value={inviteForm.positionId}
              onChange={(e) => setInviteForm((p) => ({ ...p, positionId: e.target.value }))}
              options={[
                { value: '', label: 'General Member (default capabilities)' },
                ...positions.map((pos) => ({ value: pos._id, label: pos.name })),
              ]}
            />
            <Textarea
              label="Personal Welcome Message"
              value={inviteForm.message}
              onChange={(e) => setInviteForm((p) => ({ ...p, message: e.target.value }))}
              rows={2}
              placeholder="Excited to have you join the team!"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setShowInviteModal(false)}>
                Close
              </Button>
              <Button type="submit">Generate Secure Invite Link</Button>
            </div>
          </form>

          {lastInviteUrl && (
            <div className="p-3 rounded-xl bg-mint-50 border border-mint-200 space-y-2 text-xs">
              <div className="font-bold text-mint-800 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5" />
                <span>Single-Use Invite Link Ready (Share Securely)</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={lastInviteUrl}
                  className="flex-1 bg-white border border-mint-200 rounded px-2 py-1 text-[11px] font-mono text-ink"
                />
                <Button
                  size="sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(lastInviteUrl);
                    addToast('Invite link copied!', 'success');
                  }}
                >
                  <Copy className="w-3.5 h-3.5 mr-1" />
                  <span>Copy</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Assign Position Modal */}
      <Modal
        isOpen={showAssignModal}
        onClose={() => setShowAssignModal(false)}
        title={`Assign Position to ${assignTargetMember?.userId?.fullName || ''}`}
      >
        <form onSubmit={handleAssignPosition} className="space-y-4">
          <Select
            label="Custom Organization Position *"
            value={assignForm.positionId}
            onChange={(e) => setAssignForm((p) => ({ ...p, positionId: e.target.value }))}
            options={positions.map((p) => ({
              value: p._id,
              label: `${p.name}${p.maxHolders ? ` (Max ${p.maxHolders})` : ''}`,
            }))}
            required
          />
          {terms.length > 0 && (
            <Select
              label="Academic Term"
              value={assignForm.academicTermId}
              onChange={(e) => setAssignForm((p) => ({ ...p, academicTermId: e.target.value }))}
              options={terms.map((t) => ({
                value: t._id,
                label: `${t.name}${t.isCurrent ? ' (Current)' : ''}`,
              }))}
            />
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowAssignModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Assign Position</Button>
          </div>
        </form>
      </Modal>

      {/* Approve Join Request + Optional Position Modal */}
      <Modal
        isOpen={Boolean(showApproveModal)}
        onClose={() => setShowApproveModal(null)}
        title={`Approve ${showApproveModal?.userId?.fullName || ''}`}
      >
        <div className="space-y-4">
          <Select
            label="Assign Initial Position (Optional)"
            value={approvePositionId}
            onChange={(e) => setApprovePositionId(e.target.value)}
            options={[
              { value: '', label: 'Active Member (No specific role yet)' },
              ...positions.map((pos) => ({ value: pos._id, label: pos.name })),
            ]}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setShowApproveModal(null)}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                handleReviewJoinRequest(
                  showApproveModal._id,
                  'APPROVED',
                  approvePositionId ? [approvePositionId] : []
                )
              }
            >
              Confirm Approval
            </Button>
          </div>
        </div>
      </Modal>

      {/* Voluntary Leave Club Confirmation Modal */}
      <Modal
        isOpen={showLeaveModal}
        onClose={() => !leavingClub && setShowLeaveModal(false)}
        title="Leave Organization"
      >
        <form onSubmit={handleLeaveClub} className="space-y-4">
          <p className="text-xs text-charcoal-700 leading-relaxed">
            Leaving ends your active membership and current position assignments while preserving your historical
            contributions in institutional memory.
          </p>
          <Textarea
            label="Departure Note (Optional)"
            value={leaveReason}
            onChange={(e) => setLeaveReason(e.target.value)}
            rows={2}
            placeholder="e.g. Graduating or stepping down for upcoming semester..."
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={leavingClub}
              onClick={() => setShowLeaveModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={leavingClub}>
              {leavingClub ? 'Leaving…' : 'Confirm Leave'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Authorized Member Removal Confirmation Modal */}
      <Modal
        isOpen={Boolean(removeTargetMember)}
        onClose={() => !removingMember && setRemoveTargetMember(null)}
        title={`Remove ${removeTargetMember?.userId?.fullName || 'Member'}`}
      >
        <form onSubmit={handleRemoveMember} className="space-y-4">
          <p className="text-xs text-charcoal-700 leading-relaxed">
            Removing this member marks their membership inactive and ends all active position assignments without
            erasing historical records.
          </p>
          <Textarea
            label="Reason (Optional)"
            value={removeReason}
            onChange={(e) => setRemoveReason(e.target.value)}
            rows={2}
            placeholder="Reason for member removal..."
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={removingMember}
              onClick={() => setRemoveTargetMember(null)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={removingMember}>
              {removingMember ? 'Removing…' : 'Confirm Removal'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
