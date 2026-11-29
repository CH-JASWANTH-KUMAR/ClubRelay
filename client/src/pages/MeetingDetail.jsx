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
  Users,
  ListChecks,
  FileText,
  Scale,
  CheckSquare,
  Plus,
  Trash2,
  Lock,
  ArrowLeft,
  AlertTriangle,
} from 'lucide-react';

export function MeetingDetail() {
  const { clubId, meetingId } = useParams();
  const { user, hasClubCapability } = useAuth();
  const { addToast } = useToast();

  const isCampusAdmin = user?.campusRole === 'CAMPUS_ADMIN';
  const canEditMeeting = !isCampusAdmin && hasClubCapability?.('meetings.edit', clubId);
  const canManageAttendance =
    !isCampusAdmin &&
    (hasClubCapability?.('meetings.manage_attendance', clubId) ||
      hasClubCapability?.('meetings.edit', clubId));
  const canRecordDecision = !isCampusAdmin && hasClubCapability?.('decisions.record', clubId);
  const canCreateAction =
    !isCampusAdmin &&
    (hasClubCapability?.('meetings.edit', clubId) ||
      hasClubCapability?.('projects.manage_tasks', clubId) ||
      hasClubCapability?.('tasks.manage', clubId));

  const [meeting, setMeeting] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [attendanceSummary, setAttendanceSummary] = useState(null);
  const [decisions, setDecisions] = useState([]);
  const [followUpActions, setFollowUpActions] = useState([]);

  const [clubMembers, setClubMembers] = useState([]);
  const [positions, setPositions] = useState([]);
  const [projects, setProjects] = useState([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [activeTab, setActiveTab] = useState('participants');

  const [selectedParticipantUserId, setSelectedParticipantUserId] = useState('');
  const [agendaDraft, setAgendaDraft] = useState([]);
  const [newAgendaTitle, setNewAgendaTitle] = useState('');

  const [minutesSummary, setMinutesSummary] = useState('');
  const [discussionNotes, setDiscussionNotes] = useState('');
  const [savingMinutes, setSavingMinutes] = useState(false);

  const [showAmendModal, setShowAmendModal] = useState(false);
  const [amendReason, setAmendReason] = useState('');

  const [showDecisionModal, setShowDecisionModal] = useState(false);
  const [savingDecision, setSavingDecision] = useState(false);
  const [decisionForm, setDecisionForm] = useState({
    title: '',
    summary: '',
    rationale: '',
    outcome: 'APPROVED',
  });

  const [showActionModal, setShowActionModal] = useState(false);
  const [savingAction, setSavingAction] = useState(false);
  const [actionForm, setActionForm] = useState({
    title: '',
    description: '',
    priority: 'MEDIUM',
    dueDate: '',
    assigneeId: '',
    positionId: '',
    projectId: '',
    linkedDecisionId: '',
  });

  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const fetchDetail = useCallback(
    async (signal) => {
      try {
        setLoading(true);
        setErrorMsg('');
        const json = await apiClient.get(`/api/v1/clubs/${clubId}/meetings/${meetingId}`, {
          signal,
        });
        const mtg = json?.data?.meeting || null;
        setMeeting(mtg);
        setParticipants(json?.data?.participants || []);
        setAttendanceSummary(json?.data?.attendanceSummary || null);
        setDecisions(json?.data?.decisions || []);
        setFollowUpActions(json?.data?.followUpActions || []);
        setAgendaDraft(mtg?.agendaItems || []);
        setMinutesSummary(mtg?.minutesSummary || '');
        setDiscussionNotes(mtg?.discussionNotes || '');
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setErrorMsg(getApiErrorMessage(err, 'Unable to load meeting workspace.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, meetingId]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDetail(controller.signal);
    return () => controller.abort();
  }, [fetchDetail]);

  useEffect(() => {
    if (!canManageAttendance && !canEditMeeting && !canCreateAction) return;
    let active = true;
    (async () => {
      const [clubJson, memJson, projJson] = await Promise.all([
        apiClient.get(`/api/v1/clubs/${clubId}`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/members?limit=100&status=ACTIVE`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/projects?limit=50`).catch(() => null),
      ]);
      if (!active) return;
      if (clubJson?.data?.positions) setPositions(clubJson.data.positions);
      if (memJson?.data?.members) setClubMembers(memJson.data.members);
      if (projJson?.data?.projects) setProjects(projJson.data.projects);
    })();
    return () => {
      active = false;
    };
  }, [clubId, canManageAttendance, canEditMeeting, canCreateAction]);

  const handleMeetingStatus = async (status, reason = '') => {
    try {
      await apiClient.put(`/api/v1/clubs/${clubId}/meetings/${meetingId}`, {
        status,
        ...(status === 'CANCELLED' ? { cancellationReason: reason } : {}),
      });
      addToast(`Meeting updated to ${status}.`, 'success');
      setShowCancelModal(false);
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to update meeting status.'), 'error');
    }
  };

  const handleAddParticipant = async (e) => {
    e.preventDefault();
    if (!selectedParticipantUserId) return;
    try {
      await apiClient.post(`/api/v1/clubs/${clubId}/meetings/${meetingId}/participants`, {
        userId: selectedParticipantUserId,
      });
      addToast('Participant added to meeting.', 'success');
      setSelectedParticipantUserId('');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to add participant.'), 'error');
    }
  };

  const handleRemoveParticipant = async (participantId) => {
    try {
      await apiClient.delete(
        `/api/v1/clubs/${clubId}/meetings/${meetingId}/participants/${participantId}`
      );
      addToast('Participant removed.', 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to remove participant.'), 'error');
    }
  };

  const handleAttendance = async (participantId, attendanceStatus) => {
    try {
      await apiClient.post(
        `/api/v1/clubs/${clubId}/meetings/${meetingId}/participants/${participantId}/attendance`,
        { attendanceStatus }
      );
      addToast(`Attendance marked ${attendanceStatus}.`, 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Attendance update failed.'), 'error');
    }
  };

  const handleAddAgendaItemLocal = () => {
    if (!newAgendaTitle.trim()) return;
    setAgendaDraft((prev) => [
      ...prev,
      {
        title: newAgendaTitle.trim(),
        description: '',
        sortOrder: prev.length,
        completed: false,
        outcome: '',
      },
    ]);
    setNewAgendaTitle('');
  };

  const handleSaveAgenda = async () => {
    try {
      await apiClient.put(`/api/v1/clubs/${clubId}/meetings/${meetingId}/agenda`, {
        agendaItems: agendaDraft.map((item, idx) => ({
          ...(item._id ? { _id: item._id } : {}),
          title: item.title,
          description: item.description || '',
          sortOrder: idx,
          completed: Boolean(item.completed),
          outcome: item.outcome || '',
        })),
      });
      addToast('Meeting agenda saved.', 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to save agenda.'), 'error');
    }
  };

  const handleSaveMinutes = async ({ finalize = false, isAmendment = false } = {}) => {
    if (savingMinutes) return;
    try {
      setSavingMinutes(true);
      await apiClient.put(`/api/v1/clubs/${clubId}/meetings/${meetingId}/minutes`, {
        minutesSummary,
        discussionNotes,
        ...(finalize ? { finalize: true } : {}),
        ...(isAmendment ? { isAmendment: true, amendmentReason: amendReason } : {}),
      });
      addToast(
        finalize
          ? 'Meeting minutes finalized!'
          : isAmendment
          ? 'Minutes amendment recorded cleanly.'
          : 'Minutes draft saved.',
        'success'
      );
      setShowAmendModal(false);
      setAmendReason('');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to save minutes.'), 'error');
    } finally {
      setSavingMinutes(false);
    }
  };

  const handleRecordDecision = async (e) => {
    e.preventDefault();
    if (savingDecision) return;
    try {
      setSavingDecision(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/decisions`, {
        title: decisionForm.title.trim(),
        summary: decisionForm.summary.trim(),
        rationale: decisionForm.rationale,
        outcome: decisionForm.outcome,
        meetingId,
        projectId: meeting?.projectId?._id || meeting?.projectId || null,
      });
      addToast('Decision recorded and linked to meeting.', 'success');
      setShowDecisionModal(false);
      setDecisionForm({ title: '', summary: '', rationale: '', outcome: 'APPROVED' });
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to record decision.'), 'error');
    } finally {
      setSavingDecision(false);
    }
  };

  const handleCreateAction = async (e) => {
    e.preventDefault();
    if (savingAction) return;
    try {
      setSavingAction(true);
      const idempotencyKey =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? `mact_${crypto.randomUUID()}`
          : `mact_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      await apiClient.post(`/api/v1/clubs/${clubId}/meetings/${meetingId}/follow-ups`, {
        title: actionForm.title.trim(),
        description: actionForm.description,
        priority: actionForm.priority,
        dueDate: actionForm.dueDate ? new Date(actionForm.dueDate).toISOString() : null,
        assigneeId: actionForm.assigneeId || null,
        positionId: actionForm.positionId || null,
        projectId: actionForm.projectId || meeting?.projectId?._id || null,
        linkedDecisionId: actionForm.linkedDecisionId || null,
        idempotencyKey,
      });
      addToast('Follow-up action assigned.', 'success');
      setShowActionModal(false);
      setActionForm({
        title: '',
        description: '',
        priority: 'MEDIUM',
        dueDate: '',
        assigneeId: '',
        positionId: '',
        projectId: '',
        linkedDecisionId: '',
      });
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create follow-up action.'), 'error');
    } finally {
      setSavingAction(false);
    }
  };

  const handleActionStatus = async (taskId, status) => {
    try {
      await apiClient.put(`/api/v1/clubs/${clubId}/project-tasks/${taskId}`, { status });
      addToast(`Action updated to ${status}.`, 'success');
      await fetchDetail();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Unable to update follow-up action.'), 'error');
    }
  };

  if (loading && !meeting) {
    return <Card className="p-10 text-center text-xs text-charcoal-500">Loading meeting workspace…</Card>;
  }

  if (errorMsg || !meeting) {
    return (
      <Card role="alert" className="p-8 text-center space-y-3 text-xs">
        <AlertTriangle className="w-7 h-7 text-red-600 mx-auto" />
        <p className="text-red-700 font-medium">{errorMsg || 'Meeting not found.'}</p>
        <Link to={`/clubs/${clubId}/meetings`}>
          <Button size="sm" variant="outline">Back to Meetings</Button>
        </Link>
      </Card>
    );
  }

  const isMinutesFinalized = meeting.minutesStatus === 'FINALIZED';

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-xs text-charcoal-500">
        <Link to={`/clubs/${clubId}/meetings`} className="inline-flex items-center gap-1 hover:text-forest-800">
          <ArrowLeft className="w-3.5 h-3.5" /> All Meetings
        </Link>
      </div>

      <PageHeader
        title={meeting.title}
        subtitle={`${new Date(meeting.scheduledStart).toLocaleString()} – ${new Date(
          meeting.scheduledEnd
        ).toLocaleTimeString()} · ${meeting.location || meeting.meetingUrl || 'Venue TBD'}`}
        badge={
          <div className="flex items-center gap-1.5">
            <Badge variant={meeting.status === 'COMPLETED' ? 'approved' : 'planning'}>
              {meeting.status}
            </Badge>
            {meeting.visibility === 'PRIVATE' && (
              <Badge variant="urgent">
                <Lock className="w-3 h-3 mr-1" /> Private
              </Badge>
            )}
          </div>
        }
        actions={
          canEditMeeting &&
          meeting.status !== 'CANCELLED' &&
          meeting.status !== 'COMPLETED' && (
            <div className="flex items-center gap-2">
              {meeting.status === 'SCHEDULED' && (
                <Button size="sm" variant="outline" onClick={() => handleMeetingStatus('IN_PROGRESS')}>
                  Start Meeting
                </Button>
              )}
              <Button size="sm" onClick={() => handleMeetingStatus('COMPLETED')}>
                Complete Meeting
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowCancelModal(true)}>
                Cancel Meeting
              </Button>
            </div>
          )
        }
      />

      {meeting.projectId?.title && (
        <div className="text-xs bg-subtle border border-border rounded-lg px-4 py-2.5 flex items-center justify-between">
          <span>
            Linked Project:{' '}
            <Link to={`/clubs/${clubId}/projects/${meeting.projectId._id}`} className="font-bold text-forest-800 hover:underline">
              {meeting.projectId.title}
            </Link>
          </span>
          <Badge variant="default" size="sm">{meeting.projectId.status}</Badge>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border pb-1 overflow-x-auto text-xs font-medium">
        {[
          { key: 'participants', label: `Participants (${participants.length})`, icon: Users },
          { key: 'agenda', label: `Agenda (${agendaDraft.length})`, icon: ListChecks },
          { key: 'minutes', label: `Minutes (${meeting.minutesStatus})`, icon: FileText },
          { key: 'decisions', label: `Decisions (${decisions.length})`, icon: Scale },
          { key: 'actions', label: `Follow-Ups (${followUpActions.length})`, icon: CheckSquare },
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

      {/* PARTICIPANTS & ATTENDANCE */}
      {activeTab === 'participants' && (
        <Card className="space-y-4 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded bg-subtle">
              <span className="text-charcoal-500 block">Invited</span>
              <span className="font-bold text-base text-charcoal-900">{attendanceSummary?.totalParticipants ?? participants.length}</span>
            </div>
            <div className="p-3 rounded bg-forest-50">
              <span className="text-forest-800 block">Attended</span>
              <span className="font-bold text-base text-forest-900">{attendanceSummary?.attended ?? 0}</span>
            </div>
            <div className="p-3 rounded bg-subtle">
              <span className="text-charcoal-500 block">Absent</span>
              <span className="font-bold text-base text-red-700">{attendanceSummary?.absent ?? 0}</span>
            </div>
            <div className="p-3 rounded bg-subtle">
              <span className="text-charcoal-500 block">Excused</span>
              <span className="font-bold text-base text-charcoal-900">{attendanceSummary?.excused ?? 0}</span>
            </div>
          </div>

          {canManageAttendance && meeting.status !== 'CANCELLED' && (
            <form onSubmit={handleAddParticipant} className="flex flex-wrap items-end gap-2 p-3 rounded border border-border bg-subtle/40">
              <div className="flex-1 min-w-[200px]">
                <Select
                  label="Add Participant"
                  value={selectedParticipantUserId}
                  onChange={(e) => setSelectedParticipantUserId(e.target.value)}
                  options={[
                    { label: 'Select club member…', value: '' },
                    ...clubMembers.map((m) => ({
                      label: m.userId?.fullName || m.userId?.email,
                      value: m.userId?._id || m.userId,
                    })),
                  ]}
                />
              </div>
              <Button type="submit" size="sm" disabled={!selectedParticipantUserId}>
                <Plus className="w-3.5 h-3.5" /> Add
              </Button>
            </form>
          )}

          <div className="space-y-2">
            {participants.map((p) => (
              <div key={p._id} className="p-3 rounded border border-border flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-charcoal-900">{p.userId?.fullName || 'Member'}</span>
                    <Badge
                      variant={
                        p.attendanceStatus === 'ATTENDED'
                          ? 'approved'
                          : p.attendanceStatus === 'ABSENT'
                          ? 'urgent'
                          : 'default'
                      }
                      size="sm"
                    >
                      {p.attendanceStatus}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-charcoal-500">{p.userId?.email} · {p.roleLabel}</p>
                </div>

                {canManageAttendance && meeting.status !== 'CANCELLED' && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Button size="sm" variant="outline" onClick={() => handleAttendance(p._id, 'ATTENDED')}>
                      Present
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAttendance(p._id, 'ABSENT')}>
                      Absent
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAttendance(p._id, 'EXCUSED')}>
                      Excused
                    </Button>
                    {meeting.status !== 'COMPLETED' && (
                      <Button size="sm" variant="outline" onClick={() => handleRemoveParticipant(p._id)} aria-label="Remove participant">
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* AGENDA */}
      {activeTab === 'agenda' && (
        <Card className="space-y-4 text-xs">
          <CardHeader
            title="Meeting Agenda"
            subtitle="Structured discussion topics and recorded item outcomes"
            action={
              canEditMeeting &&
              !(meeting.status === 'COMPLETED' && isMinutesFinalized) && (
                <Button size="sm" onClick={handleSaveAgenda}>
                  Save Agenda
                </Button>
              )
            }
          />

          {canEditMeeting && !(meeting.status === 'COMPLETED' && isMinutesFinalized) && (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  label="Add Agenda Topic"
                  value={newAgendaTitle}
                  onChange={(e) => setNewAgendaTitle(e.target.value)}
                  placeholder="e.g. Confirm vendor shortlist & budget ceiling"
                />
              </div>
              <Button type="button" size="sm" variant="outline" onClick={handleAddAgendaItemLocal}>
                <Plus className="w-3.5 h-3.5" /> Add Item
              </Button>
            </div>
          )}

          {agendaDraft.length === 0 ? (
            <p className="text-center py-8 text-charcoal-400">No agenda items added yet.</p>
          ) : (
            <div className="space-y-2.5">
              {agendaDraft.map((item, idx) => (
                <div key={item._id || idx} className="p-3 rounded border border-border space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 font-bold text-charcoal-900">
                      <input
                        type="checkbox"
                        checked={Boolean(item.completed)}
                        disabled={!canEditMeeting || (meeting.status === 'COMPLETED' && isMinutesFinalized)}
                        onChange={(e) =>
                          setAgendaDraft((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, completed: e.target.checked } : row))
                          )
                        }
                      />
                      <span>
                        {idx + 1}. {item.title}
                      </span>
                    </label>
                  </div>
                  <Input
                    label="Item Outcome / Notes"
                    value={item.outcome || ''}
                    disabled={!canEditMeeting || (meeting.status === 'COMPLETED' && isMinutesFinalized)}
                    onChange={(e) =>
                      setAgendaDraft((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, outcome: e.target.value } : row))
                      )
                    }
                    placeholder="Record outcome for this topic…"
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* MINUTES & REVISIONS */}
      {activeTab === 'minutes' && (
        <Card className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-heading text-sm font-bold text-charcoal-900">
                Meeting Minutes ({meeting.minutesStatus})
              </h3>
              <p className="text-charcoal-500">
                {isMinutesFinalized
                  ? `Finalized on ${new Date(meeting.minutesFinalizedAt).toLocaleString()} by ${
                      meeting.minutesFinalizedById?.fullName || 'Organizer'
                    }`
                  : 'Draft minutes can be edited freely prior to finalization.'}
              </p>
            </div>

            {canEditMeeting && isMinutesFinalized && (
              <Button size="sm" variant="outline" onClick={() => setShowAmendModal(true)}>
                Amend Finalized Minutes
              </Button>
            )}
          </div>

          <Textarea
            label="Executive Minutes Summary"
            value={minutesSummary}
            disabled={!canEditMeeting || isMinutesFinalized}
            onChange={(e) => setMinutesSummary(e.target.value)}
            rows={4}
            placeholder="Concise recap of conclusions and alignment reached…"
          />

          <Textarea
            label="Detailed Discussion Notes"
            value={discussionNotes}
            disabled={!canEditMeeting || isMinutesFinalized}
            onChange={(e) => setDiscussionNotes(e.target.value)}
            rows={6}
            placeholder="Full chronological discussion log…"
          />

          {canEditMeeting && !isMinutesFinalized && (
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button variant="outline" disabled={savingMinutes} onClick={() => handleSaveMinutes({ finalize: false })}>
                Save Draft
              </Button>
              <Button disabled={savingMinutes} onClick={() => handleSaveMinutes({ finalize: true })}>
                Finalize Minutes
              </Button>
            </div>
          )}

          {(meeting.minutesRevisions?.length || 0) > 0 && (
            <div className="pt-4 border-t border-border space-y-2">
              <span className="font-bold text-charcoal-900 block">
                Audit Revision History ({meeting.minutesRevisions.length})
              </span>
              {meeting.minutesRevisions.map((rev, i) => (
                <div key={rev._id || i} className="p-2.5 rounded bg-subtle border border-border text-[11px] space-y-0.5">
                  <div className="font-semibold text-charcoal-900">
                    Amended by {rev.editedById?.fullName || 'Organizer'} on{' '}
                    {new Date(rev.editedAt).toLocaleString()}
                  </div>
                  <div>Reason: {rev.amendmentReason}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* DECISIONS */}
      {activeTab === 'decisions' && (
        <Card className="space-y-4 text-xs">
          <CardHeader
            title="Decisions Reached"
            subtitle="Formal institutional decisions linked directly to this meeting"
            action={
              canRecordDecision && (
                <Button size="sm" onClick={() => setShowDecisionModal(true)}>
                  <Plus className="w-3.5 h-3.5" /> Record Decision
                </Button>
              )
            }
          />
          {decisions.length === 0 ? (
            <p className="text-center py-8 text-charcoal-400">No decisions linked to this meeting yet.</p>
          ) : (
            <div className="space-y-2.5">
              {decisions.map((d) => (
                <div key={d._id} className="p-3 rounded border border-border bg-subtle/30 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-charcoal-900">{d.title}</span>
                    <Badge variant="approved" size="sm">{d.outcome || 'APPROVED'}</Badge>
                  </div>
                  <p className="text-charcoal-700">{d.summary}</p>
                  {d.rationale && <p className="text-[11px] text-charcoal-500">Rationale: {d.rationale}</p>}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* FOLLOW-UP ACTIONS */}
      {activeTab === 'actions' && (
        <Card className="space-y-4 text-xs">
          <CardHeader
            title="Meeting Follow-Up Actions"
            subtitle="Actionable tasks assigned from outcomes and synchronized with project boards & My Work"
            action={
              canCreateAction && (
                <Button size="sm" onClick={() => setShowActionModal(true)}>
                  <Plus className="w-3.5 h-3.5" /> Add Follow-Up Action
                </Button>
              )
            }
          />
          {followUpActions.length === 0 ? (
            <p className="text-center py-8 text-charcoal-400">No follow-up actions created from this meeting yet.</p>
          ) : (
            <div className="space-y-2.5">
              {followUpActions.map((act) => {
                const canToggle =
                  canCreateAction ||
                  (act.assigneeId?._id === user?._id && hasClubCapability?.('tasks.update_own', clubId));
                return (
                  <div key={act._id} className="p-3 rounded border border-border flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`font-bold ${act.status === 'DONE' ? 'line-through text-charcoal-400' : 'text-charcoal-900'}`}>
                          {act.title}
                        </span>
                        <Badge variant={act.status === 'DONE' ? 'approved' : 'planning'} size="sm">
                          {act.status}
                        </Badge>
                        {act.projectId?.title && (
                          <Link to={`/clubs/${clubId}/projects/${act.projectId._id}`}>
                            <Badge variant="default" size="sm">Project: {act.projectId.title}</Badge>
                          </Link>
                        )}
                      </div>
                      <p className="text-[11px] text-charcoal-500">
                        Owner: {act.assigneeId?.fullName || 'Unassigned'}
                        {act.positionId?.name ? ` · ${act.positionId.name}` : ''}
                        {act.dueDate ? ` · Due ${new Date(act.dueDate).toLocaleDateString()}` : ''}
                      </p>
                    </div>

                    {canToggle && (
                      <Button
                        size="sm"
                        variant={act.status === 'DONE' ? 'outline' : 'primary'}
                        onClick={() => handleActionStatus(act._id, act.status === 'DONE' ? 'IN_PROGRESS' : 'DONE')}
                      >
                        {act.status === 'DONE' ? 'Reopen' : 'Mark Complete'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Amend Finalized Minutes Modal */}
      <Modal isOpen={showAmendModal} onClose={() => setShowAmendModal(false)} title="Amend Finalized Minutes">
        <div className="space-y-4 text-xs">
          <Input
            label="Amendment Reason (Required for Audit Log)"
            value={amendReason}
            onChange={(e) => setAmendReason(e.target.value)}
            placeholder="Explain correction or addendum…"
            required
          />
          <Textarea
            label="Updated Summary"
            value={minutesSummary}
            onChange={(e) => setMinutesSummary(e.target.value)}
            rows={3}
          />
          <Textarea
            label="Updated Discussion Notes"
            value={discussionNotes}
            onChange={(e) => setDiscussionNotes(e.target.value)}
            rows={4}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="secondary" onClick={() => setShowAmendModal(false)}>Cancel</Button>
            <Button
              disabled={savingMinutes || amendReason.trim().length < 5}
              onClick={() => handleSaveMinutes({ isAmendment: true })}
            >
              Record Audited Amendment
            </Button>
          </div>
        </div>
      </Modal>

      {/* Record Decision Modal */}
      <Modal isOpen={showDecisionModal} onClose={() => setShowDecisionModal(false)} title="Record Meeting Decision">
        <form onSubmit={handleRecordDecision} className="space-y-4 text-xs">
          <Input
            label="Decision Title"
            value={decisionForm.title}
            onChange={(e) => setDecisionForm({ ...decisionForm, title: e.target.value })}
            required
          />
          <Textarea
            label="Summary & Resolution"
            value={decisionForm.summary}
            onChange={(e) => setDecisionForm({ ...decisionForm, summary: e.target.value })}
            rows={3}
            required
          />
          <Textarea
            label="Rationale"
            value={decisionForm.rationale}
            onChange={(e) => setDecisionForm({ ...decisionForm, rationale: e.target.value })}
            rows={2}
          />
          <Select
            label="Outcome"
            value={decisionForm.outcome}
            onChange={(e) => setDecisionForm({ ...decisionForm, outcome: e.target.value })}
            options={[
              { label: 'Approved', value: 'APPROVED' },
              { label: 'Ratified', value: 'RATIFIED' },
              { label: 'Deferred', value: 'DEFERRED' },
            ]}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowDecisionModal(false)}>Cancel</Button>
            <Button type="submit" disabled={savingDecision}>Save Decision</Button>
          </div>
        </form>
      </Modal>

      {/* Add Follow-Up Action Modal */}
      <Modal isOpen={showActionModal} onClose={() => setShowActionModal(false)} title="Create Follow-Up Action">
        <form onSubmit={handleCreateAction} className="space-y-4 text-xs">
          <Input
            label="Action Title"
            value={actionForm.title}
            onChange={(e) => setActionForm({ ...actionForm, title: e.target.value })}
            required
          />
          <Textarea
            label="Instructions"
            value={actionForm.description}
            onChange={(e) => setActionForm({ ...actionForm, description: e.target.value })}
            rows={2}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Priority"
              value={actionForm.priority}
              onChange={(e) => setActionForm({ ...actionForm, priority: e.target.value })}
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
              value={actionForm.dueDate}
              onChange={(e) => setActionForm({ ...actionForm, dueDate: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Assign To Member"
              value={actionForm.assigneeId}
              onChange={(e) => setActionForm({ ...actionForm, assigneeId: e.target.value })}
              options={[
                { label: 'Unassigned', value: '' },
                ...clubMembers.map((m) => ({
                  label: m.userId?.fullName || m.userId?.email,
                  value: m.userId?._id || m.userId,
                })),
              ]}
            />
            <Select
              label="Position (Optional)"
              value={actionForm.positionId}
              onChange={(e) => setActionForm({ ...actionForm, positionId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...positions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
          </div>
          <Select
            label="Link Project (Optional)"
            value={actionForm.projectId || meeting.projectId?._id || ''}
            onChange={(e) => setActionForm({ ...actionForm, projectId: e.target.value })}
            options={[
              { label: 'No Project Link', value: '' },
              ...projects.map((p) => ({ label: p.title, value: p._id })),
            ]}
          />
          {decisions.length > 0 && (
            <Select
              label="Linked Decision (Optional)"
              value={actionForm.linkedDecisionId}
              onChange={(e) => setActionForm({ ...actionForm, linkedDecisionId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...decisions.map((d) => ({ label: d.title, value: d._id })),
              ]}
            />
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowActionModal(false)}>Cancel</Button>
            <Button type="submit" disabled={savingAction}>Create Follow-Up Action</Button>
          </div>
        </form>
      </Modal>

      {/* Cancel Meeting Confirmation Modal */}
      <Modal isOpen={showCancelModal} onClose={() => setShowCancelModal(false)} title="Cancel Meeting">
        <div className="space-y-4 text-xs">
          <Input
            label="Cancellation Reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Reason communicated to participants…"
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="secondary" onClick={() => setShowCancelModal(false)}>Back</Button>
            <Button variant="danger" onClick={() => handleMeetingStatus('CANCELLED', cancelReason)}>
              Confirm Cancellation
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
