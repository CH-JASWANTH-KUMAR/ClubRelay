import React, { useState, useEffect, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PaginationBar } from '../components/ui/PaginationBar';
import { PageHeader } from '../components/layout/PageHeader';
import {
  CalendarClock,
  Plus,
  Search,
  Lock,
  MapPin,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';

function meetingBadgeVariant(status) {
  switch (status) {
    case 'COMPLETED':
      return 'approved';
    case 'IN_PROGRESS':
    case 'SCHEDULED':
      return 'planning';
    case 'CANCELLED':
    default:
      return 'urgent';
  }
}

export function MeetingsList() {
  const { clubId } = useParams();
  const { user, hasClubCapability } = useAuth();
  const { addToast } = useToast();

  const isCampusAdmin = user?.campusRole === 'CAMPUS_ADMIN';
  const canCreateMeeting = !isCampusAdmin && hasClubCapability?.('meetings.create', clubId);

  const [meetings, setMeetings] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [timeframe, setTimeframe] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [projectFilter, setProjectFilter] = useState('');
  const [page, setPage] = useState(1);

  const [projects, setProjects] = useState([]);
  const [members, setMembers] = useState([]);

  const [showModal, setShowModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [form, setForm] = useState({
    title: '',
    purpose: '',
    meetingType: 'GENERAL',
    visibility: 'CLUB_MEMBERS',
    projectId: '',
    scheduledStart: '',
    scheduledEnd: '',
    timezone: 'UTC',
    location: '',
    meetingUrl: '',
    participantUserIds: [],
  });

  const loadMeetings = useCallback(
    async (signal) => {
      try {
        setLoading(true);
        setErrorMsg('');
        const params = new URLSearchParams();
        params.set('timeframe', timeframe);
        params.set('page', String(page));
        params.set('limit', '12');
        if (appliedSearch) params.set('search', appliedSearch);
        if (typeFilter !== 'ALL') params.set('meetingType', typeFilter);
        if (projectFilter) params.set('projectId', projectFilter);

        const json = await apiClient.get(`/api/v1/clubs/${clubId}/meetings?${params.toString()}`, {
          signal,
        });
        setMeetings(Array.isArray(json?.data?.meetings) ? json.data.meetings : []);
        setPagination(json?.data?.pagination || null);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setErrorMsg(getApiErrorMessage(err, 'Failed to load club meetings.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, timeframe, page, appliedSearch, typeFilter, projectFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadMeetings(controller.signal);
    return () => controller.abort();
  }, [loadMeetings]);

  useEffect(() => {
    let active = true;
    async function loadOptions() {
      const [projJson, memJson] = await Promise.all([
        apiClient.get(`/api/v1/clubs/${clubId}/projects?limit=50`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/members?limit=100&status=ACTIVE`).catch(() => null),
      ]);
      if (!active) return;
      if (projJson?.data?.projects) setProjects(projJson.data.projects);
      if (memJson?.data?.members) setMembers(memJson.data.members);
    }
    if (clubId) loadOptions();
    return () => {
      active = false;
    };
  }, [clubId]);

  const handleScheduleMeeting = async (e) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');

    const start = new Date(form.scheduledStart);
    const end = new Date(form.scheduledEnd);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      setFormError('End time must be strictly after start time.');
      return;
    }

    try {
      setSaving(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/meetings`, {
        title: form.title.trim(),
        purpose: form.purpose,
        meetingType: form.meetingType,
        visibility: form.visibility,
        projectId: form.projectId || null,
        scheduledStart: start.toISOString(),
        scheduledEnd: end.toISOString(),
        timezone: form.timezone || 'UTC',
        location: form.location,
        meetingUrl: form.meetingUrl,
        participantUserIds: form.participantUserIds,
      });

      addToast('Meeting scheduled successfully.', 'success');
      setShowModal(false);
      setForm({
        title: '',
        purpose: '',
        meetingType: 'GENERAL',
        visibility: 'CLUB_MEMBERS',
        projectId: '',
        scheduledStart: '',
        scheduledEnd: '',
        timezone: 'UTC',
        location: '',
        meetingUrl: '',
        participantUserIds: [],
      });
      await loadMeetings();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to schedule meeting.');
      setFormError(msg);
      addToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Meetings & Institutional Minutes"
        subtitle="Schedule operational meetings, track attendance, capture decisions, and assign follow-up actions"
        actions={
          canCreateMeeting && (
            <Button size="sm" onClick={() => setShowModal(true)}>
              <Plus className="w-4 h-4" /> Schedule Meeting
            </Button>
          )
        }
      />

      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 text-xs">
            {[
              { key: 'ALL', label: 'All Meetings' },
              { key: 'UPCOMING', label: 'Upcoming' },
              { key: 'PAST', label: 'Past' },
            ].map((tf) => (
              <button
                key={tf.key}
                type="button"
                onClick={() => {
                  setTimeframe(tf.key);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  timeframe === tf.key
                    ? 'bg-forest-700 text-white'
                    : 'bg-subtle text-charcoal-700 hover:bg-muted'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div className="md:col-span-2 flex items-end gap-2">
            <div className="flex-1">
              <Input
                label="Search Meetings"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by meeting title…"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAppliedSearch(searchInput.trim());
                setPage(1);
              }}
            >
              <Search className="w-3.5 h-3.5" /> Search
            </Button>
          </div>

          <Select
            label="Meeting Type"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: 'All Types', value: 'ALL' },
              { label: 'General Club', value: 'GENERAL' },
              { label: 'Department', value: 'DEPARTMENT' },
              { label: 'Project Review', value: 'PROJECT_REVIEW' },
              { label: 'Planning', value: 'PLANNING' },
              { label: 'Faculty Coordination', value: 'FACULTY_COORDINATION' },
              { label: 'Handover', value: 'HANDOVER' },
            ]}
          />

          <Select
            label="Project"
            value={projectFilter}
            onChange={(e) => {
              setProjectFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: 'All Projects', value: '' },
              ...projects.map((p) => ({ label: p.title, value: p._id })),
            ]}
          />
        </div>
      </Card>

      {loading ? (
        <Card className="p-10 text-center text-xs text-charcoal-500">Loading meetings…</Card>
      ) : errorMsg ? (
        <Card role="alert" className="p-8 text-center space-y-3 text-xs">
          <AlertTriangle className="w-7 h-7 text-red-600 mx-auto" />
          <p className="text-red-700 font-medium">{errorMsg}</p>
          <Button size="sm" variant="outline" onClick={() => loadMeetings()}>
            Retry
          </Button>
        </Card>
      ) : meetings.length === 0 ? (
        <Card className="p-12 text-center space-y-3 text-xs text-charcoal-500">
          <CalendarClock className="w-8 h-8 text-charcoal-400 mx-auto" />
          <p>No meetings found for the current filters.</p>
          {canCreateMeeting && (
            <Button size="sm" onClick={() => setShowModal(true)}>
              <Plus className="w-3.5 h-3.5" /> Schedule Meeting
            </Button>
          )}
        </Card>
      ) : (
        <div className="space-y-3">
          {meetings.map((mtg) => (
            <Card key={mtg._id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-heading text-sm font-bold text-charcoal-900">{mtg.title}</h3>
                  <Badge variant={meetingBadgeVariant(mtg.status)} size="sm">{mtg.status}</Badge>
                  <Badge variant={mtg.minutesStatus === 'FINALIZED' ? 'approved' : 'draft'} size="sm">
                    Minutes: {mtg.minutesStatus}
                  </Badge>
                  {mtg.visibility === 'PRIVATE' && (
                    <Badge variant="urgent" size="sm">
                      <Lock className="w-3 h-3 mr-1" /> Private
                    </Badge>
                  )}
                </div>
                <p className="text-charcoal-600">
                  {new Date(mtg.scheduledStart).toLocaleString()} ({mtg.timezone || 'UTC'}) ·{' '}
                  {mtg.meetingType}
                  {mtg.projectId?.title ? ` · Project: ${mtg.projectId.title}` : ''}
                </p>
                <p className="text-[11px] text-charcoal-500 flex items-center gap-1.5">
                  <MapPin className="w-3 h-3" />
                  {mtg.location || mtg.meetingUrl || 'Venue TBD'} · Organizer:{' '}
                  {mtg.organizerId?.fullName || 'Organizer'}
                </p>
              </div>

              <Link to={`/clubs/${clubId}/meetings/${mtg._id}`} className="flex-shrink-0">
                <Button size="sm" variant="outline">
                  Open Meeting <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              </Link>
            </Card>
          ))}
        </div>
      )}

      <PaginationBar pagination={pagination} onPageChange={(p) => setPage(p)} itemLabel="meetings" />

      {/* Schedule Meeting Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => !saving && setShowModal(false)}
        title="Schedule Organization Meeting"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleScheduleMeeting} className="space-y-4 text-xs">
          {formError && (
            <div role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-red-700">
              {formError}
            </div>
          )}

          <Input
            label="Meeting Title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="e.g. Robotics Summit Milestone Review"
            required
          />

          <Textarea
            label="Purpose / Overview"
            value={form.purpose}
            onChange={(e) => setForm({ ...form, purpose: e.target.value })}
            rows={2}
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Meeting Type"
              value={form.meetingType}
              onChange={(e) => setForm({ ...form, meetingType: e.target.value })}
              options={[
                { label: 'General Club', value: 'GENERAL' },
                { label: 'Project Review', value: 'PROJECT_REVIEW' },
                { label: 'Planning', value: 'PLANNING' },
                { label: 'Department', value: 'DEPARTMENT' },
                { label: 'Faculty Coordination', value: 'FACULTY_COORDINATION' },
                { label: 'Handover', value: 'HANDOVER' },
              ]}
            />
            <Select
              label="Visibility"
              value={form.visibility}
              onChange={(e) => setForm({ ...form, visibility: e.target.value })}
              options={[
                { label: 'Club Members', value: 'CLUB_MEMBERS' },
                { label: 'Private (Participants Only)', value: 'PRIVATE' },
              ]}
            />
            <Select
              label="Project (Optional)"
              value={form.projectId}
              onChange={(e) => setForm({ ...form, projectId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...projects.map((p) => ({ label: p.title, value: p._id })),
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Start Date & Time"
              type="datetime-local"
              value={form.scheduledStart}
              onChange={(e) => setForm({ ...form, scheduledStart: e.target.value })}
              required
            />
            <Input
              label="End Date & Time"
              type="datetime-local"
              value={form.scheduledEnd}
              onChange={(e) => setForm({ ...form, scheduledEnd: e.target.value })}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Location"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              placeholder="Room 301 or Hybrid"
            />
            <Input
              label="Meeting URL (Optional)"
              value={form.meetingUrl}
              onChange={(e) => setForm({ ...form, meetingUrl: e.target.value })}
              placeholder="https://meet.example.edu/..."
            />
          </div>

          {members.length > 0 && (
            <div className="space-y-1.5">
              <label className="block font-semibold text-charcoal-800">
                Invite Club Members
              </label>
              <div className="max-h-32 overflow-y-auto border border-border rounded p-2 space-y-1 bg-subtle/40">
                {members.map((m) => {
                  const uid = m.userId?._id || m.userId;
                  if (uid === user?._id) return null;
                  const checked = form.participantUserIds.includes(uid);
                  return (
                    <label key={uid} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            participantUserIds: e.target.checked
                              ? [...prev.participantUserIds, uid]
                              : prev.participantUserIds.filter((id) => id !== uid),
                          }))
                        }
                      />
                      <span>{m.userId?.fullName || m.userId?.email}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setShowModal(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Scheduling…' : 'Schedule Meeting'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
