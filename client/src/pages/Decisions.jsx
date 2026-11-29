import React, { useState, useEffect, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PageHeader } from '../components/layout/PageHeader';
import { PaginationBar } from '../components/ui/PaginationBar';
import { useAnimeScope } from '../hooks/useAnimeScope';
import { CheckSquare, Plus, Calendar, Users, CheckCircle2, AlertTriangle } from 'lucide-react';

export function Decisions() {
  const { clubId } = useParams();
  const { addToast } = useToast();

  const [decisions, setDecisions] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);

  const [formData, setFormData] = useState({
    title: '',
    summary: '',
    meetingDate: new Date().toISOString().split('T')[0],
    attendees: 'Sarah Jenkins, Alex Rivera, David Kalu',
    outcome: 'APPROVED',
    projectId: '',
    meetingId: '',
  });
  const [projects, setProjects] = useState([]);
  const [meetings, setMeetings] = useState([]);

  const cardsRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.decision-card'), {
        opacity: [0, 1],
        translateY: [6, 0],
        duration: 300,
        delay: (el, i) => i * 30,
        ease: 'easeOutQuad',
      });
    },
    [decisions.length]
  );

  const fetchDecisions = useCallback(
    async (signal) => {
      if (!clubId) return;
      try {
        setLoading(true);
        setErrorMessage('');
        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/decisions?page=${page}&limit=20`,
          { signal }
        );
        setDecisions(Array.isArray(json?.data?.decisions) ? json.data.decisions : []);
        setPagination(json?.data?.pagination || null);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setDecisions([]);
        setErrorMessage(getApiErrorMessage(err, 'Failed to load executive decisions.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDecisions(controller.signal);
    return () => controller.abort();
  }, [fetchDecisions]);

  const handleRecordDecision = async (e) => {
    e.preventDefault();
    try {
      const attendeesList = formData.attendees
        .split(',')
        .map((a) => ({ name: a.trim() }))
        .filter((a) => a.name);

      await apiClient.post(`/api/v1/clubs/${clubId}/decisions`, {
        title: formData.title,
        summary: formData.summary,
        meetingDate: formData.meetingDate,
        attendees: attendeesList,
        outcome: formData.outcome,
        ...(formData.projectId ? { projectId: formData.projectId } : {}),
        ...(formData.meetingId ? { meetingId: formData.meetingId } : {}),
      });

      addToast('Executive decision recorded in official minutes', 'success');
      setShowAddModal(false);
      setFormData({
        title: '',
        summary: '',
        meetingDate: new Date().toISOString().split('T')[0],
        attendees: '',
        outcome: 'APPROVED',
        projectId: '',
        meetingId: '',
      });
      setPage(1);
      await fetchDecisions();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to record decision'), 'error');
    }
  };

  return (
    <div ref={cardsRef} className="space-y-6">
      <PageHeader
        title="Executive Decisions & Minutes"
        subtitle="Official governance resolutions, voting records, and executive board action items"
        actions={
          <Button
            size="sm"
            onClick={async () => {
              setShowAddModal(true);
              const [pJson, mJson] = await Promise.all([
                apiClient.get(`/api/v1/clubs/${clubId}/projects?limit=50`).catch(() => null),
                apiClient.get(`/api/v1/clubs/${clubId}/meetings?limit=50`).catch(() => null),
              ]);
              if (pJson?.data?.projects) setProjects(pJson.data.projects);
              if (mJson?.data?.meetings) setMeetings(mJson.data.meetings);
            }}
          >
            <Plus className="w-4 h-4" /> Record Board Decision
          </Button>
        }
      />

      {loading ? (
        <Card className="text-center py-12 text-xs text-charcoal-400">
          Loading executive decisions...
        </Card>
      ) : errorMessage ? (
        <Card className="text-center py-10 space-y-2">
          <AlertTriangle className="w-5 h-5 text-coral-600 mx-auto" />
          <p className="text-xs text-coral-700">{errorMessage}</p>
          <Button size="sm" variant="outline" onClick={() => fetchDecisions()}>
            Retry
          </Button>
        </Card>
      ) : decisions.length === 0 ? (
        <Card className="text-center py-12 text-xs text-charcoal-400">
          No executive decisions recorded yet.
        </Card>
      ) : (
        <div className="space-y-4">
          {decisions.map((d) => (
            <Card key={d._id} className="decision-card">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-border mb-3">
                <div className="flex items-center gap-2">
                  <CheckSquare className="w-4 h-4 text-forest-700" />
                  <h3 className="text-sm font-bold text-charcoal-900">{d.title}</h3>
                  <Badge variant="approved" size="sm">
                    {d.outcome}
                  </Badge>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-charcoal-500">
                  <Calendar className="w-3.5 h-3.5 text-charcoal-400" />
                  <span>Meeting: {new Date(d.meetingDate).toLocaleDateString()}</span>
                </div>
              </div>

              <p className="text-xs text-charcoal-700 leading-relaxed mb-4">{d.summary}</p>

              {(d.projectId?.title || d.meetingId?.title) && (
                <div className="flex flex-wrap gap-2 mb-3 text-[11px]">
                  {d.projectId?.title && (
                    <Link to={`/clubs/${clubId}/projects/${d.projectId._id}`}>
                      <Badge variant="planning" size="sm">Project: {d.projectId.title}</Badge>
                    </Link>
                  )}
                  {d.meetingId?.title && (
                    <Link to={`/clubs/${clubId}/meetings/${d.meetingId._id}`}>
                      <Badge variant="default" size="sm">Meeting: {d.meetingId.title}</Badge>
                    </Link>
                  )}
                </div>
              )}

              {d.attendees && d.attendees.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-charcoal-500 mb-3">
                  <Users className="w-3.5 h-3.5 text-charcoal-400" />
                  <span className="font-semibold text-charcoal-700">Attendees:</span>
                  <div className="flex flex-wrap gap-1">
                    {d.attendees.map((att, idx) => (
                      <span key={idx} className="bg-subtle px-2 py-0.5 rounded text-[11px] text-charcoal-700">
                        {att.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {d.actionItems && d.actionItems.length > 0 && (
                <div className="bg-subtle/70 rounded p-3 text-xs space-y-1.5 border border-border">
                  <span className="font-semibold text-charcoal-800 block text-xs">
                    Follow-Up Action Items:
                  </span>
                  {d.actionItems.map((act, i) => (
                    <div key={i} className="flex items-center justify-between text-charcoal-700">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3 h-3 text-forest-700" /> {act.task}
                      </span>
                      {act.owner && <span className="text-[11px] text-charcoal-400">Owner: {act.owner}</span>}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <PaginationBar
        pagination={pagination}
        onPageChange={(nextPage) => setPage(nextPage)}
        itemLabel="decisions"
      />

      {/* Record Decision Modal */}
      <Modal isOpen={showAddModal} onClose={() => setShowAddModal(false)} title="Record Executive Board Decision">
        <form onSubmit={handleRecordDecision} className="space-y-4">
          <Input
            label="Decision / Agenda Title"
            value={formData.title}
            onChange={(e) => setFormData({ ...formData, title: e.target.value })}
            placeholder="e.g. Approval of Hackathon Budget Allocation"
            required
          />

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Meeting Date"
              type="date"
              value={formData.meetingDate}
              onChange={(e) => setFormData({ ...formData, meetingDate: e.target.value })}
              required
            />
            <Input
              label="Vote Outcome"
              value={formData.outcome}
              onChange={(e) => setFormData({ ...formData, outcome: e.target.value })}
              placeholder="e.g. APPROVED (4-0)"
            />
          </div>

          <Input
            label="Attendees Present (Comma separated)"
            value={formData.attendees}
            onChange={(e) => setFormData({ ...formData, attendees: e.target.value })}
            placeholder="Sarah Jenkins, Alex Rivera, David Kalu"
          />

          {(projects.length > 0 || meetings.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Linked Project (Optional)"
                value={formData.projectId}
                onChange={(e) => setFormData({ ...formData, projectId: e.target.value })}
                options={[
                  { label: 'None', value: '' },
                  ...projects.map((p) => ({ label: p.title, value: p._id })),
                ]}
              />
              <Select
                label="Originating Meeting (Optional)"
                value={formData.meetingId}
                onChange={(e) => setFormData({ ...formData, meetingId: e.target.value })}
                options={[
                  { label: 'None', value: '' },
                  ...meetings.map((m) => ({ label: m.title, value: m._id })),
                ]}
              />
            </div>
          )}

          <Textarea
            label="Resolution Summary"
            value={formData.summary}
            onChange={(e) => setFormData({ ...formData, summary: e.target.value })}
            placeholder="Document the exact resolution and rationale..."
            rows={5}
            required
          />

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowAddModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Log Official Resolution</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
