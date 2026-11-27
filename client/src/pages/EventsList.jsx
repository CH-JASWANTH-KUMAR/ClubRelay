import React, { useState, useEffect, useMemo, useCallback, useContext } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Avatar } from '../components/ui/EmptyState';
import { PageHeader } from '../components/layout/PageHeader';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  Calendar,
  Plus,
  MapPin,
  DollarSign,
  ArrowRight,
  Layers,
  Search,
  List as ListIcon,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';

export const EVENT_TYPE_OPTIONS = [
  { label: 'Technical Workshop', value: 'WORKSHOP' },
  { label: 'Hackathon', value: 'HACKATHON' },
  { label: 'Guest Lecture / Speaker', value: 'GUEST_LECTURE' },
  { label: 'Community Meetup', value: 'MEETUP' },
  { label: 'Competition / Contest', value: 'COMPETITION' },
  { label: 'Social Mixer', value: 'MIXER' },
  { label: 'Other', value: 'OTHER' },
];

export const VALID_EVENT_TYPES = new Set(EVENT_TYPE_OPTIONS.map((o) => o.value));

export function EventsList() {
  const { clubId } = useParams();
  const navigate = useNavigate();
  const auth = useContext(AuthContext);
  const { addToast } = useToast();

  const [events, setEvents] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [templates, setTemplates] = useState([]);
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeView, setActiveView] = useState('list'); // 'list' | 'calendar'
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creatingEvent, setCreatingEvent] = useState(false);

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    eventType: 'WORKSHOP',
    startDate: '',
    endDate: '',
    venueName: '',
    estimatedBudget: 500,
    expectedAttendance: 50,
    templateId: '',
  });

  const canCreateEvents =
    !auth?.user || Boolean(auth.hasClubCapability?.('events.create', clubId));

  const listRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.event-item-card'), {
        opacity: [0, 1],
        translateY: [6, 0],
        duration: 300,
        delay: (el, i) => i * 30,
        ease: 'easeOutQuad',
      });
    },
    [filterStatus, events.length, activeView]
  );

  const fetchEvents = useCallback(
    async (signal) => {
      if (!clubId) return;
      try {
        setLoading(true);
        setErrorMessage('');
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '20');
        if (filterStatus !== 'ALL') params.set('status', filterStatus);

        const [eventsJson, tmplJson] = await Promise.all([
          apiClient.get(`/api/v1/clubs/${clubId}/events?${params.toString()}`, { signal }),
          apiClient.get('/api/v1/event-templates', { signal }).catch(() => null),
        ]);

        setEvents(Array.isArray(eventsJson?.data?.events) ? eventsJson.data.events : []);
        setPagination(eventsJson?.data?.pagination || null);
        if (tmplJson?.data?.templates) {
          setTemplates(Array.isArray(tmplJson.data.templates) ? tmplJson.data.templates : []);
        }
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setEvents([]);
        setErrorMessage(getApiErrorMessage(err, 'Failed to load club events.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, filterStatus, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchEvents(controller.signal);
    return () => controller.abort();
  }, [fetchEvents]);

  const handleStatusChange = (status) => {
    setPage(1);
    setFilterStatus(status);
  };

  const handleCreateEvent = async (e) => {
    e.preventDefault();
    if (creatingEvent) return;
    try {
      setCreatingEvent(true);
      const effectiveEndDate = formData.endDate || formData.startDate;
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/events`, {
        ...formData,
        eventType: VALID_EVENT_TYPES.has(formData.eventType) ? formData.eventType : 'OTHER',
        endDate: effectiveEndDate,
      });

      addToast(`Event "${json.data.event.title}" created successfully!`, 'success');
      setShowCreateModal(false);
      navigate(`/clubs/${clubId}/events/${json.data.event._id}`);
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create event'), 'error');
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleTemplateChange = (e) => {
    const tmplId = e.target.value;
    const tmpl = templates.find((t) => t._id === tmplId);
    if (tmpl) {
      setFormData((prev) => ({
        ...prev,
        templateId: tmplId,
        eventType: VALID_EVENT_TYPES.has(tmpl.eventType) ? tmpl.eventType : 'OTHER',
        description: tmpl.defaultDescription || '',
        title: `${tmpl.name}`,
      }));
    } else {
      setFormData((prev) => ({ ...prev, templateId: '' }));
    }
  };

  const statusVariants = {
    DRAFT: 'draft',
    PROPOSED: 'proposed',
    APPROVED: 'approved',
    PLANNING: 'planning',
    IN_PROGRESS: 'inProgress',
    COMPLETED: 'completed',
    ARCHIVED: 'archived',
  };

  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      const q = searchQuery.toLowerCase().trim();
      if (!q) return true;
      return (
        (e.title && e.title.toLowerCase().includes(q)) ||
        (e.description && e.description.toLowerCase().includes(q)) ||
        (e.venueName && e.venueName.toLowerCase().includes(q))
      );
    });
  }, [events, searchQuery]);

  return (
    <div ref={listRef} className="space-y-6">
      <PageHeader
        title="Event Execution Workspace"
        subtitle="Manage end-to-end event lifecycles, assign tasks, and capture historical outcomes"
        actions={
          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-border bg-subtle p-0.5">
              <button
                type="button"
                onClick={() => setActiveView('list')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
                  activeView === 'list'
                    ? 'bg-surface text-forest-800 shadow-subtle'
                    : 'text-charcoal-600 hover:text-charcoal-900'
                }`}
              >
                <ListIcon className="w-3.5 h-3.5" /> Grid
              </button>
              <button
                type="button"
                onClick={() => setActiveView('calendar')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
                  activeView === 'calendar'
                    ? 'bg-surface text-forest-800 shadow-subtle'
                    : 'text-charcoal-600 hover:text-charcoal-900'
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" /> Timeline
              </button>
            </div>
            {canCreateEvents && (
              <Button size="sm" onClick={() => setShowCreateModal(true)}>
                <Plus className="w-4 h-4" /> New Event Proposal
              </Button>
            )}
          </div>
        }
      />

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-1 overflow-x-auto text-xs font-medium">
          {['ALL', 'DRAFT', 'PROPOSED', 'APPROVED', 'PLANNING', 'COMPLETED'].map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => handleStatusChange(status)}
              className={`px-3 py-1.5 rounded transition-colors whitespace-nowrap ${
                filterStatus === status
                  ? 'bg-forest-700 text-white font-semibold'
                  : 'text-charcoal-600 hover:bg-subtle hover:text-charcoal-900'
              }`}
            >
              {status.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-charcoal-400 absolute left-2.5 top-2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search events…"
            className="text-xs rounded border border-border bg-surface pl-8 pr-3 py-1.5 text-charcoal-800 placeholder-charcoal-400 focus:outline-none focus:border-forest-700 w-44"
          />
        </div>
      </div>

      {/* Events Presentation */}
      {loading ? (
        <Card className="text-center py-12 text-xs text-charcoal-500 font-medium">
          Loading events…
        </Card>
      ) : errorMessage ? (
        <Card role="alert" className="text-center py-10 space-y-3">
          <AlertTriangle className="w-8 h-8 text-red-500 mx-auto" />
          <p className="text-xs text-charcoal-700 font-medium">{errorMessage}</p>
          <Button size="sm" variant="outline" onClick={() => fetchEvents()}>
            Retry
          </Button>
        </Card>
      ) : filteredEvents.length === 0 ? (
        <Card className="text-center py-12">
          <Calendar className="w-10 h-10 text-charcoal-300 mx-auto mb-2" />
          <h4 className="text-sm font-semibold text-charcoal-900">No events found</h4>
          <p className="text-xs text-charcoal-500 max-w-sm mx-auto mt-1 mb-4">
            No events match the selected status or search filter. Click “New Event Proposal” to create one.
          </p>
          {canCreateEvents && (
            <Button size="sm" onClick={() => setShowCreateModal(true)}>
              <Plus className="w-4 h-4" /> Create Event
            </Button>
          )}
        </Card>
      ) : activeView === 'list' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredEvents.map((event) => (
            <Card
              key={event._id}
              hover
              onClick={() => navigate(`/clubs/${clubId}/events/${event._id}`)}
              className="event-item-card cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <Badge variant={statusVariants[event.status] || 'default'} size="sm">
                    {event.status}
                  </Badge>
                  <span className="text-xs text-charcoal-500 font-medium">
                    {event.eventType}
                  </span>
                </div>

                <h3 className="text-sm font-bold text-charcoal-900 hover:text-forest-700 transition-colors line-clamp-1">
                  {event.title}
                </h3>
                <p className="text-xs text-charcoal-600 line-clamp-2 mt-1 mb-4">
                  {event.description || 'No description provided.'}
                </p>

                <div className="space-y-1.5 text-xs text-charcoal-500 border-t border-border pt-3">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-forest-700 flex-shrink-0" />
                    <span>
                      {event.startDate ? new Date(event.startDate).toLocaleDateString() : 'Date TBD'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-charcoal-400 flex-shrink-0" />
                    <span className="truncate">{event.venueName || 'Venue Unassigned'}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <DollarSign className="w-3.5 h-3.5 text-charcoal-400 flex-shrink-0" />
                    <span>Budget: ${event.estimatedBudget || 0}</span>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-border flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <Avatar
                    name={event.leadOrganizerId?.fullName || 'Lead'}
                    size="sm"
                    src={event.leadOrganizerId?.avatarUrl}
                  />
                  <span className="text-charcoal-700 truncate max-w-[120px]">
                    {event.leadOrganizerId?.fullName?.split(' ')[0] || 'Lead'}
                  </span>
                </div>
                <span className="text-forest-700 font-medium flex items-center gap-1">
                  Workspace <ArrowRight className="w-3 h-3" />
                </span>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card className="p-4 space-y-3">
          {[...filteredEvents]
            .sort((a, b) => new Date(a.startDate) - new Date(b.startDate))
            .map((event) => (
              <div
                key={event._id}
                onClick={() => navigate(`/clubs/${clubId}/events/${event._id}`)}
                className="p-3.5 rounded-lg border border-border bg-surface hover:border-forest-600 transition-colors cursor-pointer flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded bg-subtle border border-border flex flex-col items-center justify-center text-charcoal-800 flex-shrink-0">
                    <span className="text-[10px] font-bold text-forest-700">
                      {event.startDate
                        ? new Date(event.startDate).toLocaleString('default', { month: 'short' })
                        : 'TBD'}
                    </span>
                    <span className="text-sm font-bold leading-none">
                      {event.startDate ? new Date(event.startDate).getDate() : '--'}
                    </span>
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-charcoal-900">{event.title}</h4>
                    <span className="text-[11px] text-charcoal-500 block">
                      {event.venueName || 'Venue TBD'} · {event.eventType}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Badge variant={statusVariants[event.status] || 'default'} size="sm">
                    {event.status}
                  </Badge>
                  <ArrowRight className="w-3.5 h-3.5 text-charcoal-400" />
                </div>
              </div>
            ))}
        </Card>
      )}

      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-charcoal-600 pt-2">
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

      {/* Create Event Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => !creatingEvent && setShowCreateModal(false)}
        title="Create New Event or Project"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleCreateEvent} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-charcoal-700 mb-1 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-forest-700" /> Start from Reusable Template
            </label>
            <select
              value={formData.templateId}
              onChange={handleTemplateChange}
              className="w-full text-xs rounded border border-border bg-subtle px-3 py-2 text-charcoal-800 focus:outline-none focus:border-forest-700"
            >
              <option value="">-- Blank Event Template --</option>
              {templates.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.name} ({t.eventType})
                </option>
              ))}
            </select>
          </div>

          <Input
            label="Event Title"
            value={formData.title}
            onChange={(e) => setFormData({ ...formData, title: e.target.value })}
            placeholder="e.g. Cloud Security Summit"
            required
          />

          <Textarea
            label="Event Description & Objectives"
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            placeholder="Provide context, target student audience, and agenda outline..."
            rows={3}
            required
          />

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Event Type"
              value={formData.eventType}
              onChange={(e) => setFormData({ ...formData, eventType: e.target.value })}
              options={EVENT_TYPE_OPTIONS}
            />
            <Input
              label="Venue / Campus Room"
              value={formData.venueName}
              onChange={(e) => setFormData({ ...formData, venueName: e.target.value })}
              placeholder="e.g. CS Lab 301, Main Auditorium"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Start Date & Time"
              type="datetime-local"
              value={formData.startDate}
              onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
              required
            />
            <Input
              label="End Date & Time"
              type="datetime-local"
              value={formData.endDate}
              onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Estimated Budget ($)"
              type="number"
              value={formData.estimatedBudget}
              onChange={(e) =>
                setFormData({ ...formData, estimatedBudget: parseFloat(e.target.value) || 0 })
              }
              required
            />
            <Input
              label="Expected Attendance"
              type="number"
              value={formData.expectedAttendance}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  expectedAttendance: parseInt(e.target.value, 10) || 0,
                })
              }
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={creatingEvent}
              onClick={() => setShowCreateModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={creatingEvent}>
              {creatingEvent ? 'Creating…' : 'Create Event'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
