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
  FolderKanban,
  Plus,
  Search,
  AlertTriangle,
  Calendar,
  ArrowRight,
} from 'lucide-react';

function projectBadgeVariant(status) {
  switch (status) {
    case 'ACTIVE':
    case 'COMPLETED':
      return 'approved';
    case 'PLANNED':
      return 'planning';
    case 'ON_HOLD':
      return 'proposed';
    case 'CANCELLED':
      return 'urgent';
    case 'ARCHIVED':
    default:
      return 'archived';
  }
}

export function ProjectsList() {
  const { clubId } = useParams();
  const { user, hasClubCapability } = useAuth();
  const { addToast } = useToast();

  const isCampusAdmin = user?.campusRole === 'CAMPUS_ADMIN';
  const canCreateProject = !isCampusAdmin && hasClubCapability?.('projects.create', clubId);

  const [projects, setProjects] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [termFilter, setTermFilter] = useState('');
  const [page, setPage] = useState(1);

  const [departments, setDepartments] = useState([]);
  const [positions, setPositions] = useState([]);
  const [members, setMembers] = useState([]);
  const [terms, setTerms] = useState([]);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [form, setForm] = useState({
    title: '',
    description: '',
    objectives: '',
    expectedOutcomes: '',
    priority: 'MEDIUM',
    status: 'PLANNED',
    ownerId: '',
    ownerPositionId: '',
    departmentId: '',
    academicTermId: '',
    startDate: '',
    targetDate: '',
  });

  const loadProjects = useCallback(
    async (signal) => {
      try {
        setLoading(true);
        setErrorMsg('');
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '12');
        if (appliedSearch) params.set('search', appliedSearch);
        if (statusFilter !== 'ALL') params.set('status', statusFilter);
        if (priorityFilter !== 'ALL') params.set('priority', priorityFilter);
        if (departmentFilter) params.set('departmentId', departmentFilter);
        if (termFilter) params.set('academicTermId', termFilter);

        const json = await apiClient.get(`/api/v1/clubs/${clubId}/projects?${params.toString()}`, {
          signal,
        });
        setProjects(Array.isArray(json?.data?.projects) ? json.data.projects : []);
        setPagination(json?.data?.pagination || null);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setErrorMsg(getApiErrorMessage(err, 'Failed to load club projects.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, page, appliedSearch, statusFilter, priorityFilter, departmentFilter, termFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadProjects(controller.signal);
    return () => controller.abort();
  }, [loadProjects]);

  useEffect(() => {
    let active = true;
    async function loadMeta() {
      try {
        const [clubJson, membersJson] = await Promise.all([
          apiClient.get(`/api/v1/clubs/${clubId}`).catch(() => null),
          apiClient.get(`/api/v1/clubs/${clubId}/members?limit=100&status=ACTIVE`).catch(() => null),
        ]);
        if (!active) return;
        if (clubJson?.data) {
          setDepartments(clubJson.data.departments || []);
          setPositions(clubJson.data.positions || []);
          const campusId = clubJson.data.club?.campusId?._id || clubJson.data.club?.campusId;
          if (campusId) {
            const termsJson = await apiClient
              .get(`/api/v1/campuses/${campusId}/terms`)
              .catch(() => null);
            if (active && termsJson?.data?.terms) {
              setTerms(termsJson.data.terms);
            }
          }
        }
        if (membersJson?.data?.members) {
          setMembers(membersJson.data.members);
        }
      } catch {
        // Non-fatal metadata fetch
      }
    }
    if (clubId) loadMeta();
    return () => {
      active = false;
    };
  }, [clubId]);

  const handleOpenCreateModal = () => {
    setCreateError('');
    setForm({
      title: '',
      description: '',
      objectives: '',
      expectedOutcomes: '',
      priority: 'MEDIUM',
      status: 'PLANNED',
      ownerId: user?._id || '',
      ownerPositionId: '',
      departmentId: '',
      academicTermId: '',
      startDate: '',
      targetDate: '',
    });
    setShowCreateModal(true);
  };

  const handleCreateProject = async (e) => {
    e.preventDefault();
    if (creating) return;
    setCreateError('');

    if (form.startDate && form.targetDate && new Date(form.targetDate) < new Date(form.startDate)) {
      setCreateError('Target completion date must be on or after the start date.');
      return;
    }

    try {
      setCreating(true);
      await apiClient.post(`/api/v1/clubs/${clubId}/projects`, {
        title: form.title.trim(),
        description: form.description,
        objectives: form.objectives,
        expectedOutcomes: form.expectedOutcomes,
        priority: form.priority,
        status: form.status,
        ownerId: form.ownerId || user?._id,
        ownerPositionId: form.ownerPositionId || null,
        departmentId: form.departmentId || null,
        ...(form.academicTermId ? { academicTermId: form.academicTermId } : {}),
        startDate: form.startDate ? new Date(form.startDate).toISOString() : null,
        targetDate: form.targetDate ? new Date(form.targetDate).toISOString() : null,
      });

      addToast('Project created successfully.', 'success');
      setShowCreateModal(false);
      setPage(1);
      await loadProjects();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Unable to create project.');
      setCreateError(msg);
      addToast(msg, 'error');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects & Initiatives"
        subtitle="Track multi-week initiatives, milestone accountability, linked events, and deliverables"
        badge={
          <Badge variant="planning" size="md">
            {pagination?.total ?? projects.length} Projects
          </Badge>
        }
        actions={
          canCreateProject && (
            <Button size="sm" onClick={handleOpenCreateModal}>
              <Plus className="w-4 h-4" /> New Project
            </Button>
          )
        }
      />

      {/* Search & Filters */}
      <Card className="p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div className="md:col-span-2 flex items-end gap-2">
            <div className="flex-1">
              <Input
                label="Search Projects"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by project title…"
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
            label="Status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: 'All Statuses', value: 'ALL' },
              { label: 'Planned', value: 'PLANNED' },
              { label: 'Active', value: 'ACTIVE' },
              { label: 'On Hold', value: 'ON_HOLD' },
              { label: 'Completed', value: 'COMPLETED' },
              { label: 'Cancelled', value: 'CANCELLED' },
              { label: 'Archived', value: 'ARCHIVED' },
            ]}
          />

          <Select
            label="Priority"
            value={priorityFilter}
            onChange={(e) => {
              setPriorityFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: 'All Priorities', value: 'ALL' },
              { label: 'Urgent', value: 'URGENT' },
              { label: 'High', value: 'HIGH' },
              { label: 'Medium', value: 'MEDIUM' },
              { label: 'Low', value: 'LOW' },
            ]}
          />

          <Select
            label="Department"
            value={departmentFilter}
            onChange={(e) => {
              setDepartmentFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: 'All Departments', value: '' },
              ...departments.map((d) => ({ label: d.name, value: d._id })),
            ]}
          />
        </div>

        {terms.length > 0 && (
          <div className="w-full sm:w-64">
            <Select
              label="Academic Term"
              value={termFilter}
              onChange={(e) => {
                setTermFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { label: 'All Terms', value: '' },
                ...terms.map((t) => ({ label: t.name, value: t._id })),
              ]}
            />
          </div>
        )}
      </Card>

      {loading ? (
        <Card className="p-10 text-center text-xs text-charcoal-500">Loading club projects…</Card>
      ) : errorMsg ? (
        <Card role="alert" className="p-8 text-center space-y-3 text-xs">
          <AlertTriangle className="w-7 h-7 text-red-600 mx-auto" />
          <p className="text-red-700 font-medium">{errorMsg}</p>
          <Button size="sm" variant="outline" onClick={() => loadProjects()}>
            Retry
          </Button>
        </Card>
      ) : projects.length === 0 ? (
        <Card className="p-12 text-center space-y-3 text-xs text-charcoal-500">
          <FolderKanban className="w-8 h-8 text-charcoal-400 mx-auto" />
          <p>No projects match your current filters.</p>
          {canCreateProject && (
            <Button size="sm" onClick={handleOpenCreateModal}>
              <Plus className="w-3.5 h-3.5" /> Create First Project
            </Button>
          )}
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {projects.map((proj) => {
            const prog = proj.progress || {};
            const hasOverdue = (prog.overdueMilestones || 0) + (prog.overdueTasks || 0) > 0;
            return (
              <Card key={proj._id} className="flex flex-col justify-between space-y-4">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-heading text-sm font-bold text-charcoal-900 leading-snug">
                      {proj.title}
                    </h3>
                    <Badge variant={projectBadgeVariant(proj.status)} size="sm">
                      {proj.status}
                    </Badge>
                  </div>

                  <p className="text-xs text-charcoal-600 line-clamp-2">
                    {proj.description || 'No description provided.'}
                  </p>

                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <Badge
                      variant={
                        proj.priority === 'URGENT'
                          ? 'urgent'
                          : proj.priority === 'HIGH'
                          ? 'high'
                          : 'medium'
                      }
                      size="sm"
                    >
                      {proj.priority}
                    </Badge>
                    {proj.departmentId?.name && (
                      <Badge variant="default" size="sm">
                        {proj.departmentId.name}
                      </Badge>
                    )}
                    {proj.ownerPositionId?.name && (
                      <Badge variant="planning" size="sm">
                        {proj.ownerPositionId.name}
                      </Badge>
                    )}
                    {hasOverdue && (
                      <Badge variant="urgent" size="sm">
                        {(prog.overdueMilestones || 0) + (prog.overdueTasks || 0)} Overdue
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="space-y-3 pt-2 border-t border-border text-xs">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-charcoal-600">
                      <span>
                        Milestones: {prog.milestonesCompleted ?? 0}/{prog.milestonesTotal ?? 0} ·
                        Tasks: {prog.tasksDone ?? 0}/{prog.tasksTotal ?? 0}
                      </span>
                      <span className="font-bold text-forest-800">{prog.progressPercent ?? 0}%</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-subtle overflow-hidden">
                      <div
                        className="h-full bg-forest-700 rounded-full transition-all"
                        style={{ width: `${prog.progressPercent ?? 0}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-charcoal-500">
                    <span className="truncate">
                      Owner: <strong className="text-charcoal-800">{proj.ownerId?.fullName || 'Member'}</strong>
                    </span>
                    <span className="flex items-center gap-1 whitespace-nowrap">
                      <Calendar className="w-3 h-3" />
                      {proj.targetDate ? new Date(proj.targetDate).toLocaleDateString() : 'Open End'}
                    </span>
                  </div>

                  <Link to={`/clubs/${clubId}/projects/${proj._id}`} className="block">
                    <Button size="sm" variant="outline" className="w-full">
                      Open Project Workspace <ArrowRight className="w-3.5 h-3.5" />
                    </Button>
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <PaginationBar pagination={pagination} onPageChange={(p) => setPage(p)} itemLabel="projects" />

      {/* Create Project Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => !creating && setShowCreateModal(false)}
        title="Create Organization Project"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleCreateProject} className="space-y-4 text-xs">
          {createError && (
            <div role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-red-700">
              {createError}
            </div>
          )}

          <Input
            label="Project Title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="e.g. Spring Technical Summit 2027"
            required
          />

          <Textarea
            label="Description"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Scope, key stakeholders, and core deliverables…"
            rows={3}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Textarea
              label="Objectives"
              value={form.objectives}
              onChange={(e) => setForm({ ...form, objectives: e.target.value })}
              placeholder="Primary measurable goals"
              rows={2}
            />
            <Textarea
              label="Expected Outcomes"
              value={form.expectedOutcomes}
              onChange={(e) => setForm({ ...form, expectedOutcomes: e.target.value })}
              placeholder="Deliverables left behind for continuity"
              rows={2}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Priority"
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}
              options={[
                { label: 'Low', value: 'LOW' },
                { label: 'Medium', value: 'MEDIUM' },
                { label: 'High', value: 'HIGH' },
                { label: 'Urgent', value: 'URGENT' },
              ]}
            />
            <Select
              label="Initial Status"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              options={[
                { label: 'Planned', value: 'PLANNED' },
                { label: 'Active', value: 'ACTIVE' },
              ]}
            />
            <Select
              label="Department (Optional)"
              value={form.departmentId}
              onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
              options={[
                { label: 'Org-wide', value: '' },
                ...departments.map((d) => ({ label: d.name, value: d._id })),
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Responsible Owner"
              value={form.ownerId}
              onChange={(e) => setForm({ ...form, ownerId: e.target.value })}
              options={[
                { label: 'Me (Current User)', value: user?._id || '' },
                ...members
                  .filter((m) => (m.userId?._id || m.userId) !== user?._id)
                  .map((m) => ({
                    label: m.userId?.fullName || m.userId?.email || 'Member',
                    value: m.userId?._id || m.userId,
                  })),
              ]}
            />
            <Select
              label="Owner Position (Optional)"
              value={form.ownerPositionId}
              onChange={(e) => setForm({ ...form, ownerPositionId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...positions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Start Date"
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
            />
            <Input
              label="Target Completion Date"
              type="date"
              value={form.targetDate}
              onChange={(e) => setForm({ ...form, targetDate: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" disabled={creating} onClick={() => setShowCreateModal(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={creating}>
              {creating ? 'Creating…' : 'Create Project'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
