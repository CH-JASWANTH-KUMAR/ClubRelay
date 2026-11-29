import React, { useState, useEffect, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card, CardHeader } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PageHeader } from '../components/layout/PageHeader';
import {
  Flag,
  CheckSquare,
  Calendar,
  FileText,
  Plus,
  AlertTriangle,
  Link2,
  Unlink,
  ArrowLeft,
  Archive,
} from 'lucide-react';

function badgeVariantForStatus(status) {
  switch (status) {
    case 'ACTIVE':
    case 'COMPLETED':
    case 'DONE':
      return 'approved';
    case 'PLANNED':
    case 'IN_PROGRESS':
    case 'REVIEW':
      return 'planning';
    case 'ON_HOLD':
    case 'BLOCKED':
    case 'CANCELLED':
      return 'urgent';
    default:
      return 'default';
  }
}

export function ProjectDetail() {
  const { clubId, projectId } = useParams();
  const { user, hasClubCapability } = useAuth();
  const { addToast } = useToast();

  const isCampusAdmin = user?.campusRole === 'CAMPUS_ADMIN';
  const canEditProject = !isCampusAdmin && hasClubCapability?.('projects.edit', clubId);
  const canManageTasks =
    !isCampusAdmin &&
    (hasClubCapability?.('projects.manage_tasks', clubId) ||
      hasClubCapability?.('projects.assign_tasks', clubId) ||
      hasClubCapability?.('projects.edit', clubId) ||
      hasClubCapability?.('tasks.manage', clubId));
  const canLinkEvents =
    !isCampusAdmin &&
    hasClubCapability?.('projects.edit', clubId) &&
    hasClubCapability?.('events.edit', clubId);

  const [project, setProject] = useState(null);
  const [milestones, setMilestones] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [linkedEvents, setLinkedEvents] = useState([]);
  const [linkedMeetings, setLinkedMeetings] = useState([]);
  const [linkedDecisions, setLinkedDecisions] = useState([]);

  const [members, setMembers] = useState([]);
  const [positions, setPositions] = useState([]);
  const [clubEvents, setClubEvents] = useState([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeTab, setActiveTab] = useState('milestones');

  const [transitioning, setTransitioning] = useState(false);
  const [showCompletePrompt, setShowCompletePrompt] = useState(false);
  const [incompleteMilestonesList, setIncompleteMilestonesList] = useState([]);
  const [closureNotes, setClosureNotes] = useState('');

  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);

  // Add Milestone modal
  const [showMilestoneModal, setShowMilestoneModal] = useState(false);
  const [savingMilestone, setSavingMilestone] = useState(false);
  const [milestoneForm, setMilestoneForm] = useState({
    title: '',
    description: '',
    dueDate: '',
    ownerId: '',
    ownerPositionId: '',
  });

  // Add Task modal
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [savingTask, setSavingTask] = useState(false);
  const [taskForm, setTaskForm] = useState({
    title: '',
    description: '',
    priority: 'MEDIUM',
    dueDate: '',
    milestoneId: '',
    assigneeId: '',
    positionId: '',
  });

  // Link Event modal
  const [showLinkEventModal, setShowLinkEventModal] = useState(false);
  const [selectedEventIdToLink, setSelectedEventIdToLink] = useState('');
  const [linkingEvent, setLinkingEvent] = useState(false);

  const fetchDetail = useCallback(
    async (signal) => {
      try {
        setLoading(true);
        setLoadError('');
        const json = await apiClient.get(`/api/v1/clubs/${clubId}/projects/${projectId}`, {
          signal,
        });
        setProject(json?.data?.project || null);
        setMilestones(json?.data?.milestones || []);
        setTasks(json?.data?.tasks || []);
        setLinkedEvents(json?.data?.linkedEvents || []);
        setLinkedMeetings(json?.data?.linkedMeetings || []);
        setLinkedDecisions(json?.data?.linkedDecisions || []);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setLoadError(getApiErrorMessage(err, 'Unable to load project workspace.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, projectId]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDetail(controller.signal);
    return () => controller.abort();
  }, [fetchDetail]);

  const loadWorkspaceOptions = async () => {
    try {
      const [clubJson, membersJson, eventsJson] = await Promise.all([
        apiClient.get(`/api/v1/clubs/${clubId}`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/members?limit=100&status=ACTIVE`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/events?limit=50`).catch(() => null),
      ]);
      if (clubJson?.data?.positions) setPositions(clubJson.data.positions);
      if (membersJson?.data?.members) setMembers(membersJson.data.members);
      if (eventsJson?.data?.events) setClubEvents(eventsJson.data.events);
    } catch {
      // ignore non-critical option fetches
    }
  };

  const handleTransition = async (targetStatus, { forceClose = false, notes = '' } = {}) => {
    if (transitioning) return;
    try {
      setTransitioning(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/projects/${projectId}/status`, {
        status: targetStatus,
        ...(forceClose ? { forceCloseWithIncompleteMilestones: true, closureNotes: notes } : {}),
      });
      addToast(`Project moved to ${targetStatus}.`, 'success');
      setShowCompletePrompt(false);
      setShowArchiveConfirm(false);
      await fetchDetail();
    } catch (err) {
      if (err?.code === 'INCOMPLETE_PROJECT_MILESTONES' && err?.details?.incompleteMilestones) {
        setIncompleteMilestonesList(err.details.incompleteMilestones);
        setShowCompletePrompt(true);
      } else {
        addToast(getApiErrorMessage(err, 'Project transition failed.'), 'error');
      }
    } finally {
      setTransitioning(false);
    }
  };

  const handleCreateMilestone = async (e) => {
    e.preventDefault();
    if (savingMilestone) return;
    try {
      setSavingMilestone(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/projects/${projectId}/milestones`, {
        title: milestoneForm.title.trim(),
        description: milestoneForm.description,
        dueDate: milestoneForm.dueDate ? new Date(milestoneForm.dueDate).toISOString() : null,
        ownerId: milestoneForm.ownerId || null,
        ownerPositionId: milestoneForm.ownerPositionId || null,
      });
      addToast('Milestone added cleanly.', 'success');
      setShowMilestoneModal(false);
      setMilestoneForm({ title: '', description: '', dueDate: '', ownerId: '', ownerPositionId: '' });
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to add milestone.'), 'error');
    } finally {
      setSavingMilestone(false);
    }
  };

  const handleMilestoneStatus = async (milestoneId, nextStatus) => {
    try {
      await apiClient.put(
        `/api/v1/clubs/${clubId}/projects/${projectId}/milestones/${milestoneId}`,
        { status: nextStatus }
      );
      addToast(`Milestone marked ${nextStatus}.`, 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to update milestone.'), 'error');
    }
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (savingTask) return;
    try {
      setSavingTask(true);
      const idempotencyKey =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? `ptask_${crypto.randomUUID()}`
          : `ptask_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      await apiClient.post(`/api/v1/clubs/${clubId}/project-tasks`, {
        projectId,
        title: taskForm.title.trim(),
        description: taskForm.description,
        priority: taskForm.priority,
        dueDate: taskForm.dueDate ? new Date(taskForm.dueDate).toISOString() : null,
        milestoneId: taskForm.milestoneId || null,
        assigneeId: taskForm.assigneeId || null,
        positionId: taskForm.positionId || null,
        idempotencyKey,
      });
      addToast('Project task created.', 'success');
      setShowTaskModal(false);
      setTaskForm({
        title: '',
        description: '',
        priority: 'MEDIUM',
        dueDate: '',
        milestoneId: '',
        assigneeId: '',
        positionId: '',
      });
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create task.'), 'error');
    } finally {
      setSavingTask(false);
    }
  };

  const handleTaskStatusChange = async (taskId, nextStatus) => {
    try {
      await apiClient.put(`/api/v1/clubs/${clubId}/project-tasks/${taskId}`, { status: nextStatus });
      addToast(`Task updated to ${nextStatus}.`, 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Unable to update task.'), 'error');
    }
  };

  const handleLinkEvent = async (e) => {
    e.preventDefault();
    if (!selectedEventIdToLink || linkingEvent) return;
    try {
      setLinkingEvent(true);
      await apiClient.post(
        `/api/v1/clubs/${clubId}/projects/${projectId}/events/${selectedEventIdToLink}`,
        {}
      );
      addToast('Event linked to project.', 'success');
      setShowLinkEventModal(false);
      setSelectedEventIdToLink('');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to link event.'), 'error');
    } finally {
      setLinkingEvent(false);
    }
  };

  const handleUnlinkEvent = async (eventId) => {
    try {
      await apiClient.delete(`/api/v1/clubs/${clubId}/projects/${projectId}/events/${eventId}`);
      addToast('Event unlinked from project.', 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to unlink event.'), 'error');
    }
  };

  if (loading && !project) {
    return <Card className="p-10 text-center text-xs text-charcoal-500">Loading project workspace…</Card>;
  }

  if (loadError || !project) {
    return (
      <Card role="alert" className="p-8 text-center space-y-3 text-xs">
        <AlertTriangle className="w-7 h-7 text-red-600 mx-auto" />
        <p className="text-red-700 font-medium">{loadError || 'Project not found.'}</p>
        <Link to={`/clubs/${clubId}/projects`}>
          <Button size="sm" variant="outline">Back to Projects</Button>
        </Link>
      </Card>
    );
  }

  const prog = project.progress || {};
  const isArchived = project.status === 'ARCHIVED';

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-xs text-charcoal-500">
        <Link to={`/clubs/${clubId}/projects`} className="inline-flex items-center gap-1 hover:text-forest-800">
          <ArrowLeft className="w-3.5 h-3.5" /> All Projects
        </Link>
      </div>

      <PageHeader
        title={project.title}
        subtitle={`${project.academicTermId?.name || 'Active Term'} · Owner: ${project.ownerId?.fullName || 'Member'}${
          project.ownerPositionId?.name ? ` (${project.ownerPositionId.name})` : ''
        }`}
        badge={<Badge variant={badgeVariantForStatus(project.status)}>{project.status}</Badge>}
        actions={
          canEditProject &&
          !isArchived && (
            <div className="flex flex-wrap items-center gap-2">
              {project.status === 'PLANNED' && (
                <Button size="sm" disabled={transitioning} onClick={() => handleTransition('ACTIVE')}>
                  Activate Project
                </Button>
              )}
              {project.status === 'ACTIVE' && (
                <>
                  <Button size="sm" variant="outline" disabled={transitioning} onClick={() => handleTransition('ON_HOLD')}>
                    Put On Hold
                  </Button>
                  <Button size="sm" disabled={transitioning} onClick={() => handleTransition('COMPLETED')}>
                    Complete Project
                  </Button>
                </>
              )}
              {project.status === 'ON_HOLD' && (
                <Button size="sm" disabled={transitioning} onClick={() => handleTransition('ACTIVE')}>
                  Resume Project
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={transitioning} onClick={() => setShowArchiveConfirm(true)}>
                <Archive className="w-3.5 h-3.5" /> Archive
              </Button>
            </div>
          )
        }
      />

      {/* Project Overview & Progress Banner */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card className="lg:col-span-2 space-y-3 text-xs">
          <CardHeader title="Scope, Objectives & Outcomes" />
          <p className="text-charcoal-700 leading-relaxed whitespace-pre-wrap">
            {project.description || 'No description provided.'}
          </p>
          {(project.objectives || project.expectedOutcomes) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border">
              <div className="p-3 rounded bg-subtle">
                <span className="font-bold text-charcoal-900 block mb-1">Objectives</span>
                <p className="text-charcoal-600 whitespace-pre-wrap">{project.objectives || '—'}</p>
              </div>
              <div className="p-3 rounded bg-subtle">
                <span className="font-bold text-charcoal-900 block mb-1">Expected Outcomes</span>
                <p className="text-charcoal-600 whitespace-pre-wrap">{project.expectedOutcomes || '—'}</p>
              </div>
            </div>
          )}
        </Card>

        <Card className="space-y-3 text-xs">
          <CardHeader title="Execution Health" />
          <div className="space-y-2">
            <div className="flex justify-between">
              <span className="text-charcoal-500">Overall Progress</span>
              <span className="font-bold text-forest-800">{prog.progressPercent ?? 0}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-subtle overflow-hidden">
              <div
                className="h-full bg-forest-700 rounded-full"
                style={{ width: `${prog.progressPercent ?? 0}%` }}
              />
            </div>
            <div className="flex justify-between pt-1 border-b border-border pb-1.5">
              <span className="text-charcoal-500">Milestones</span>
              <span className="font-semibold text-charcoal-900">
                {prog.milestonesCompleted ?? 0} / {prog.milestonesTotal ?? 0} ({prog.overdueMilestones ?? 0} overdue)
              </span>
            </div>
            <div className="flex justify-between border-b border-border pb-1.5">
              <span className="text-charcoal-500">Project Tasks</span>
              <span className="font-semibold text-charcoal-900">
                {prog.tasksDone ?? 0} / {prog.tasksTotal ?? 0} ({prog.overdueTasks ?? 0} overdue)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-charcoal-500">Target Completion</span>
              <span className="font-semibold text-charcoal-900">
                {project.targetDate ? new Date(project.targetDate).toLocaleDateString() : 'Open End'}
              </span>
            </div>
          </div>
        </Card>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border pb-1 overflow-x-auto text-xs font-medium">
        {[
          { key: 'milestones', label: `Milestones (${milestones.length})`, icon: Flag },
          { key: 'tasks', label: `Tasks & Actions (${tasks.length})`, icon: CheckSquare },
          { key: 'events', label: `Linked Events (${linkedEvents.length})`, icon: Calendar },
          { key: 'records', label: `Meetings & Decisions (${linkedMeetings.length + linkedDecisions.length})`, icon: FileText },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-t-lg border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-forest-700 text-forest-900 bg-forest-50/50 font-bold'
                  : 'border-transparent text-charcoal-600 hover:text-charcoal-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'milestones' && (
        <Card className="space-y-4">
          <CardHeader
            title="Project Milestones"
            subtitle="Track structured delivery gates and prerequisite checkpoints"
            action={
              canEditProject &&
              !isArchived && (
                <Button
                  size="sm"
                  onClick={() => {
                    loadWorkspaceOptions();
                    setShowMilestoneModal(true);
                  }}
                >
                  <Plus className="w-3.5 h-3.5" /> Add Milestone
                </Button>
              )
            }
          />

          {milestones.length === 0 ? (
            <div className="text-center py-10 text-xs text-charcoal-400">
              No milestones defined yet for this project.
            </div>
          ) : (
            <div className="space-y-2.5">
              {milestones.map((ms) => {
                const isOverdue =
                  ms.dueDate &&
                  !['COMPLETED', 'CANCELLED'].includes(ms.status) &&
                  new Date(ms.dueDate) < new Date();
                return (
                  <div
                    key={ms._id}
                    className="p-3 rounded-lg border border-border bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-charcoal-900">{ms.title}</span>
                        <Badge variant={badgeVariantForStatus(ms.status)} size="sm">{ms.status}</Badge>
                        {isOverdue && <Badge variant="urgent" size="sm">Overdue</Badge>}
                      </div>
                      {ms.description && <p className="text-charcoal-600">{ms.description}</p>}
                      <p className="text-[11px] text-charcoal-500">
                        Due: {ms.dueDate ? new Date(ms.dueDate).toLocaleDateString() : 'No deadline'}
                        {ms.ownerId?.fullName ? ` · Owner: ${ms.ownerId.fullName}` : ''}
                        {ms.ownerPositionId?.name ? ` · Role: ${ms.ownerPositionId.name}` : ''}
                      </p>
                    </div>

                    {canEditProject && !isArchived && (
                      <div className="flex items-center gap-1.5">
                        {ms.status === 'NOT_STARTED' && (
                          <Button size="sm" variant="outline" onClick={() => handleMilestoneStatus(ms._id, 'IN_PROGRESS')}>
                            Start
                          </Button>
                        )}
                        {!['COMPLETED', 'CANCELLED'].includes(ms.status) && (
                          <Button size="sm" onClick={() => handleMilestoneStatus(ms._id, 'COMPLETED')}>
                            Complete
                          </Button>
                        )}
                        {ms.status === 'COMPLETED' && (
                          <Button size="sm" variant="outline" onClick={() => handleMilestoneStatus(ms._id, 'IN_PROGRESS')}>
                            Reopen
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {activeTab === 'tasks' && (
        <Card className="space-y-4">
          <CardHeader
            title="Project Tasks & Meeting Follow-Ups"
            subtitle="Execution tasks and meeting action items scoped to this initiative"
            action={
              canManageTasks &&
              !isArchived && (
                <Button
                  size="sm"
                  onClick={() => {
                    loadWorkspaceOptions();
                    setShowTaskModal(true);
                  }}
                >
                  <Plus className="w-3.5 h-3.5" /> Add Task
                </Button>
              )
            }
          />

          {tasks.length === 0 ? (
            <div className="text-center py-10 text-xs text-charcoal-400">
              No tasks recorded yet for this project.
            </div>
          ) : (
            <div className="space-y-2.5">
              {tasks.map((t) => {
                const canUpdateRow =
                  canManageTasks ||
                  (t.assigneeId?._id === user?._id && hasClubCapability?.('tasks.update_own', clubId));
                return (
                  <div
                    key={t._id}
                    className="p-3 rounded-lg border border-border bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`font-bold ${t.status === 'DONE' ? 'line-through text-charcoal-400' : 'text-charcoal-900'}`}>
                          {t.title}
                        </span>
                        <Badge variant={badgeVariantForStatus(t.status)} size="sm">{t.status}</Badge>
                        <Badge variant="default" size="sm">{t.priority}</Badge>
                        {t.sourceMeetingId?.title && (
                          <Link to={`/clubs/${clubId}/meetings/${t.sourceMeetingId._id}`}>
                            <Badge variant="planning" size="sm">From Meeting: {t.sourceMeetingId.title}</Badge>
                          </Link>
                        )}
                      </div>
                      <p className="text-[11px] text-charcoal-500">
                        Assignee: {t.assigneeId?.fullName || 'Unassigned'}
                        {t.positionId?.name ? ` · ${t.positionId.name}` : ''}
                        {t.dueDate ? ` · Due ${new Date(t.dueDate).toLocaleDateString()}` : ''}
                      </p>
                    </div>

                    {canUpdateRow && (
                      <div className="flex items-center gap-1.5">
                        {t.status !== 'DONE' ? (
                          <Button size="sm" onClick={() => handleTaskStatusChange(t._id, 'DONE')}>
                            Mark Done
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => handleTaskStatusChange(t._id, 'IN_PROGRESS')}>
                            Reopen
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {activeTab === 'events' && (
        <Card className="space-y-4">
          <CardHeader
            title="Linked Events"
            subtitle="Club events delivered as part of this project"
            action={
              canLinkEvents &&
              !isArchived && (
                <Button
                  size="sm"
                  onClick={() => {
                    loadWorkspaceOptions();
                    setShowLinkEventModal(true);
                  }}
                >
                  <Link2 className="w-3.5 h-3.5" /> Link Event
                </Button>
              )
            }
          />

          {linkedEvents.length === 0 ? (
            <div className="text-center py-10 text-xs text-charcoal-400">
              No events linked to this project yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {linkedEvents.map((ev) => (
                <div
                  key={ev._id}
                  className="p-3 rounded-lg border border-border bg-surface flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <Link
                      to={`/clubs/${clubId}/events/${ev._id}`}
                      className="font-bold text-forest-800 hover:underline"
                    >
                      {ev.title}
                    </Link>
                    <p className="text-[11px] text-charcoal-500 mt-0.5">
                      {ev.eventType} · {ev.status} · {ev.startDate ? new Date(ev.startDate).toLocaleDateString() : 'TBD'}
                    </p>
                  </div>
                  {canLinkEvents && (
                    <Button size="sm" variant="outline" onClick={() => handleUnlinkEvent(ev._id)}>
                      <Unlink className="w-3.5 h-3.5" /> Unlink
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {activeTab === 'records' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
          <Card className="space-y-3">
            <CardHeader
              title="Project Meetings"
              action={
                <Link to={`/clubs/${clubId}/meetings`} className="text-forest-700 hover:underline font-semibold">
                  Open Meetings
                </Link>
              }
            />
            {linkedMeetings.length === 0 ? (
              <p className="text-charcoal-400 py-6 text-center">No project meetings scheduled yet.</p>
            ) : (
              linkedMeetings.map((m) => (
                <Link
                  key={m._id}
                  to={`/clubs/${clubId}/meetings/${m._id}`}
                  className="block p-3 rounded border border-border hover:border-forest-600 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-charcoal-900">{m.title}</span>
                    <Badge variant={badgeVariantForStatus(m.status)} size="sm">{m.status}</Badge>
                  </div>
                  <p className="text-[11px] text-charcoal-500 mt-0.5">
                    {new Date(m.scheduledStart).toLocaleString()} · Minutes: {m.minutesStatus}
                  </p>
                </Link>
              ))
            )}
          </Card>

          <Card className="space-y-3">
            <CardHeader
              title="Recorded Project Decisions"
              action={
                <Link to={`/clubs/${clubId}/decisions`} className="text-forest-700 hover:underline font-semibold">
                  All Decisions
                </Link>
              }
            />
            {linkedDecisions.length === 0 ? (
              <p className="text-charcoal-400 py-6 text-center">No project decisions recorded yet.</p>
            ) : (
              linkedDecisions.map((d) => (
                <div key={d._id} className="p-3 rounded border border-border bg-subtle/30 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-charcoal-900">{d.title}</span>
                    <Badge variant="approved" size="sm">{d.outcome || 'APPROVED'}</Badge>
                  </div>
                  <p className="text-charcoal-600">{d.summary}</p>
                </div>
              ))
            )}
          </Card>
        </div>
      )}

      {/* Incomplete Milestones Closure Confirmation Modal */}
      <Modal
        isOpen={showCompletePrompt}
        onClose={() => !transitioning && setShowCompletePrompt(false)}
        title="Incomplete Milestones Remaining"
      >
        <div className="space-y-4 text-xs">
          <p className="text-charcoal-700">
            This project still has {incompleteMilestonesList.length} incomplete milestone(s):
          </p>
          <ul className="list-disc pl-4 space-y-1 text-charcoal-600">
            {incompleteMilestonesList.map((m) => (
              <li key={m._id}>{m.title} ({m.status})</li>
            ))}
          </ul>
          <Textarea
            label="Explicit Closure Justification"
            value={closureNotes}
            onChange={(e) => setClosureNotes(e.target.value)}
            placeholder="Explain why the project is being closed before milestone completion…"
            rows={3}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="secondary" onClick={() => setShowCompletePrompt(false)}>
              Cancel
            </Button>
            <Button
              disabled={transitioning || !closureNotes.trim()}
              onClick={() => handleTransition('COMPLETED', { forceClose: true, notes: closureNotes })}
            >
              Confirm Explicit Closure
            </Button>
          </div>
        </div>
      </Modal>

      {/* Archive Confirmation Modal */}
      <Modal
        isOpen={showArchiveConfirm}
        onClose={() => !transitioning && setShowArchiveConfirm(false)}
        title="Archive Project"
      >
        <div className="space-y-4 text-xs">
          <p className="text-charcoal-700">
            Archiving freezes edits to this project while preserving all historical tasks, milestones, linked events, and decisions cleanly.
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="secondary" onClick={() => setShowArchiveConfirm(false)}>Cancel</Button>
            <Button disabled={transitioning} onClick={() => handleTransition('ARCHIVED')}>
              Confirm Archive
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add Milestone Modal */}
      <Modal isOpen={showMilestoneModal} onClose={() => !savingMilestone && setShowMilestoneModal(false)} title="Add Project Milestone">
        <form onSubmit={handleCreateMilestone} className="space-y-4 text-xs">
          <Input
            label="Milestone Title"
            value={milestoneForm.title}
            onChange={(e) => setMilestoneForm({ ...milestoneForm, title: e.target.value })}
            required
          />
          <Textarea
            label="Description"
            value={milestoneForm.description}
            onChange={(e) => setMilestoneForm({ ...milestoneForm, description: e.target.value })}
            rows={2}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Due Date"
              type="date"
              value={milestoneForm.dueDate}
              onChange={(e) => setMilestoneForm({ ...milestoneForm, dueDate: e.target.value })}
            />
            <Select
              label="Responsible Owner"
              value={milestoneForm.ownerId}
              onChange={(e) => setMilestoneForm({ ...milestoneForm, ownerId: e.target.value })}
              options={[
                { label: 'Unassigned', value: '' },
                ...members.map((m) => ({ label: m.userId?.fullName || m.userId?.email, value: m.userId?._id || m.userId })),
              ]}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowMilestoneModal(false)}>Cancel</Button>
            <Button type="submit" disabled={savingMilestone}>{savingMilestone ? 'Saving…' : 'Create Milestone'}</Button>
          </div>
        </form>
      </Modal>

      {/* Add Project Task Modal */}
      <Modal isOpen={showTaskModal} onClose={() => !savingTask && setShowTaskModal(false)} title="Add Project Task">
        <form onSubmit={handleCreateTask} className="space-y-4 text-xs">
          <Input
            label="Task Title"
            value={taskForm.title}
            onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
            required
          />
          <Textarea
            label="Description"
            value={taskForm.description}
            onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
            rows={2}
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Assignee"
              value={taskForm.assigneeId}
              onChange={(e) => setTaskForm({ ...taskForm, assigneeId: e.target.value })}
              options={[
                { label: 'Unassigned', value: '' },
                ...members.map((m) => ({ label: m.userId?.fullName || m.userId?.email, value: m.userId?._id || m.userId })),
              ]}
            />
            <Select
              label="Position (For Continuity Rollover)"
              value={taskForm.positionId}
              onChange={(e) => setTaskForm({ ...taskForm, positionId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...positions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
          </div>
          {milestones.length > 0 && (
            <Select
              label="Milestone (Optional)"
              value={taskForm.milestoneId}
              onChange={(e) => setTaskForm({ ...taskForm, milestoneId: e.target.value })}
              options={[
                { label: 'General project task', value: '' },
                ...milestones.map((ms) => ({ label: ms.title, value: ms._id })),
              ]}
            />
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowTaskModal(false)}>Cancel</Button>
            <Button type="submit" disabled={savingTask}>{savingTask ? 'Creating…' : 'Create Task'}</Button>
          </div>
        </form>
      </Modal>

      {/* Link Event Modal */}
      <Modal isOpen={showLinkEventModal} onClose={() => !linkingEvent && setShowLinkEventModal(false)} title="Link Organization Event">
        <form onSubmit={handleLinkEvent} className="space-y-4 text-xs">
          <Select
            label="Select Event"
            value={selectedEventIdToLink}
            onChange={(e) => setSelectedEventIdToLink(e.target.value)}
            options={[
              { label: 'Choose event…', value: '' },
              ...clubEvents.map((ev) => ({ label: `${ev.title} (${ev.status})`, value: ev._id })),
            ]}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowLinkEventModal(false)}>Cancel</Button>
            <Button type="submit" disabled={linkingEvent || !selectedEventIdToLink}>
              {linkingEvent ? 'Linking…' : 'Link Event'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
