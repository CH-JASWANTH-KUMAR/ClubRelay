import React, { useState, useEffect, useCallback, useContext } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card, CardHeader } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PageHeader } from '../components/layout/PageHeader';
import { AttachmentManager } from '../components/attachments/AttachmentManager';
import { isAttachmentsEnabled } from '../lib/features';
import { EventOperationsTab } from '../components/events/EventOperationsTab';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  Calendar,
  Clock,
  MapPin,
  DollarSign,
  Users,
  Send,
  FileCheck2,
  Plus,
  Layers,
  Sparkles,
  ClipboardList,
  Compass,
  AlertTriangle,
  RotateCcw,
  Lock,
  Paperclip,
  Ticket,
  Settings,
  CheckCircle2,
  Copy,
} from 'lucide-react';

const LIFECYCLE_STAGES = [
  'DRAFT',
  'PROPOSED',
  'APPROVED',
  'PLANNING',
  'IN_PROGRESS',
  'COMPLETED',
  'ARCHIVED',
];

const TABS = [
  { key: 'overview', label: 'Overview', icon: Compass },
  { key: 'tasks', label: 'Tasks', icon: ClipboardList },
  { key: 'attendees', label: 'Attendees', icon: Users },
  { key: 'budget', label: 'Budget', icon: DollarSign },
  { key: 'resources', label: 'Resources', icon: Layers },
  { key: 'documents', label: 'Documents', icon: Paperclip },
  { key: 'approvals', label: 'Approvals', icon: FileCheck2 },
  { key: 'retrospective', label: 'Retrospective', icon: Sparkles },
];

function formatDateSafe(value, fallback = 'Date TBD') {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toLocaleString();
}

function formatShortDateSafe(value, fallback = 'Recent') {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toLocaleDateString();
}

export function EventDetail() {
  const { clubId, eventId } = useParams();
  const auth = useContext(AuthContext);
  const { addToast } = useToast();
  const attachmentsEnabled = isAttachmentsEnabled();
  const visibleTabs = attachmentsEnabled ? TABS : TABS.filter((tab) => tab.key !== 'documents');

  const [eventData, setEventData] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [approvals, setApprovals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');

  // Modals & action loading locks
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [showRetroModal, setShowRetroModal] = useState(false);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submittingProposal, setSubmittingProposal] = useState(false);
  const [transitioningStatus, setTransitioningStatus] = useState(false);
  const [savingTask, setSavingTask] = useState(false);
  const [savingRetro, setSavingRetro] = useState(false);
  const [togglingTaskId, setTogglingTaskId] = useState(null);

  // Package 7A Registration & Operations state
  const [registrationSummary, setRegistrationSummary] = useState(null);
  const [myRegistration, setMyRegistration] = useState(null);
  const [issuedTicketCode, setIssuedTicketCode] = useState('');
  const [registering, setRegistering] = useState(false);
  const [cancellingReg, setCancellingReg] = useState(false);
  const [issuingTicket, setIssuingTicket] = useState(false);
  const [regActionError, setRegActionError] = useState('');
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState('');
  const [configForm, setConfigForm] = useState({
    enabled: false,
    capacity: '',
    waitlistEnabled: true,
    allowCancellation: true,
    audiencePolicy: 'CLUB_MEMBERS',
    registrationOpensAt: '',
    registrationClosesAt: '',
  });

  const [taskForm, setTaskForm] = useState({
    title: '',
    description: '',
    priority: 'MEDIUM',
    dueDate: '',
    assigneeId: '',
    positionId: '',
    departmentId: '',
  });
  const [clubPositions, setClubPositions] = useState([]);
  const [clubDepartments, setClubDepartments] = useState([]);

  const [retroForm, setRetroForm] = useState({
    actualAttendance: 0,
    actualBudget: 0,
    summary: '',
    whatWentWell: '',
    whatCouldImprove: '',
    sponsorSatisfaction: '',
  });

  const [submissionNotes, setSubmissionNotes] = useState('');

  const containerRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.tab-content-panel'), {
        opacity: [0, 1],
        translateY: [4, 0],
        duration: 250,
        ease: 'easeOutQuad',
      });
    },
    [activeTab, eventData?._id]
  );

  const fetchEventData = useCallback(
    async (signal) => {
      if (!eventId) {
        setLoadError({ status: 404, message: 'No event identifier was specified.' });
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        setLoadError(null);
        const json = await apiClient.get(`/api/v1/events/${eventId}`, { signal });
        const loadedEvent = json?.data?.event || null;
        if (!loadedEvent) {
          setEventData(null);
          setTasks([]);
          setApprovals([]);
          setLoadError({ status: 404, message: 'Event details were missing from the server response.' });
          return;
        }
        setEventData(loadedEvent);
        setTasks(Array.isArray(json?.data?.tasks) ? json.data.tasks : []);
        setApprovals(Array.isArray(json?.data?.approvals) ? json.data.approvals : []);
        setRegistrationSummary(json?.data?.registrationSummary || null);
        setMyRegistration(json?.data?.myRegistration || null);
        setRetroForm({
          actualAttendance:
            loadedEvent.actualAttendance ?? loadedEvent.expectedAttendance ?? 0,
          actualBudget:
            loadedEvent.actualBudget ?? loadedEvent.estimatedBudget ?? 0,
          summary: loadedEvent.retrospective?.summary || '',
          whatWentWell: loadedEvent.retrospective?.whatWentWell || '',
          whatCouldImprove: loadedEvent.retrospective?.whatCouldImprove || '',
          sponsorSatisfaction: loadedEvent.retrospective?.sponsorSatisfaction || '',
        });
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setEventData(null);
        setTasks([]);
        setApprovals([]);
        setLoadError({
          status: err?.status || 0,
          code: err?.code || 'REQUEST_ERROR',
          message: getApiErrorMessage(err, 'Unable to load event workspace.'),
        });
      } finally {
        setLoading(false);
      }
    },
    [eventId]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchEventData(controller.signal);
    return () => controller.abort();
  }, [fetchEventData]);

  const effectiveClubId = eventData?.clubId?._id || eventData?.clubId || clubId;
  const currentUserId = auth?.user?._id;
  const leadId = eventData?.leadOrganizerId?._id || eventData?.leadOrganizerId;
  const isLeadOrganizer = Boolean(currentUserId && leadId && currentUserId === leadId);

  const canSubmitProposal =
    !auth?.user ||
    isLeadOrganizer ||
    Boolean(auth.hasClubCapability?.('events.submit_for_approval', effectiveClubId)) ||
    Boolean(auth.hasClubCapability?.('events.edit', effectiveClubId));

  const canEditEvent =
    !auth?.user ||
    isLeadOrganizer ||
    Boolean(auth.hasClubCapability?.('events.edit', effectiveClubId));

  const isCampusAdmin = auth?.user?.campusRole === 'CAMPUS_ADMIN';
  const facultyCoordinatorId =
    eventData?.clubId?.facultyCoordinatorId?._id || eventData?.clubId?.facultyCoordinatorId;
  const isAssignedFaculty = Boolean(
    currentUserId && facultyCoordinatorId && currentUserId === facultyCoordinatorId
  );

  const canManageOperations =
    !isCampusAdmin &&
    !isAssignedFaculty &&
    (isLeadOrganizer ||
      Boolean(auth?.hasClubCapability?.('events.edit', effectiveClubId)) ||
      Boolean(auth?.hasClubCapability?.('events.manage_attendance', effectiveClubId)));

  const canReadReport = canManageOperations || isCampusAdmin || isAssignedFaculty;

  const canCreateTasks =
    !auth?.user ||
    isLeadOrganizer ||
    Boolean(auth.hasClubCapability?.('tasks.manage', effectiveClubId)) ||
    Boolean(auth.hasClubCapability?.('projects.assign_tasks', effectiveClubId));

  const canToggleTaskStatus = (task) => {
    if (!auth?.user) return true;
    if (
      auth.hasClubCapability?.('tasks.manage', effectiveClubId) ||
      auth.hasClubCapability?.('projects.edit', effectiveClubId)
    ) {
      return true;
    }
    const assigneeId = task?.assigneeId?._id || task?.assigneeId;
    return Boolean(
      currentUserId &&
        assigneeId &&
        currentUserId === assigneeId &&
        auth.hasClubCapability?.('tasks.update_own', effectiveClubId)
    );
  };

  const handleTransitionState = async (newStatus) => {
    if (transitioningStatus) return;
    try {
      setTransitioningStatus(true);
      const json = await apiClient.put(`/api/v1/events/${eventId}`, { status: newStatus });
      addToast(`Lifecycle updated to ${newStatus}`, 'success');
      if (json?.data?.event) {
        setEventData(json.data.event);
      } else {
        await fetchEventData();
      }
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Status transition failed'), 'error');
    } finally {
      setTransitioningStatus(false);
    }
  };

  const handleOpenTaskModal = async () => {
    setShowTaskModal(true);
    if (effectiveClubId && clubPositions.length === 0) {
      try {
        const json = await apiClient.get(`/api/v1/clubs/${effectiveClubId}/structure`);
        setClubPositions((json?.data?.positions || []).filter((p) => p.isActive !== false));
        setClubDepartments((json?.data?.departments || []).filter((d) => d.isActive !== false));
      } catch {
        // Optional position metadata
      }
    }
  };

  const handleAddTask = async (e) => {
    e.preventDefault();
    if (savingTask) return;
    try {
      setSavingTask(true);
      const payload = {
        ...taskForm,
        assigneeId: taskForm.assigneeId || null,
        positionId: taskForm.positionId || null,
        departmentId: taskForm.departmentId || null,
        dueDate: taskForm.dueDate || undefined,
      };
      await apiClient.post(`/api/v1/events/${eventId}/tasks`, payload);
      addToast('Task added successfully', 'success');
      setShowTaskModal(false);
      setTaskForm({
        title: '',
        description: '',
        priority: 'MEDIUM',
        dueDate: '',
        assigneeId: '',
        positionId: '',
        departmentId: '',
      });
      await fetchEventData();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create task'), 'error');
    } finally {
      setSavingTask(false);
    }
  };

  const handleToggleTaskStatus = async (task) => {
    if (togglingTaskId === task._id) return;
    try {
      setTogglingTaskId(task._id);
      const newStatus = task.status === 'DONE' ? 'TODO' : 'DONE';
      await apiClient.put(`/api/v1/tasks/${task._id}`, { status: newStatus });
      setTasks((prev) =>
        prev.map((t) => (t._id === task._id ? { ...t, status: newStatus } : t))
      );
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to update task status'), 'error');
    } finally {
      setTogglingTaskId(null);
    }
  };

  const handleSubmitProposal = async (e) => {
    e.preventDefault();
    if (submittingProposal) return;
    try {
      setSubmittingProposal(true);
      await apiClient.post(`/api/v1/events/${eventId}/submit`, { submissionNotes });
      addToast('Event proposal submitted to faculty coordinator!', 'success');
      setShowSubmitModal(false);
      setSubmissionNotes('');
      await fetchEventData();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Submission failed'), 'error');
    } finally {
      setSubmittingProposal(false);
    }
  };

  const handleSaveRetro = async (e) => {
    e.preventDefault();
    if (savingRetro) return;
    try {
      setSavingRetro(true);
      await apiClient.post(`/api/v1/events/${eventId}/retrospective`, retroForm);
      addToast('Retrospective recorded and event finalized!', 'success');
      setShowRetroModal(false);
      await fetchEventData();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Retrospective save failed'), 'error');
    } finally {
      setSavingRetro(false);
    }
  };

  const toDateTimeLocalInput = (value) => {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleOpenConfigModal = () => {
    const cfg = eventData?.registrationConfig || {};
    setConfigError('');
    setConfigForm({
      enabled: Boolean(cfg.enabled),
      capacity: cfg.capacity === null || cfg.capacity === undefined ? '' : String(cfg.capacity),
      waitlistEnabled: cfg.waitlistEnabled !== undefined ? Boolean(cfg.waitlistEnabled) : true,
      allowCancellation: cfg.allowCancellation !== undefined ? Boolean(cfg.allowCancellation) : true,
      audiencePolicy: cfg.audiencePolicy || 'CLUB_MEMBERS',
      registrationOpensAt: toDateTimeLocalInput(cfg.registrationOpensAt),
      registrationClosesAt: toDateTimeLocalInput(cfg.registrationClosesAt),
    });
    setShowConfigModal(true);
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    if (savingConfig) return;
    setConfigError('');

    const rawCap = String(configForm.capacity ?? '').trim();
    const parsedCap = rawCap === '' ? null : Number(rawCap);
    if (parsedCap !== null && (!Number.isInteger(parsedCap) || parsedCap < 0)) {
      setConfigError('Capacity must be blank (unlimited) or a non-negative whole number.');
      return;
    }

    const opensAtIso = configForm.registrationOpensAt
      ? new Date(configForm.registrationOpensAt).toISOString()
      : null;
    const closesAtIso = configForm.registrationClosesAt
      ? new Date(configForm.registrationClosesAt).toISOString()
      : null;

    if (opensAtIso && closesAtIso && new Date(closesAtIso) <= new Date(opensAtIso)) {
      setConfigError('Registration close timestamp must be after registration open timestamp.');
      return;
    }

    try {
      setSavingConfig(true);
      const json = await apiClient.put(`/api/v1/events/${eventId}/registration-config`, {
        enabled: Boolean(configForm.enabled),
        capacity: parsedCap,
        waitlistEnabled: Boolean(configForm.waitlistEnabled),
        allowCancellation: Boolean(configForm.allowCancellation),
        audiencePolicy: configForm.audiencePolicy,
        registrationOpensAt: opensAtIso,
        registrationClosesAt: closesAtIso,
      });

      const nextCfg = json?.data?.registrationConfig;
      const nextSummary = json?.data?.summary;
      const promotedCount = json?.data?.promotedCount || 0;

      if (nextCfg) {
        setEventData((prev) => (prev ? { ...prev, registrationConfig: nextCfg } : prev));
      }
      if (nextSummary) setRegistrationSummary(nextSummary);

      addToast(
        promotedCount > 0
          ? `Registration settings saved (${promotedCount} waitlisted attendees auto-promoted).`
          : 'Registration settings saved.',
        'success'
      );
      setShowConfigModal(false);
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to save registration settings.');
      setConfigError(msg);
      addToast(msg, 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRegisterForEvent = async () => {
    if (registering) return;
    try {
      setRegistering(true);
      setRegActionError('');
      const json = await apiClient.post(`/api/v1/events/${eventId}/register`, {});
      const reg = json?.data?.registration || null;
      const ticket = json?.data?.ticketCode || '';
      const nextSummary = json?.data?.summary || null;

      setMyRegistration(reg);
      if (ticket) setIssuedTicketCode(ticket);
      if (nextSummary) setRegistrationSummary(nextSummary);

      addToast(
        reg?.status === 'WAITLISTED'
          ? 'Added to event waitlist (FIFO queue).'
          : 'Successfully registered for event!',
        'success'
      );
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Registration could not be completed.');
      setRegActionError(msg);
      addToast(msg, 'error');
    } finally {
      setRegistering(false);
    }
  };

  const handleIssueTicketPass = async () => {
    if (issuingTicket) return;
    try {
      setIssuingTicket(true);
      setRegActionError('');
      const json = await apiClient.post(`/api/v1/events/${eventId}/my-registration/ticket`, {});
      if (json?.data?.ticketCode) {
        setIssuedTicketCode(json.data.ticketCode);
        addToast('Single-use digital check-in code issued.', 'success');
      }
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Could not issue digital check-in pass.');
      setRegActionError(msg);
      addToast(msg, 'error');
    } finally {
      setIssuingTicket(false);
    }
  };

  const handleCancelMyRegistration = async () => {
    if (cancellingReg) return;
    try {
      setCancellingReg(true);
      setRegActionError('');
      const json = await apiClient.post(`/api/v1/events/${eventId}/my-registration/cancel`, {
        reason: 'Attendee self-service cancellation',
      });
      setMyRegistration(json?.data?.registration || null);
      setIssuedTicketCode('');
      if (json?.data?.summary) setRegistrationSummary(json.data.summary);
      addToast('Your registration has been cancelled.', 'success');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Unable to cancel registration.');
      setRegActionError(msg);
      addToast(msg, 'error');
    } finally {
      setCancellingReg(false);
    }
  };

  if (loading && !eventData) {
    return (
      <div className="text-center py-12 text-xs text-charcoal-500 font-medium">
        Loading event workspace…
      </div>
    );
  }

  if (loadError && !eventData) {
    const eventsPath = clubId ? `/clubs/${clubId}/events` : '/my-work';
    const isAuthError = loadError.status === 401;
    const isForbidden = loadError.status === 403;
    const isNotFound = loadError.status === 404;

    return (
      <Card role="alert" className="max-w-lg mx-auto my-8 p-6 text-center space-y-4">
        <div className="w-11 h-11 rounded-full bg-subtle border border-border flex items-center justify-center mx-auto text-charcoal-700">
          {isForbidden || isAuthError ? (
            <Lock className="w-5 h-5 text-amberGold-700" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-red-600" />
          )}
        </div>
        <div className="space-y-1.5">
          <h3 className="font-heading text-base font-bold text-ink">
            {isAuthError
              ? 'Session Required'
              : isForbidden
              ? 'Access Restricted'
              : isNotFound
              ? 'Event Not Found'
              : 'Unable to Load Event'}
          </h3>
          <p className="text-xs text-mutedSlate leading-relaxed">{loadError.message}</p>
        </div>
        <div className="flex items-center justify-center gap-2 pt-1">
          {isAuthError ? (
            <Link to="/login">
              <Button size="sm">Sign In</Button>
            </Link>
          ) : (
            <>
              <Button size="sm" onClick={() => fetchEventData()}>
                <RotateCcw className="w-3.5 h-3.5" /> Try Again
              </Button>
              <Link to={eventsPath}>
                <Button size="sm" variant="outline">
                  Back to Events
                </Button>
              </Link>
            </>
          )}
        </div>
      </Card>
    );
  }

  if (!eventData) {
    return (
      <Card className="max-w-lg mx-auto my-8 p-6 text-center space-y-3">
        <h3 className="font-heading text-base font-bold text-ink">Event Not Found</h3>
        <p className="text-xs text-mutedSlate">This event record is unavailable or has been removed.</p>
        <Link to={clubId ? `/clubs/${clubId}/events` : '/my-work'}>
          <Button size="sm" variant="outline">
            Return to Events
          </Button>
        </Link>
      </Card>
    );
  }

  const normalizedStatus = eventData.status || 'DRAFT';
  const foundStageIndex = LIFECYCLE_STAGES.indexOf(normalizedStatus);
  const currentStageIndex = foundStageIndex >= 0 ? foundStageIndex : 0;

  return (
    <div ref={containerRef} className="space-y-6">
      <PageHeader
        title={eventData.title || 'Untitled Event'}
        subtitle={`${eventData.eventType || 'OTHER'} · Organized by ${
          eventData.clubId?.name || 'Organization'
        }`}
        badge={<Badge variant="default">{normalizedStatus}</Badge>}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {canManageOperations && normalizedStatus !== 'ARCHIVED' && (
              <Button size="sm" variant="outline" onClick={handleOpenConfigModal}>
                <Settings className="w-3.5 h-3.5" /> Registration Settings
              </Button>
            )}
            {normalizedStatus === 'DRAFT' && canSubmitProposal && (
              <Button size="sm" onClick={() => setShowSubmitModal(true)}>
                <Send className="w-3.5 h-3.5" /> Submit Proposal
              </Button>
            )}
            {normalizedStatus === 'APPROVED' && canEditEvent && (
              <Button
                size="sm"
                disabled={transitioningStatus}
                onClick={() => handleTransitionState('PLANNING')}
              >
                {transitioningStatus ? 'Updating…' : 'Begin Planning'}
              </Button>
            )}
            {normalizedStatus === 'PLANNING' && canEditEvent && (
              <Button
                size="sm"
                disabled={transitioningStatus}
                onClick={() => handleTransitionState('IN_PROGRESS')}
              >
                {transitioningStatus ? 'Updating…' : 'Mark In Progress'}
              </Button>
            )}
            {normalizedStatus === 'IN_PROGRESS' && canEditEvent && (
              <Button size="sm" onClick={() => setShowRetroModal(true)}>
                Complete Event
              </Button>
            )}
            {normalizedStatus === 'COMPLETED' && canEditEvent && (
              <Button size="sm" variant="outline" onClick={() => setShowRetroModal(true)}>
                Edit Post-Mortem
              </Button>
            )}
          </div>
        }
      />

      {/* 7-Stage Lifecycle Stepper */}
      <Card className="p-4 bg-surface border-border">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-charcoal-700">Event Lifecycle Progression</span>
          <span className="text-[11px] text-charcoal-400 font-medium">
            Stage {currentStageIndex + 1} of {LIFECYCLE_STAGES.length}
          </span>
        </div>
        <div className="flex items-center justify-between relative overflow-x-auto gap-2">
          {LIFECYCLE_STAGES.map((stage, idx) => {
            const isCompleted = idx < currentStageIndex;
            const isCurrent = idx === currentStageIndex;
            return (
              <div key={stage} className="flex-1 min-w-[85px] text-center">
                <div
                  className={`w-full h-1.5 rounded-full mb-1.5 transition-colors ${
                    isCompleted
                      ? 'bg-forest-700'
                      : isCurrent
                      ? 'bg-amberGold-500'
                      : 'bg-muted'
                  }`}
                />
                <span
                  className={`text-[10px] font-medium block ${
                    isCurrent
                      ? 'text-forest-900 font-bold'
                      : isCompleted
                      ? 'text-charcoal-700'
                      : 'text-charcoal-400'
                  }`}
                >
                  {stage}
                </span>
              </div>
            );
          })}
        </div>
      </Card>

      {/* 7 Interactive Cockpit Tabs */}
      <div className="flex items-center gap-1 border-b border-border pb-1 overflow-x-auto text-xs font-medium">
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-t-lg transition-colors whitespace-nowrap border-b-2 ${
                isActive
                  ? 'border-forest-700 text-forest-900 bg-forest-50/50 font-bold'
                  : 'border-transparent text-charcoal-600 hover:text-charcoal-900 hover:bg-subtle/50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.key === 'tasks' && (
                <span className="text-[10px] bg-subtle px-1.5 py-0.2 rounded font-mono">
                  {tasks.length}
                </span>
              )}
              {tab.key === 'approvals' && approvals.length > 0 && (
                <span className="text-[10px] bg-amberGold-100 text-amberGold-800 px-1.5 py-0.2 rounded font-mono">
                  {approvals.length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content Panels */}
      <div className="tab-content-panel">
        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card className="lg:col-span-2 space-y-4">
              <CardHeader title="Event Summary & Scope" />
              <p className="text-xs text-charcoal-700 leading-relaxed whitespace-pre-wrap">
                {eventData.description || 'No detailed scope recorded for this event.'}
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-border">
                <div className="p-3 rounded bg-subtle">
                  <span className="text-[11px] text-charcoal-500 block">Category</span>
                  <span className="font-bold text-charcoal-900 text-xs mt-0.5 block">
                    {eventData.eventType || 'OTHER'}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle">
                  <span className="text-[11px] text-charcoal-500 block">Expected Size</span>
                  <span className="font-bold text-charcoal-900 text-xs mt-0.5 block">
                    {eventData.expectedAttendance ?? 0} Students
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle">
                  <span className="text-[11px] text-charcoal-500 block">Budget Target</span>
                  <span className="font-bold text-charcoal-900 text-xs mt-0.5 block">
                    ${eventData.estimatedBudget ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle">
                  <span className="text-[11px] text-charcoal-500 block">Lead Coordinator</span>
                  <span className="font-bold text-forest-800 text-xs mt-0.5 block truncate">
                    {eventData.leadOrganizerId?.fullName || 'Lead'}
                  </span>
                </div>
              </div>
            </Card>

            <Card className="space-y-3 text-xs">
              <CardHeader title="Logistics & Venue" />
              <div className="space-y-2.5">
                <div className="flex justify-between items-center py-1.5 border-b border-border">
                  <span className="text-charcoal-500 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-forest-700" /> Start Date
                  </span>
                  <span className="font-semibold text-charcoal-900">
                    {formatDateSafe(eventData.startDate)}
                  </span>
                </div>

                <div className="flex justify-between items-center py-1.5 border-b border-border">
                  <span className="text-charcoal-500 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-charcoal-400" /> End Date
                  </span>
                  <span className="font-semibold text-charcoal-900">
                    {eventData.endDate ? formatDateSafe(eventData.endDate, 'Single Day') : 'Single Day'}
                  </span>
                </div>

                <div className="flex justify-between items-center py-1.5 border-b border-border">
                  <span className="text-charcoal-500 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-charcoal-400" /> Venue Space
                  </span>
                  <span className="font-semibold text-charcoal-900">
                    {eventData.venueName || 'Campus Venue TBD'}
                  </span>
                </div>
                {eventData.projectId?.title && (
                  <div className="flex justify-between items-center py-1.5 border-b border-border">
                    <span className="text-charcoal-500 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-forest-700" /> Parent Project
                    </span>
                    <Link
                      to={`/clubs/${effectiveClubId}/projects/${eventData.projectId._id}`}
                      className="font-semibold text-forest-800 hover:underline"
                    >
                      {eventData.projectId.title}
                    </Link>
                  </div>
                )}
              </div>
            </Card>

            {/* Registration & RSVP Card */}
            <Card className="lg:col-span-3 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Ticket className="w-4 h-4 text-forest-700" />
                  <h3 className="font-heading text-sm font-bold text-charcoal-900">
                    Event Registration & Attendee Pass
                  </h3>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <Badge
                    variant={
                      eventData.registrationConfig?.enabled &&
                      ['APPROVED', 'PLANNING', 'IN_PROGRESS'].includes(normalizedStatus)
                        ? 'approved'
                        : 'archived'
                    }
                    size="sm"
                  >
                    {normalizedStatus === 'ARCHIVED'
                      ? 'Event Cancelled'
                      : eventData.registrationConfig?.enabled
                      ? ['APPROVED', 'PLANNING', 'IN_PROGRESS'].includes(normalizedStatus)
                        ? registrationSummary?.remainingCapacity === 0
                          ? registrationSummary?.waitlistEnabled
                            ? 'Waitlist Open'
                            : 'Full'
                          : 'Registration Open'
                        : 'Awaiting Event Approval'
                      : 'Registration Not Enabled'}
                  </Badge>
                  <Badge variant="default" size="sm">
                    Audience: {eventData.registrationConfig?.audiencePolicy || 'CLUB_MEMBERS'}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-[11px] text-charcoal-500 block">Seats Taken</span>
                  <span className="font-bold text-charcoal-900 mt-0.5 block">
                    {registrationSummary?.eligibleConfirmedCount ?? 0}
                    {registrationSummary?.capacity !== null &&
                    registrationSummary?.capacity !== undefined
                      ? ` / ${registrationSummary.capacity}`
                      : ' (Unlimited)'}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-[11px] text-charcoal-500 block">Remaining Capacity</span>
                  <span className="font-bold text-charcoal-900 mt-0.5 block">
                    {registrationSummary?.remainingCapacity === null ||
                    registrationSummary?.remainingCapacity === undefined
                      ? 'Unlimited'
                      : registrationSummary.remainingCapacity}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-[11px] text-charcoal-500 block">Waitlisted</span>
                  <span className="font-bold text-amberGold-900 mt-0.5 block">
                    {registrationSummary?.waitlistedCount ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-[11px] text-charcoal-500 block">Registration Deadline</span>
                  <span className="font-semibold text-charcoal-900 mt-0.5 block">
                    {eventData.registrationConfig?.registrationClosesAt
                      ? formatDateSafe(eventData.registrationConfig.registrationClosesAt)
                      : 'Until Event Start'}
                  </span>
                </div>
              </div>

              {regActionError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  <span>{regActionError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border text-xs">
                {myRegistration && myRegistration.status !== 'CANCELLED' ? (
                  <div className="flex flex-wrap items-center justify-between w-full gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-forest-700" />
                        <span className="font-bold text-charcoal-900">
                          Your Status: {myRegistration.status}
                        </span>
                        {myRegistration.promotedFromWaitlist && (
                          <Badge variant="planning" size="sm">
                            Promoted from Waitlist
                          </Badge>
                        )}
                      </div>
                      {issuedTicketCode && myRegistration.status === 'CONFIRMED' && (
                        <div className="flex items-center gap-2 bg-forest-50 border border-forest-200 rounded px-2.5 py-1.5 text-[11px]">
                          <span className="font-semibold text-forest-900">Check-In Code:</span>
                          <code className="font-mono font-bold text-forest-900 select-all">
                            {issuedTicketCode}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText?.(issuedTicketCode);
                              addToast('Check-in code copied.', 'success');
                            }}
                            className="text-forest-700 hover:text-forest-900"
                            title="Copy code"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {myRegistration.status === 'CONFIRMED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={issuingTicket}
                          onClick={handleIssueTicketPass}
                        >
                          <Ticket className="w-3.5 h-3.5" />
                          {issuingTicket
                            ? 'Generating…'
                            : issuedTicketCode
                            ? 'Rotate Pass Code'
                            : 'Get Check-In Code'}
                        </Button>
                      )}
                      {(myRegistration.status === 'CONFIRMED' ||
                        myRegistration.status === 'WAITLISTED') &&
                        eventData.registrationConfig?.allowCancellation !== false && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={cancellingReg}
                            onClick={handleCancelMyRegistration}
                          >
                            {cancellingReg ? 'Cancelling…' : 'Cancel Registration'}
                          </Button>
                        )}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between w-full gap-3">
                    <span className="text-charcoal-600">
                      {eventData.registrationConfig?.enabled
                        ? ['APPROVED', 'PLANNING', 'IN_PROGRESS'].includes(normalizedStatus)
                          ? 'Reserve your seat to receive an instant digital pass or FIFO waitlist spot.'
                          : 'Registration will open once the organizer publishes an approved event.'
                        : 'Organizer has not enabled attendee registration for this event yet.'}
                    </span>

                    {eventData.registrationConfig?.enabled &&
                      ['APPROVED', 'PLANNING', 'IN_PROGRESS'].includes(normalizedStatus) && (
                        <Button
                          size="sm"
                          disabled={registering}
                          onClick={handleRegisterForEvent}
                        >
                          <Ticket className="w-3.5 h-3.5" />
                          {registering
                            ? 'Submitting RSVP…'
                            : registrationSummary?.remainingCapacity === 0 &&
                              registrationSummary?.waitlistEnabled
                            ? 'Join Waitlist'
                            : 'Register for Event'}
                        </Button>
                      )}
                  </div>
                )}
              </div>
            </Card>
          </div>
        )}

        {/* TAB 2: TASKS */}
        {activeTab === 'tasks' && (
          <Card>
            <CardHeader
              title={`Execution Tasks (${tasks.length})`}
              subtitle="Delegate committee tasks, manage priorities, and track readiness"
              action={
                canCreateTasks && (
                  <Button size="sm" onClick={handleOpenTaskModal}>
                    <Plus className="w-3.5 h-3.5" /> Add Task
                  </Button>
                )
              }
            />

            {tasks.length === 0 ? (
              <div className="text-center py-12 text-xs text-charcoal-400">
                No tasks logged for this event. Click “Add Task” to begin delegating.
              </div>
            ) : (
              <div className="space-y-2.5">
                {tasks.map((task) => {
                  const toggleAllowed = canToggleTaskStatus(task);
                  return (
                    <div
                      key={task._id}
                      className="p-3 rounded-lg border border-border bg-surface hover:bg-subtle/50 transition-colors flex items-center justify-between gap-4 text-xs"
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={task.status === 'DONE'}
                          disabled={!toggleAllowed || togglingTaskId === task._id}
                          onChange={() => handleToggleTaskStatus(task)}
                          className="w-4 h-4 rounded border-border text-forest-700 focus:ring-forest-700 cursor-pointer disabled:opacity-50"
                        />
                        <div>
                          <span
                            className={`font-semibold block ${
                              task.status === 'DONE'
                                ? 'line-through text-charcoal-400'
                                : 'text-charcoal-900'
                            }`}
                          >
                            {task.title || 'Untitled Task'}
                          </span>
                          {task.description && (
                            <span className="text-[11px] text-charcoal-500 block">
                              {task.description}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-shrink-0">
                        {task.positionId?.name && (
                          <Badge variant="planning" size="sm">
                            {task.positionId.name}
                          </Badge>
                        )}
                        <Badge
                          variant={
                            task.priority === 'URGENT'
                              ? 'urgent'
                              : task.priority === 'HIGH'
                              ? 'high'
                              : 'medium'
                          }
                          size="sm"
                        >
                          {task.priority || 'MEDIUM'}
                        </Badge>
                        <Badge variant={task.status === 'DONE' ? 'approved' : 'default'} size="sm">
                          {task.status || 'TODO'}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}

        {/* TAB 3: ATTENDEES & EVENT OPERATIONS */}
        {activeTab === 'attendees' && (
          <EventOperationsTab
            eventId={eventId}
            eventData={eventData}
            initialSummary={registrationSummary}
            canManageOperations={canManageOperations}
            canReadReport={canReadReport}
            addToast={addToast}
            onSummaryChange={setRegistrationSummary}
            onOpenConfigModal={handleOpenConfigModal}
          />
        )}

        {/* TAB 4: BUDGET */}
        {activeTab === 'budget' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card className="space-y-4">
              <CardHeader title="Budget Allocation" subtitle="Financial planning and actual expenditures" />
              <div className="space-y-3 text-xs">
                <div className="flex justify-between items-center py-2 border-b border-border">
                  <span className="text-charcoal-600">Estimated Project Budget</span>
                  <span className="font-bold text-charcoal-900">${eventData.estimatedBudget || 0}</span>
                </div>
                <div className="flex justify-between items-center py-2 border-b border-border">
                  <span className="text-charcoal-600">Actual Recorded Expenses</span>
                  <span className="font-bold text-forest-800">${eventData.actualBudget || 0}</span>
                </div>
                <div className="flex justify-between items-center py-2 border-b border-border">
                  <span className="text-charcoal-600">Variance Balance</span>
                  <span className="font-bold text-charcoal-900">
                    ${(eventData.estimatedBudget || 0) - (eventData.actualBudget || 0)}
                  </span>
                </div>
              </div>
            </Card>

            <Card className="space-y-3 text-xs">
              <CardHeader title="Procurement Guidelines" subtitle="University reimbursement standards" />
              <div className="p-3 rounded bg-subtle border border-border text-charcoal-600 space-y-1.5 leading-relaxed">
                <p>• All itemized receipts must be retained and uploaded for faculty approval.</p>
                <p>• Department funding covers venue equipment, audio-visual kits, and speaker travel.</p>
                <p>• Refreshment expenses require pre-cleared purchase order requisitions.</p>
              </div>
            </Card>
          </div>
        )}

        {/* TAB 5: RESOURCES */}
        {activeTab === 'resources' && (
          <Card className="space-y-4">
            <CardHeader
              title="Campus Facilities & Equipment Resources"
              subtitle="Permits, venue holds, and equipment requirements"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div className="p-3.5 rounded-xl border border-border bg-surface space-y-1.5">
                <span className="font-bold text-ink block">Facility Space</span>
                <span className="text-mutedSlate block">{eventData.venueName || 'Venue TBD'}</span>
                <Badge
                  variant={
                    eventData.venueName
                      ? normalizedStatus === 'APPROVED' || normalizedStatus === 'COMPLETED'
                        ? 'approved'
                        : 'planning'
                      : 'default'
                  }
                  size="sm"
                >
                  {eventData.venueName
                    ? normalizedStatus === 'APPROVED' || normalizedStatus === 'COMPLETED'
                      ? 'Hold Verified'
                      : 'Hold Requested'
                    : 'Unassigned'}
                </Badge>
              </div>

              <div className="p-3.5 rounded-xl border border-border bg-surface space-y-1.5">
                <span className="font-bold text-ink block">Audio-Visual Logistics</span>
                <span className="text-mutedSlate block">
                  {normalizedStatus === 'DRAFT' || normalizedStatus === 'PROPOSED'
                    ? 'Configured during Planning stage'
                    : 'Standard campus AV equipment requested'}
                </span>
                <Badge
                  variant={normalizedStatus === 'DRAFT' || normalizedStatus === 'PROPOSED' ? 'default' : 'planning'}
                  size="sm"
                >
                  {normalizedStatus === 'DRAFT' || normalizedStatus === 'PROPOSED' ? 'Pending Stage' : 'Scheduled'}
                </Badge>
              </div>

              <div className="p-3.5 rounded-xl border border-border bg-surface space-y-1.5">
                <span className="font-bold text-ink block">Security & Campus Access</span>
                <span className="text-mutedSlate block">
                  {normalizedStatus === 'APPROVED' || normalizedStatus === 'COMPLETED'
                    ? 'Security dispatch notified'
                    : 'Notified upon proposal approval'}
                </span>
                <Badge
                  variant={normalizedStatus === 'APPROVED' || normalizedStatus === 'COMPLETED' ? 'approved' : 'default'}
                  size="sm"
                >
                  {normalizedStatus === 'APPROVED' || normalizedStatus === 'COMPLETED' ? 'Permit Active' : 'Hold'}
                </Badge>
              </div>
            </div>
          </Card>
        )}

        {/* TAB 6: DOCUMENTS */}
        {attachmentsEnabled && activeTab === 'documents' && (
          <AttachmentManager
            clubId={effectiveClubId}
            parentType="EVENT"
            parentId={eventId}
            canUpload={canEditEvent}
            canDelete={canEditEvent}
            title="Event Supporting Documents"
          />
        )}

        {/* TAB 7: APPROVALS */}
        {activeTab === 'approvals' && (
          <div className="space-y-4">
            <Card>
              <CardHeader
                title="Faculty Coordinator Approvals"
                subtitle="Formal compliance decisions, advisor feedback, and audit history"
              />

              {approvals.length === 0 ? (
                <div className="text-center py-8 text-xs text-charcoal-400">
                  No approval records found. Submit proposal to initiate faculty review.
                </div>
              ) : (
                <div className="space-y-3">
                  {approvals.map((app) => (
                    <div
                      key={app._id}
                      className="p-3.5 rounded border border-border bg-surface text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-charcoal-900">
                            {app.reviewerId?.fullName || 'Faculty Coordinator'}
                          </span>
                          <Badge
                            variant={app.decision === 'APPROVED' ? 'approved' : 'proposed'}
                            size="sm"
                          >
                            {app.decision || 'PENDING'}
                          </Badge>
                        </div>
                        <span className="text-[11px] text-charcoal-400">
                          {formatShortDateSafe(app.createdAt)}
                        </span>
                      </div>

                      {app.comments && (
                        <p className="text-charcoal-700 bg-subtle p-2.5 rounded border border-border leading-relaxed">
                          "{app.comments}"
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        )}

        {/* TAB 7: RETROSPECTIVE */}
        {activeTab === 'retrospective' && (
          <Card className="space-y-4">
            <CardHeader
              title="Post-Event Retrospective & Historical Continuity"
              subtitle="Lessons learned and institutional memory preserved for future student leadership"
              action={
                canEditEvent && (
                  <Button size="sm" variant="outline" onClick={() => setShowRetroModal(true)}>
                    Edit Post-Mortem
                  </Button>
                )
              }
            />

            {eventData.retrospective?.summary || eventData.retrospective?.whatWentWell ? (
              <div className="space-y-4 text-xs">
                {eventData.retrospective.summary && (
                  <div>
                    <span className="font-bold text-charcoal-900 block mb-1">Executive Summary</span>
                    <p className="text-charcoal-700 leading-relaxed bg-subtle p-3 rounded border border-border">
                      {eventData.retrospective.summary}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3 rounded bg-forest-50/50 border border-forest-100">
                    <span className="font-bold text-forest-900 block mb-1">What Went Well</span>
                    <p className="text-charcoal-700 leading-relaxed">
                      {eventData.retrospective.whatWentWell || 'None recorded.'}
                    </p>
                  </div>

                  <div className="p-3 rounded bg-amberGold-50/50 border border-amberGold-100">
                    <span className="font-bold text-amberGold-900 block mb-1">What Could Improve</span>
                    <p className="text-charcoal-700 leading-relaxed">
                      {eventData.retrospective.whatCouldImprove || 'None recorded.'}
                    </p>
                  </div>
                </div>

                {eventData.retrospective.sponsorSatisfaction && (
                  <div>
                    <span className="font-bold text-charcoal-900 block mb-1">
                      Sponsor & Partner Feedback
                    </span>
                    <p className="text-charcoal-700 leading-relaxed bg-subtle p-3 rounded border border-border">
                      {eventData.retrospective.sponsorSatisfaction}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-10 text-xs text-charcoal-400 space-y-2">
                <p>No retrospective logged yet. Complete the event and record post-mortem notes.</p>
                {canEditEvent && (
                  <Button size="sm" onClick={() => setShowRetroModal(true)}>
                    Record Post-Mortem
                  </Button>
                )}
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Add Task Modal */}
      <Modal isOpen={showTaskModal} onClose={() => setShowTaskModal(false)} title="Add Execution Task">
        <form onSubmit={handleAddTask} className="space-y-4">
          <Input
            label="Task Title"
            value={taskForm.title}
            onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
            placeholder="e.g. Confirm audio-visual projector setup"
            required
          />
          <Textarea
            label="Task Description"
            value={taskForm.description}
            onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
            placeholder="Detailed instructions or venue contacts"
            rows={3}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Priority"
              value={taskForm.priority}
              onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}
              options={[
                { label: 'Low', value: 'LOW' },
                { label: 'Medium', value: 'MEDIUM' },
                { label: 'High', value: 'HIGH' },
                { label: 'Urgent', value: 'URGENT' },
              ]}
            />
            <Input
              label="Due Date"
              type="date"
              value={taskForm.dueDate}
              onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })}
            />
          </div>
          {(clubPositions.length > 0 || clubDepartments.length > 0) && (
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Responsible Position"
                value={taskForm.positionId}
                onChange={(e) => setTaskForm({ ...taskForm, positionId: e.target.value })}
                options={[
                  { label: 'None (Manual handover)', value: '' },
                  ...clubPositions.map((p) => ({ label: p.name, value: p._id })),
                ]}
              />
              <Select
                label="Department"
                value={taskForm.departmentId}
                onChange={(e) => setTaskForm({ ...taskForm, departmentId: e.target.value })}
                options={[
                  { label: 'Org-wide', value: '' },
                  ...clubDepartments.map((d) => ({ label: d.name, value: d._id })),
                ]}
              />
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowTaskModal(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={savingTask}>
              {savingTask ? 'Creating…' : 'Create Task'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Submit Proposal Modal */}
      <Modal
        isOpen={showSubmitModal}
        onClose={() => !submittingProposal && setShowSubmitModal(false)}
        title="Submit Proposal to Advisor"
      >
        <form onSubmit={handleSubmitProposal} className="space-y-4">
          <p className="text-xs text-charcoal-600 leading-relaxed">
            Submitting this event proposal will lock changes and send a review notification to the assigned
            campus faculty coordinator.
          </p>
          <Textarea
            label="Submission Remarks"
            value={submissionNotes}
            onChange={(e) => setSubmissionNotes(e.target.value)}
            placeholder="Document any special safety requirements or co-sponsor requests..."
            rows={4}
          />
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={submittingProposal}
              onClick={() => setShowSubmitModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submittingProposal}>
              {submittingProposal ? 'Submitting…' : 'Submit Proposal'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Retrospective Modal */}
      <Modal
        isOpen={showRetroModal}
        onClose={() => !savingRetro && setShowRetroModal(false)}
        title="Record Event Retrospective"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveRetro} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Actual Attendance"
              type="number"
              value={retroForm.actualAttendance}
              onChange={(e) =>
                setRetroForm({ ...retroForm, actualAttendance: parseInt(e.target.value, 10) || 0 })
              }
              required
            />
            <Input
              label="Actual Expenditure ($)"
              type="number"
              value={retroForm.actualBudget}
              onChange={(e) =>
                setRetroForm({ ...retroForm, actualBudget: parseFloat(e.target.value) || 0 })
              }
              required
            />
          </div>

          <Textarea
            label="Executive Summary"
            value={retroForm.summary}
            onChange={(e) => setRetroForm({ ...retroForm, summary: e.target.value })}
            placeholder="High-level recap of the event milestone..."
            rows={2}
          />

          <Textarea
            label="What Went Well (Best Practices)"
            value={retroForm.whatWentWell}
            onChange={(e) => setRetroForm({ ...retroForm, whatWentWell: e.target.value })}
            placeholder="Key successes to repeat next year..."
            rows={3}
            required
          />

          <Textarea
            label="What Could Improve (Lessons Learned)"
            value={retroForm.whatCouldImprove}
            onChange={(e) => setRetroForm({ ...retroForm, whatCouldImprove: e.target.value })}
            placeholder="Pitfalls, venue delays, or communication gaps to prevent..."
            rows={3}
            required
          />

          <Textarea
            label="Sponsor & Partner Feedback"
            value={retroForm.sponsorSatisfaction}
            onChange={(e) => setRetroForm({ ...retroForm, sponsorSatisfaction: e.target.value })}
            placeholder="Feedback from external keynotes, sponsors, or catering partners..."
            rows={2}
          />

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={savingRetro}
              onClick={() => setShowRetroModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={savingRetro}>
              {savingRetro ? 'Saving…' : 'Finalize Retrospective'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Registration Settings Modal */}
      <Modal
        isOpen={showConfigModal}
        onClose={() => !savingConfig && setShowConfigModal(false)}
        title="Configure Event Registration & Capacity"
      >
        <form onSubmit={handleSaveConfig} className="space-y-4 text-xs">
          {configError && (
            <div
              role="alert"
              className="rounded border border-red-200 bg-red-50 px-3 py-2 text-red-700"
            >
              {configError}
            </div>
          )}

          <label className="flex items-center gap-2 font-semibold text-charcoal-900 cursor-pointer">
            <input
              type="checkbox"
              checked={configForm.enabled}
              onChange={(e) => setConfigForm({ ...configForm, enabled: e.target.checked })}
              className="rounded border-border text-forest-700"
            />
            <span>Enable event registration & RSVPs</span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Seat Capacity (blank = unlimited)"
              type="number"
              min="0"
              value={configForm.capacity}
              onChange={(e) => setConfigForm({ ...configForm, capacity: e.target.value })}
              placeholder="Unlimited"
            />
            <Select
              label="Eligible Audience Policy"
              value={configForm.audiencePolicy}
              onChange={(e) => setConfigForm({ ...configForm, audiencePolicy: e.target.value })}
              options={[
                { label: 'Organization Members Only', value: 'CLUB_MEMBERS' },
                { label: 'All Campus Members', value: 'CAMPUS_MEMBERS' },
                { label: 'Public / Open Campus', value: 'PUBLIC' },
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Registration Opens At (Optional)"
              type="datetime-local"
              value={configForm.registrationOpensAt}
              onChange={(e) =>
                setConfigForm({ ...configForm, registrationOpensAt: e.target.value })
              }
            />
            <Input
              label="Registration Closes At (Optional)"
              type="datetime-local"
              value={configForm.registrationClosesAt}
              onChange={(e) =>
                setConfigForm({ ...configForm, registrationClosesAt: e.target.value })
              }
            />
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-charcoal-800 cursor-pointer">
              <input
                type="checkbox"
                checked={configForm.waitlistEnabled}
                onChange={(e) =>
                  setConfigForm({ ...configForm, waitlistEnabled: e.target.checked })
                }
                className="rounded border-border text-forest-700"
              />
              <span>Enable FIFO waitlist automatically when capacity is full</span>
            </label>

            <label className="flex items-center gap-2 text-charcoal-800 cursor-pointer">
              <input
                type="checkbox"
                checked={configForm.allowCancellation}
                onChange={(e) =>
                  setConfigForm({ ...configForm, allowCancellation: e.target.checked })
                }
                className="rounded border-border text-forest-700"
              />
              <span>Allow attendees to cancel their own registration</span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={savingConfig}
              onClick={() => setShowConfigModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={savingConfig}>
              {savingConfig ? 'Saving Settings…' : 'Save Registration Settings'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
