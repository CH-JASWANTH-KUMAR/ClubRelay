import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Card } from '../components/ui/Card';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PageHeader } from '../components/layout/PageHeader';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  Building2,
  Calendar,
  FileCheck2,
  ArrowRightLeft,
  Plus,
  ArrowRight,
  Search,
  BellRing,
  ShieldCheck,
  Archive,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Globe,
  ChevronLeft,
  ChevronRight,
  Eye,
} from 'lucide-react';

const STATUS_BADGE_MAP = {
  ACTIVE: 'approved',
  PENDING_REVIEW: 'proposed',
  PROBATION: 'high',
  INACTIVE: 'urgent',
  ARCHIVED: 'archived',
  SUBMITTED: 'proposed',
  UNDER_REVIEW: 'inProgress',
  PROVISIONED: 'approved',
  REJECTED: 'urgent',
};

export function CampusDashboard() {
  const { user, campus, switchClub, refreshUser } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const isCampusAdmin = user?.campusRole === 'CAMPUS_ADMIN';
  const isPlatformAdmin = user?.platformRole === 'PLATFORM_ADMIN';

  const [activeTab, setActiveTab] = useState('directory'); // 'directory' | 'governance' | 'campusRequests'
  const [stats, setStats] = useState(null);
  const [currentTerm, setCurrentTerm] = useState(null);
  const [clubs, setClubs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddClubModal, setShowAddClubModal] = useState(false);
  const [creatingClub, setCreatingClub] = useState(false);

  // Filters for club discovery
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const [newClub, setNewClub] = useState({
    name: '',
    code: '',
    category: 'TECHNICAL',
    description: '',
  });

  // Campus Governance Queue State
  const [govClubs, setGovClubs] = useState([]);
  const [govPagination, setGovPagination] = useState(null);
  const [govPage, setGovPage] = useState(1);
  const [govStatusFilter, setGovStatusFilter] = useState('PENDING_REVIEW');
  const [govLoading, setGovLoading] = useState(false);
  const [govError, setGovError] = useState('');
  const [govDetail, setGovDetail] = useState(null);
  const [govTransitionModal, setGovTransitionModal] = useState(null); // { club, action, label, requireReason }
  const [govReason, setGovReason] = useState('');
  const [govSubmitting, setGovSubmitting] = useState(false);

  // Platform CampusRequest Queue State
  const [campusRequests, setCampusRequests] = useState([]);
  const [crPagination, setCrPagination] = useState(null);
  const [crPage, setCrPage] = useState(1);
  const [crStatusFilter, setCrStatusFilter] = useState('SUBMITTED');
  const [crLoading, setCrLoading] = useState(false);
  const [crError, setCrError] = useState('');
  const [crDetail, setCrDetail] = useState(null);
  const [crRejectModal, setCrRejectModal] = useState(null);
  const [crReason, setCrReason] = useState('');
  const [crSubmitting, setCrSubmitting] = useState(false);

  const campusId = campus?._id || user?.campusId?._id || user?.campusId;

  const cardsRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.metric-card, .club-card'), {
        opacity: [0, 1],
        translateY: [8, 0],
        duration: 350,
        delay: (el, i) => i * 30,
        ease: 'easeOutQuad',
      });
    },
    [loading, categoryFilter, activeTab]
  );

  const fetchCampusData = useCallback(async () => {
    try {
      setLoading(true);
      if (!campusId) return;

      const json = await apiClient.get(`/api/v1/campuses/${campusId}/stats`);
      setStats(json?.data?.stats || null);
      setCurrentTerm(json?.data?.currentTerm || null);
      setClubs(json?.data?.clubs || []);
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to load campus statistics'), 'error');
    } finally {
      setLoading(false);
    }
  }, [campusId, addToast]);

  const fetchGovernanceClubs = useCallback(async () => {
    if (!isCampusAdmin || !campusId) return;
    try {
      setGovLoading(true);
      setGovError('');
      const params = new URLSearchParams({ page: String(govPage), limit: '20' });
      if (govStatusFilter !== 'ALL') params.set('status', govStatusFilter);
      const json = await apiClient.get(
        `/api/v1/campuses/${campusId}/governance/clubs?${params.toString()}`
      );
      setGovClubs(json?.data?.clubs || []);
      setGovPagination(json?.data?.pagination || null);
    } catch (err) {
      setGovError(getApiErrorMessage(err, 'Failed to load campus moderation queue.'));
    } finally {
      setGovLoading(false);
    }
  }, [isCampusAdmin, campusId, govPage, govStatusFilter]);

  const fetchCampusRequests = useCallback(async () => {
    if (!isPlatformAdmin) return;
    try {
      setCrLoading(true);
      setCrError('');
      const params = new URLSearchParams({ page: String(crPage), limit: '20' });
      if (crStatusFilter !== 'ALL') params.set('status', crStatusFilter);
      const json = await apiClient.get(`/api/v1/governance/campus-requests?${params.toString()}`);
      setCampusRequests(json?.data?.requests || []);
      setCrPagination(json?.data?.pagination || null);
    } catch (err) {
      setCrError(getApiErrorMessage(err, 'Failed to load platform campus requests.'));
    } finally {
      setCrLoading(false);
    }
  }, [isPlatformAdmin, crPage, crStatusFilter]);

  useEffect(() => {
    fetchCampusData();
  }, [fetchCampusData]);

  useEffect(() => {
    if (isCampusAdmin && activeTab === 'governance') {
      fetchGovernanceClubs();
    }
  }, [isCampusAdmin, activeTab, fetchGovernanceClubs]);

  useEffect(() => {
    if (isPlatformAdmin && activeTab === 'campusRequests') {
      fetchCampusRequests();
    }
  }, [isPlatformAdmin, activeTab, fetchCampusRequests]);

  const handleCreateClub = async (e) => {
    e.preventDefault();
    if (creatingClub) return;
    try {
      setCreatingClub(true);
      const json = await apiClient.post('/api/v1/clubs', newClub);

      addToast(`Club "${json.data.club.name}" created with normalized workspace.`, 'success');
      setShowAddClubModal(false);
      setNewClub({ name: '', code: '', category: 'TECHNICAL', description: '' });
      if (typeof refreshUser === 'function') {
        await refreshUser();
      }
      fetchCampusData();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create club'), 'error');
    } finally {
      setCreatingClub(false);
    }
  };

  const handleOpenGovDetail = async (clubItem) => {
    try {
      const json = await apiClient.get(
        `/api/v1/campuses/${campusId}/governance/clubs/${clubItem._id}`
      );
      setGovDetail({ ...json.data.club, stats: json.data.stats });
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not load club governance detail'), 'error');
    }
  };

  const handleExecuteGovTransition = async (e) => {
    e.preventDefault();
    if (!govTransitionModal || govSubmitting) return;
    if (govTransitionModal.requireReason && govReason.trim().length < 3) {
      addToast('Please provide a reason (at least 3 characters).', 'error');
      return;
    }
    try {
      setGovSubmitting(true);
      const { club: targetClub, action } = govTransitionModal;
      await apiClient.post(
        `/api/v1/campuses/${campusId}/governance/clubs/${targetClub._id}/${action}`,
        govReason.trim() ? { reason: govReason.trim() } : {}
      );
      addToast(`Organization ${targetClub.name} updated.`, 'success');
      setGovTransitionModal(null);
      setGovReason('');
      setGovDetail(null);
      fetchGovernanceClubs();
      fetchCampusData();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Governance transition failed'), 'error');
    } finally {
      setGovSubmitting(false);
    }
  };

  const handleApproveCampusRequest = async (reqItem) => {
    if (crSubmitting) return;
    try {
      setCrSubmitting(true);
      const json = await apiClient.post(
        `/api/v1/governance/campus-requests/${reqItem._id}/approve`,
        {}
      );
      addToast(`Campus "${json.data.campus.name}" provisioned!`, 'success');
      setCrDetail(null);
      fetchCampusRequests();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not approve campus request'), 'error');
    } finally {
      setCrSubmitting(false);
    }
  };

  const handleRejectCampusRequest = async (e) => {
    e.preventDefault();
    if (!crRejectModal || crSubmitting) return;
    if (crReason.trim().length < 3) {
      addToast('Rejection reason must be at least 3 characters.', 'error');
      return;
    }
    try {
      setCrSubmitting(true);
      await apiClient.post(
        `/api/v1/governance/campus-requests/${crRejectModal._id}/reject`,
        { reason: crReason.trim() }
      );
      addToast('Campus request rejected.', 'success');
      setCrRejectModal(null);
      setCrReason('');
      setCrDetail(null);
      fetchCampusRequests();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not reject campus request'), 'error');
    } finally {
      setCrSubmitting(false);
    }
  };

  const filteredClubs = useMemo(() => {
    return clubs.filter((c) => {
      const matchesCat = categoryFilter === 'ALL' || c.category === categoryFilter;
      const q = searchQuery.toLowerCase().trim();
      const matchesQuery =
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q));
      return matchesCat && matchesQuery;
    });
  }, [clubs, categoryFilter, searchQuery]);

  return (
    <div ref={cardsRef} className="space-y-6">
      <PageHeader
        title={`${user?.campusId?.name || 'Campus'} Operations`}
        subtitle="University-wide governance, compliance oversight, and organization management"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {isCampusAdmin && (
              <>
                <Button variant="outline" size="sm" onClick={() => navigate('/clubs/create')}>
                  <ArrowRight className="w-4 h-4" /> Full Setup Wizard
                </Button>
                <Button onClick={() => setShowAddClubModal(true)} size="sm">
                  <Plus className="w-4 h-4" /> Register Club
                </Button>
              </>
            )}
          </div>
        }
      />

      {/* Governance Bulletin Announcement Banner */}
      <Card className="bg-gradient-to-r from-brand-50/80 via-canvas to-surface border-brand-200">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-brand-100 text-brand-800 flex items-center justify-center flex-shrink-0">
              <BellRing className="w-4 h-4" />
            </div>
            <div>
              <h4 className="font-heading text-xs font-bold text-brand-900">
                {currentTerm?.name
                  ? `Annual Leadership Handover Window: ${currentTerm.name} Academic Term`
                  : 'Annual Leadership Handover Window · Current term not configured'}
              </h4>
              <p className="text-[11px] text-mutedSlate">
                All outgoing student leadership boards must complete formal handover packages before the term boundary.
              </p>
            </div>
          </div>
          {(isCampusAdmin || user?.campusRole === 'FACULTY_COORDINATOR') && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate('/faculty/approvals')}
              className="flex-shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Review Approvals
            </Button>
          )}
        </div>
      </Card>

      {/* KPI Stats Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="metric-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-2">
            <span className="text-xs font-semibold text-charcoal-700">Active Clubs</span>
            <Building2 className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {loading ? '-' : stats?.activeClubsCount || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">Recognized student societies</p>
        </Card>

        <Card className="metric-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-2">
            <span className="text-xs font-semibold text-charcoal-700">Events Conducted</span>
            <Calendar className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {loading ? '-' : stats?.totalEvents || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">
            {currentTerm?.name ? `Across ${currentTerm.name} academic term` : 'Across all terms'}
          </p>
        </Card>

        <Card className="metric-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-2">
            <span className="text-xs font-semibold text-amberGold-800">Pending Approvals</span>
            <FileCheck2 className="w-4 h-4 text-amberGold-700" />
          </div>
          <div className="text-2xl font-bold text-amberGold-800">
            {loading ? '-' : stats?.pendingApprovalsCount || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">Requiring advisor evaluation</p>
        </Card>

        <Card className="metric-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-2">
            <span className="text-xs font-semibold text-charcoal-700">Active Transitions</span>
            <ArrowRightLeft className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {loading ? '-' : stats?.activeHandoversCount || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">Handover packages in progress</p>
        </Card>
      </div>

      {/* Role-Gated Campus & Platform Governance Tabs */}
      {(isCampusAdmin || isPlatformAdmin) && (
        <div className="flex items-center gap-2 border-b border-border overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('directory')}
            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'directory'
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-mutedSlate hover:text-ink'
            }`}
          >
            Organizations Directory
          </button>
          {isCampusAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('governance')}
              className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'governance'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-mutedSlate hover:text-ink'
              }`}
            >
              Club Moderation Queue
            </button>
          )}
          {isPlatformAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('campusRequests')}
              className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'campusRequests'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-mutedSlate hover:text-ink'
              }`}
            >
              Campus Provisioning Queue
            </button>
          )}
        </div>
      )}

      {/* TAB 1: Clubs Discovery Section */}
      {activeTab === 'directory' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-charcoal-900">Registered Student Organizations</h3>
              <p className="text-xs text-charcoal-500">
                Browse campus clubs, access organizational memory, and inspect leadership succession
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-charcoal-400 absolute left-2.5 top-2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search clubs…"
                  className="text-xs rounded border border-border bg-surface pl-8 pr-3 py-1.5 text-charcoal-800 placeholder-charcoal-400 focus:outline-none focus:border-forest-700 w-44"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="text-xs rounded border border-border bg-surface px-2.5 py-1.5 text-charcoal-800 focus:outline-none focus:border-forest-700 cursor-pointer"
              >
                <option value="ALL">All Categories</option>
                <option value="TECHNICAL">Technical</option>
                <option value="CULTURAL">Cultural</option>
                <option value="ACADEMIC">Academic</option>
                <option value="ENTREPRENEURSHIP">Entrepreneurship</option>
                <option value="SOCIAL">Social Good</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {loading ? (
              <Card className="col-span-full text-center py-12 text-xs text-charcoal-500 font-medium">
                Loading registered student organizations…
              </Card>
            ) : filteredClubs.length === 0 ? (
              <Card className="col-span-full text-center py-12 text-xs text-charcoal-400">
                No clubs match your selected filters.
              </Card>
            ) : (
              filteredClubs.map((club) => (
                <Card key={club._id} hover className="club-card flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded bg-forest-50 border border-forest-100 flex items-center justify-center font-bold text-forest-800 text-sm flex-shrink-0">
                          {club.code}
                        </div>
                        <div>
                          <h4 className="text-sm font-bold text-charcoal-900 leading-tight">{club.name}</h4>
                          <Badge variant="approved" size="sm" className="mt-1">
                            {club.category}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    <p className="text-xs text-charcoal-600 line-clamp-2 mt-2 mb-3">
                      {club.description || 'No description provided.'}
                    </p>

                    {club.facultyCoordinatorId && (
                      <div className="text-[11px] text-charcoal-500 border-t border-border pt-2">
                        <span className="text-charcoal-400 font-medium">Faculty Advisor: </span>
                        <span className="text-charcoal-800 font-medium">
                          {club.facultyCoordinatorId.fullName}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-3 border-t border-border flex items-center justify-between">
                    <span className="text-[11px] text-forest-700 font-medium">Active Workspace</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        switchClub(club);
                        navigate(`/clubs/${club._id}`);
                      }}
                    >
                      Enter Workspace <ArrowRight className="w-3 h-3" />
                    </Button>
                  </div>
                </Card>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Campus Admin Club Moderation Queue */}
      {activeTab === 'governance' && isCampusAdmin && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-charcoal-900">Campus Club Moderation Queue</h3>
              <p className="text-xs text-charcoal-500">
                Review pending club applications, enforce probation/suspension policy, or archive inactive societies
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              {[
                { key: 'PENDING_REVIEW', label: 'Pending Review' },
                { key: 'ACTIVE', label: 'Active' },
                { key: 'PROBATION', label: 'Probation' },
                { key: 'INACTIVE', label: 'Inactive' },
                { key: 'ARCHIVED', label: 'Archived' },
                { key: 'ALL', label: 'All' },
              ].map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => {
                    setGovPage(1);
                    setGovStatusFilter(st.key);
                  }}
                  className={`px-3 py-1 rounded font-medium transition-colors ${
                    govStatusFilter === st.key
                      ? 'bg-forest-700 text-white'
                      : 'bg-subtle text-charcoal-700 hover:bg-muted'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          {govLoading ? (
            <Card className="py-10 text-center text-xs text-mutedSlate">
              Loading campus moderation queue…
            </Card>
          ) : govError ? (
            <Card role="alert" className="py-8 text-center space-y-3">
              <AlertTriangle className="w-7 h-7 text-red-500 mx-auto" />
              <p className="text-xs text-charcoal-700 font-medium">{govError}</p>
              <Button size="sm" variant="outline" onClick={fetchGovernanceClubs}>
                Retry
              </Button>
            </Card>
          ) : govClubs.length === 0 ? (
            <Card className="py-10 text-center text-xs text-mutedSlate">
              No clubs found in status "{govStatusFilter.replace('_', ' ')}".
            </Card>
          ) : (
            <div className="space-y-3">
              {govClubs.map((clubItem) => (
                <Card key={clubItem._id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-heading text-sm font-bold text-ink">{clubItem.name}</span>
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-subtle text-charcoal-700">
                        {clubItem.code}
                      </span>
                      <Badge variant={STATUS_BADGE_MAP[clubItem.status] || 'default'} size="sm">
                        {clubItem.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-mutedSlate">
                      Owner: {clubItem.workspaceOwnerId?.fullName || 'Unassigned'} · Category:{' '}
                      {clubItem.category}
                      {clubItem.statusReason ? ` · Note: ${clubItem.statusReason}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleOpenGovDetail(clubItem)}
                    >
                      <Eye className="w-3.5 h-3.5" /> Inspect
                    </Button>
                    {clubItem.status === 'PENDING_REVIEW' && (
                      <>
                        <Button
                          size="sm"
                          onClick={() => {
                            setGovReason('');
                            setGovTransitionModal({
                              club: clubItem,
                              action: 'approve',
                              label: 'Approve Organization',
                              requireReason: false,
                            });
                          }}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setGovReason('');
                            setGovTransitionModal({
                              club: clubItem,
                              action: 'reject',
                              label: 'Reject Application',
                              requireReason: true,
                            });
                          }}
                        >
                          <XCircle className="w-3.5 h-3.5 text-red-600" /> Reject
                        </Button>
                      </>
                    )}
                    {clubItem.status === 'ACTIVE' && (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setGovReason('');
                            setGovTransitionModal({
                              club: clubItem,
                              action: 'probation',
                              label: 'Place on Probation',
                              requireReason: true,
                            });
                          }}
                        >
                          Probation
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setGovReason('');
                            setGovTransitionModal({
                              club: clubItem,
                              action: 'inactivate',
                              label: 'Suspend / Mark Inactive',
                              requireReason: true,
                            });
                          }}
                        >
                          Suspend
                        </Button>
                      </>
                    )}
                    {(clubItem.status === 'PROBATION' || clubItem.status === 'INACTIVE') && (
                      <Button
                        size="sm"
                        onClick={() => {
                          setGovReason('');
                          setGovTransitionModal({
                            club: clubItem,
                            action: 'reinstate',
                            label: 'Reinstate to Active',
                            requireReason: false,
                          });
                        }}
                      >
                        Reinstate
                      </Button>
                    )}
                    {['ACTIVE', 'PROBATION', 'INACTIVE'].includes(clubItem.status) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setGovReason('');
                          setGovTransitionModal({
                            club: clubItem,
                            action: 'archive',
                            label: 'Archive Organization',
                            requireReason: false,
                          });
                        }}
                      >
                        <Archive className="w-3.5 h-3.5" /> Archive
                      </Button>
                    )}
                  </div>
                </Card>
              ))}

              {govPagination && govPagination.totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-charcoal-600 pt-2">
                  <span>
                    Page {govPagination.page} of {govPagination.totalPages} ({govPagination.total} total)
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!govPagination.hasPrevPage}
                      onClick={() => setGovPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!govPagination.hasNextPage}
                      onClick={() => setGovPage((p) => p + 1)}
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Platform Admin Campus Provisioning Queue */}
      {activeTab === 'campusRequests' && isPlatformAdmin && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-charcoal-900">Campus Provisioning Queue</h3>
              <p className="text-xs text-charcoal-500">
                Platform-level verification and provisioning of submitted university campus requests
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              {['SUBMITTED', 'PROVISIONED', 'REJECTED', 'ALL'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setCrPage(1);
                    setCrStatusFilter(st);
                  }}
                  className={`px-3 py-1 rounded font-medium transition-colors ${
                    crStatusFilter === st
                      ? 'bg-forest-700 text-white'
                      : 'bg-subtle text-charcoal-700 hover:bg-muted'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {crLoading ? (
            <Card className="py-10 text-center text-xs text-mutedSlate">
              Loading campus requests…
            </Card>
          ) : crError ? (
            <Card role="alert" className="py-8 text-center space-y-3">
              <AlertTriangle className="w-7 h-7 text-red-500 mx-auto" />
              <p className="text-xs text-charcoal-700 font-medium">{crError}</p>
              <Button size="sm" variant="outline" onClick={fetchCampusRequests}>
                Retry
              </Button>
            </Card>
          ) : campusRequests.length === 0 ? (
            <Card className="py-10 text-center text-xs text-mutedSlate">
              No campus requests matching "{crStatusFilter}".
            </Card>
          ) : (
            <div className="space-y-3">
              {campusRequests.map((reqItem) => (
                <Card key={reqItem._id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Globe className="w-4 h-4 text-brand-600" />
                      <span className="font-heading text-sm font-bold text-ink">
                        {reqItem.universityName}
                      </span>
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-subtle">
                        @{reqItem.domain}
                      </span>
                      <Badge variant={STATUS_BADGE_MAP[reqItem.status] || 'default'} size="sm">
                        {reqItem.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-mutedSlate">
                      Requester: {reqItem.email} {reqItem.city ? `· ${reqItem.city}` : ''}
                      {reqItem.rejectionReason ? ` · Rejection reason: ${reqItem.rejectionReason}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setCrDetail(reqItem)}>
                      Details
                    </Button>
                    {['SUBMITTED', 'UNDER_REVIEW'].includes(reqItem.status) && (
                      <>
                        <Button
                          size="sm"
                          disabled={crSubmitting}
                          onClick={() => handleApproveCampusRequest(reqItem)}
                        >
                          Provision Campus
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setCrReason('');
                            setCrRejectModal(reqItem);
                          }}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              ))}

              {crPagination && crPagination.totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-charcoal-600 pt-2">
                  <span>
                    Page {crPagination.page} of {crPagination.totalPages} ({crPagination.total} total)
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!crPagination.hasPrevPage}
                      onClick={() => setCrPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!crPagination.hasNextPage}
                      onClick={() => setCrPage((p) => p + 1)}
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Register Club Modal */}
      <Modal
        isOpen={showAddClubModal}
        onClose={() => !creatingClub && setShowAddClubModal(false)}
        title="Register New Student Organization"
      >
        <form onSubmit={handleCreateClub} className="space-y-4">
          <Input
            label="Club Official Name"
            value={newClub.name}
            onChange={(e) => setNewClub({ ...newClub, name: e.target.value })}
            placeholder="e.g. Google Developer Group"
            required
          />
          <Input
            label="Acronym / Short Code"
            value={newClub.code}
            onChange={(e) => setNewClub({ ...newClub, code: e.target.value.toUpperCase() })}
            placeholder="e.g. GDG"
            required
          />
          <Select
            label="Organization Category"
            value={newClub.category}
            onChange={(e) => setNewClub({ ...newClub, category: e.target.value })}
            options={[
              { label: 'Technical', value: 'TECHNICAL' },
              { label: 'Cultural', value: 'CULTURAL' },
              { label: 'Academic', value: 'ACADEMIC' },
              { label: 'Entrepreneurship', value: 'ENTREPRENEURSHIP' },
              { label: 'Social Good', value: 'SOCIAL' },
            ]}
          />
          <Input
            label="Mission / Description"
            value={newClub.description}
            onChange={(e) => setNewClub({ ...newClub, description: e.target.value })}
            placeholder="Brief mission and scope of the club"
          />

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={creatingClub}
              onClick={() => setShowAddClubModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={creatingClub}>
              {creatingClub ? 'Creating…' : 'Create Club'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Club Governance Detail Modal */}
      <Modal
        isOpen={Boolean(govDetail)}
        onClose={() => setGovDetail(null)}
        title={govDetail ? `${govDetail.name} (${govDetail.code})` : 'Organization Review'}
      >
        {govDetail && (
          <div className="space-y-3 text-xs text-charcoal-700">
            <div className="flex items-center justify-between">
              <Badge variant={STATUS_BADGE_MAP[govDetail.status] || 'default'}>
                {govDetail.status}
              </Badge>
              <span>Active Members: {govDetail.stats?.activeMemberCount ?? 0}</span>
            </div>
            <p className="leading-relaxed">{govDetail.description || 'No description provided.'}</p>
            <div className="p-3 rounded bg-subtle border border-border space-y-1">
              <div>
                <strong>Workspace Owner:</strong> {govDetail.workspaceOwnerId?.fullName || 'N/A'} (
                {govDetail.workspaceOwnerId?.email || 'N/A'})
              </div>
              <div>
                <strong>Faculty Advisor:</strong>{' '}
                {govDetail.facultyCoordinatorId?.fullName || 'Not Assigned'}
              </div>
              <div>
                <strong>Active Term:</strong> {govDetail.activeTermId?.name || 'Not configured'}
              </div>
              {govDetail.statusReason && (
                <div>
                  <strong>Moderation Reason:</strong> {govDetail.statusReason}
                </div>
              )}
            </div>
            <div className="flex justify-end pt-2">
              <Button type="button" variant="secondary" onClick={() => setGovDetail(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Club Lifecycle Transition Confirmation Modal */}
      <Modal
        isOpen={Boolean(govTransitionModal)}
        onClose={() => !govSubmitting && setGovTransitionModal(null)}
        title={govTransitionModal?.label || 'Confirm Governance Action'}
      >
        <form onSubmit={handleExecuteGovTransition} className="space-y-4">
          <p className="text-xs text-charcoal-700 leading-relaxed">
            {govTransitionModal?.action === 'archive'
              ? `Archiving "${govTransitionModal?.club?.name}" locks active operations while preserving all historical members, events, handovers, and audit records.`
              : `Confirm governance transition for "${govTransitionModal?.club?.name}".`}
          </p>
          <Textarea
            label={govTransitionModal?.requireReason ? 'Governance Reason *' : 'Moderation Notes (Optional)'}
            value={govReason}
            onChange={(e) => setGovReason(e.target.value)}
            placeholder="Document rationale for the institutional audit log..."
            rows={3}
            required={Boolean(govTransitionModal?.requireReason)}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={govSubmitting}
              onClick={() => setGovTransitionModal(null)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={govSubmitting}>
              {govSubmitting ? 'Applying…' : 'Confirm'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* CampusRequest Detail Modal */}
      <Modal
        isOpen={Boolean(crDetail)}
        onClose={() => setCrDetail(null)}
        title={crDetail ? crDetail.universityName : 'Campus Request'}
      >
        {crDetail && (
          <div className="space-y-3 text-xs text-charcoal-700">
            <div>
              <Badge variant={STATUS_BADGE_MAP[crDetail.status] || 'default'}>
                {crDetail.status}
              </Badge>
            </div>
            <div className="p-3 rounded bg-subtle border border-border space-y-1">
              <div>
                <strong>Domain:</strong> {crDetail.domain}
              </div>
              <div>
                <strong>Requester Email:</strong> {crDetail.email}
              </div>
              <div>
                <strong>City:</strong> {crDetail.city || 'Not specified'}
              </div>
              {crDetail.notes && (
                <div>
                  <strong>Notes:</strong> {crDetail.notes}
                </div>
              )}
              {crDetail.rejectionReason && (
                <div>
                  <strong>Rejection Reason:</strong> {crDetail.rejectionReason}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setCrDetail(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* CampusRequest Reject Modal */}
      <Modal
        isOpen={Boolean(crRejectModal)}
        onClose={() => !crSubmitting && setCrRejectModal(null)}
        title={`Reject ${crRejectModal?.universityName || 'Campus Request'}`}
      >
        <form onSubmit={handleRejectCampusRequest} className="space-y-4">
          <Textarea
            label="Rejection Reason *"
            value={crReason}
            onChange={(e) => setCrReason(e.target.value)}
            placeholder="Explain why this campus provisioning request was declined..."
            rows={3}
            required
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={crSubmitting}
              onClick={() => setCrRejectModal(null)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={crSubmitting}>
              {crSubmitting ? 'Submitting…' : 'Confirm Rejection'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
