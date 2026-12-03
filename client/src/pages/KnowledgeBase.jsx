import React, { useState, useEffect, useCallback, useContext } from 'react';
import { useParams } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { isAttachmentsEnabled } from '../lib/features';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Input, Textarea } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { PageHeader } from '../components/layout/PageHeader';
import { PaginationBar } from '../components/ui/PaginationBar';
import { AttachmentManager } from '../components/attachments/AttachmentManager';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  Search,
  Plus,
  History,
  Tag,
  ShieldAlert,
  AlertTriangle,
  Eye,
  CheckCircle2,
} from 'lucide-react';

function getKnowledgeReviewMeta(item) {
  if (!item) return { label: 'Unverified', variant: 'default' };
  const intervalDays = Number(item.reviewIntervalDays) || 180;
  if (!item.lastReviewedAt) {
    return { label: 'Needs Review', variant: 'proposed', intervalDays };
  }
  const reviewedMs = new Date(item.lastReviewedAt).getTime();
  const expiresMs = reviewedMs + intervalDays * 24 * 60 * 60 * 1000;
  if (Date.now() > expiresMs) {
    return { label: 'Review Stale', variant: 'urgent', intervalDays };
  }
  return { label: 'Reviewed Current', variant: 'approved', intervalDays };
}

export function KnowledgeBase() {
  const { clubId } = useParams();
  const auth = useContext(AuthContext);
  const { addToast } = useToast();

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [selectedItem, setSelectedItem] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  // Revisions state (normalized KnowledgeRevision endpoint)
  const [revisions, setRevisions] = useState([]);
  const [revPagination, setRevPagination] = useState(null);
  const [revPage, setRevPage] = useState(1);
  const [revLoading, setRevLoading] = useState(false);
  const [selectedSnapshot, setSelectedSnapshot] = useState(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showVersionModal, setShowVersionModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [reviewingId, setReviewingId] = useState(null);
  const [clubPositions, setClubPositions] = useState([]);
  const [clubDepartments, setClubDepartments] = useState([]);

  const [createForm, setCreateForm] = useState({
    title: '',
    category: 'SOP',
    content: '',
    tags: '',
    ownerPositionId: '',
    departmentId: '',
    reviewIntervalDays: 180,
  });

  const [editForm, setEditForm] = useState({
    content: '',
    changeSummary: '',
    ownerPositionId: '',
    departmentId: '',
    reviewIntervalDays: 180,
  });

  const isCampusAdmin = auth?.user?.campusRole === 'CAMPUS_ADMIN';
  const canCreateKnowledge =
    !auth?.user ||
    (!isCampusAdmin && Boolean(auth.hasClubCapability?.('knowledge.create', clubId)));
  const canEditKnowledge =
    !auth?.user ||
    (!isCampusAdmin && Boolean(auth.hasClubCapability?.('knowledge.edit', clubId)));
  const canDeleteAttachments =
    !auth?.user ||
    (!isCampusAdmin &&
      (Boolean(auth.hasClubCapability?.('knowledge.delete', clubId)) ||
        Boolean(auth.hasClubCapability?.('knowledge.edit', clubId))));

  const listRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.knowledge-item-card'), {
        opacity: [0, 1],
        translateY: [6, 0],
        duration: 300,
        delay: (el, i) => i * 30,
        ease: 'easeOutQuad',
      });
    },
    [categoryFilter, items.length]
  );

  const fetchKnowledge = useCallback(
    async (signal) => {
      if (!clubId) return;
      try {
        setLoading(true);
        setErrorMessage('');
        const params = new URLSearchParams({
          page: String(page),
          limit: '20',
        });
        if (categoryFilter !== 'ALL') params.append('category', categoryFilter);
        if (submittedSearch) params.append('search', submittedSearch);

        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/knowledge?${params.toString()}`,
          { signal }
        );
        const fetchedItems = Array.isArray(json?.data?.items) ? json.data.items : [];
        setItems(fetchedItems);
        setPagination(json?.data?.pagination || null);
        if (fetchedItems.length > 0) {
          setSelectedItem((prev) =>
            prev ? fetchedItems.find((i) => i._id === prev._id) || fetchedItems[0] : fetchedItems[0]
          );
        } else {
          setSelectedItem(null);
        }
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setItems([]);
        setErrorMessage(getApiErrorMessage(err, 'Failed to load knowledge documents.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, categoryFilter, submittedSearch, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchKnowledge(controller.signal);
    return () => controller.abort();
  }, [fetchKnowledge]);

  const fetchRevisions = useCallback(
    async (itemId, targetPage) => {
      if (!clubId || !itemId) return;
      try {
        setRevLoading(true);
        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/knowledge/${itemId}/revisions?page=${targetPage}&limit=10`
        );
        setRevisions(Array.isArray(json?.data?.revisions) ? json.data.revisions : []);
        setRevPagination(json?.data?.pagination || null);
      } catch (err) {
        addToast(getApiErrorMessage(err, 'Unable to load revision history.'), 'error');
      } finally {
        setRevLoading(false);
      }
    },
    [clubId, addToast]
  );

  useEffect(() => {
    if (showVersionModal && selectedItem?._id) {
      fetchRevisions(selectedItem._id, revPage);
    }
  }, [showVersionModal, selectedItem?._id, revPage, fetchRevisions]);

  const handleOpenHistory = () => {
    setSelectedSnapshot(null);
    setRevPage(1);
    setShowVersionModal(true);
  };

  const handleLoadSnapshot = async (rev) => {
    if (!selectedItem?._id) return;
    try {
      setSnapshotLoading(true);
      const revIdentifier = rev._id || rev.version;
      const json = await apiClient.get(
        `/api/v1/clubs/${clubId}/knowledge/${selectedItem._id}/revisions/${revIdentifier}`
      );
      setSelectedSnapshot(json?.data?.revision || null);
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Unable to load historical snapshot.'), 'error');
    } finally {
      setSnapshotLoading(false);
    }
  };

  const handleCategoryChange = (cat) => {
    setPage(1);
    setCategoryFilter(cat);
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    setSubmittedSearch(searchQuery.trim());
  };

  const loadStructureLookups = useCallback(async () => {
    if (!clubId) return;
    try {
      const json = await apiClient.get(`/api/v1/clubs/${clubId}/structure`);
      setClubPositions((json?.data?.positions || []).filter((p) => p.isActive !== false));
      setClubDepartments((json?.data?.departments || []).filter((d) => d.isActive !== false));
    } catch {
      // Optional owner lookups
    }
  }, [clubId]);

  const handleMarkReviewed = async (item) => {
    if (!item?._id || reviewingId) return;
    try {
      setReviewingId(item._id);
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/knowledge/${item._id}/review`);
      const updated = json?.data?.item;
      if (updated) {
        setSelectedItem(updated);
        setItems((prev) => prev.map((entry) => (entry._id === updated._id ? updated : entry)));
      }
      addToast('SOP / playbook review timestamp recorded.', 'success');
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to mark record as reviewed'), 'error');
    } finally {
      setReviewingId(null);
    }
  };

  const handleCreateKnowledge = async (e) => {
    e.preventDefault();
    try {
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/knowledge`, {
        ...createForm,
        ownerPositionId: createForm.ownerPositionId || null,
        departmentId: createForm.departmentId || null,
        reviewIntervalDays: Number(createForm.reviewIntervalDays) || 180,
        tags: createForm.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });

      addToast(`Preserved "${json.data.item.title}" into Organization Memory`, 'success');
      setShowCreateModal(false);
      setCreateForm({
        title: '',
        category: 'SOP',
        content: '',
        tags: '',
        ownerPositionId: '',
        departmentId: '',
        reviewIntervalDays: 180,
      });
      setPage(1);
      await fetchKnowledge();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to create record'), 'error');
    }
  };

  const handleUpdateKnowledge = async (e) => {
    e.preventDefault();
    if (!selectedItem) return;
    try {
      const json = await apiClient.put(`/api/v1/clubs/${clubId}/knowledge/${selectedItem._id}`, {
        ...editForm,
        ownerPositionId: editForm.ownerPositionId || null,
        departmentId: editForm.departmentId || null,
        reviewIntervalDays: Number(editForm.reviewIntervalDays) || 180,
        expectedVersion: selectedItem.version,
      });

      addToast(json?.message || `Updated to version ${json.data.item.version}`, 'success');
      setShowEditModal(false);
      setSelectedItem(json.data.item);
      await fetchKnowledge();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to update record'), 'error');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Organization Memory & Institutional Knowledge"
        subtitle="Persistent operational records, standard operating procedures, and reusable playbooks"
        actions={
          canCreateKnowledge && (
            <Button
              size="sm"
              onClick={() => {
                loadStructureLookups();
                setShowCreateModal(true);
              }}
            >
              <Plus className="w-4 h-4" /> Add SOP or Playbook
            </Button>
          )
        }
      />

      {/* Security Notice Reminder */}
      <div className="flex items-center gap-2 p-2.5 rounded bg-amber-50 border border-amber-200 text-xs text-amber-800">
        <ShieldAlert className="w-4 h-4 text-amber-700 flex-shrink-0" />
        <span>
          <strong>Security Policy:</strong> Never store account passwords or authentication credentials in knowledge records. Use Bitwarden/1Password vault ownership transfers instead.
        </span>
      </div>

      {/* Search & Category Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="relative flex-1 max-w-md flex gap-2">
          <div className="relative flex-1">
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search operational memory (e.g. WiFi, Auditorium, Permit)..."
              className="pl-9 pr-4 py-1.5 text-xs"
            />
            <Search className="w-4 h-4 text-charcoal-400 absolute left-2.5 top-2.5 pointer-events-none" />
          </div>
          <Button type="submit" size="sm" variant="outline">
            Search
          </Button>
        </form>

        <div className="flex items-center gap-1 overflow-x-auto text-xs font-medium">
          {['ALL', 'SOP', 'EVENT_PLAYBOOK', 'PROCESS', 'LESSONS_LEARNED', 'BUDGET_GUIDE'].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => handleCategoryChange(cat)}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                categoryFilter === cat
                  ? 'bg-forest-700 text-white font-semibold'
                  : 'text-charcoal-600 hover:bg-subtle'
              }`}
            >
              {cat.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {errorMessage ? (
        <Card className="p-6 text-center space-y-2">
          <AlertTriangle className="w-5 h-5 text-coral-600 mx-auto" />
          <p className="text-xs text-coral-700">{errorMessage}</p>
          <Button size="sm" variant="outline" onClick={() => fetchKnowledge()}>
            Retry
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Document Cards */}
          <div ref={listRef} className="lg:col-span-5 space-y-3">
            {loading ? (
              <Card className="text-center py-10 text-xs text-charcoal-400">
                Loading knowledge documents...
              </Card>
            ) : items.length === 0 ? (
              <Card className="text-center py-10 text-xs text-charcoal-400">
                No matching knowledge records found.
              </Card>
            ) : (
              items.map((item) => {
                const isSelected = selectedItem?._id === item._id;
                return (
                  <Card
                    key={item._id}
                    hover
                    onClick={() => setSelectedItem(item)}
                    className={`knowledge-item-card cursor-pointer p-3.5 transition-colors ${
                      isSelected ? 'border-forest-700 ring-1 ring-forest-700 bg-forest-50/20' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="default" size="sm">
                          {item.category.replace('_', ' ')}
                        </Badge>
                        {['SOP', 'EVENT_PLAYBOOK', 'PROCESS'].includes(item.category) && (
                          <Badge variant={getKnowledgeReviewMeta(item).variant} size="sm">
                            {getKnowledgeReviewMeta(item).label}
                          </Badge>
                        )}
                      </div>
                      <span className="text-[10px] text-charcoal-400">v{item.version}</span>
                    </div>

                    <h4 className="text-xs font-bold text-charcoal-900 line-clamp-1">{item.title}</h4>
                    <p className="text-[11px] text-charcoal-500 line-clamp-2 mt-1 mb-2">{item.content}</p>

                    <div className="flex items-center justify-between text-[10px] text-charcoal-400 border-t border-border pt-2">
                      <span className="truncate">Author: {item.authorId?.fullName || 'Member'}</span>
                      <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
                    </div>
                  </Card>
                );
              })
            )}

            <PaginationBar
              pagination={pagination}
              onPageChange={(nextPage) => setPage(nextPage)}
              itemLabel="documents"
            />
          </div>

          {/* Right Column: Document Details, Attachments & Version History */}
          <div className="lg:col-span-7 space-y-4">
            {selectedItem ? (
              <>
                <Card className="flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between pb-4 border-b border-border mb-4 gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                          <Badge variant="approved" size="sm">
                            {selectedItem.category.replace('_', ' ')}
                          </Badge>
                          <Badge variant={getKnowledgeReviewMeta(selectedItem).variant} size="sm">
                            {getKnowledgeReviewMeta(selectedItem).label}
                          </Badge>
                          <span className="text-xs text-charcoal-500">
                            Version {selectedItem.version}
                          </span>
                        </div>
                        <h3 className="text-base font-bold text-charcoal-900">{selectedItem.title}</h3>
                        <p className="text-[11px] text-charcoal-500 mt-0.5">
                          Last edited by {selectedItem.authorId?.fullName || 'Member'} on{' '}
                          {new Date(selectedItem.updatedAt).toLocaleDateString()}
                          {selectedItem.ownerPositionId?.name &&
                            ` · Owner Position: ${selectedItem.ownerPositionId.name}`}
                          {selectedItem.departmentId?.name &&
                            ` · Dept: ${selectedItem.departmentId.name}`}
                        </p>
                        <p className="text-[11px] text-charcoal-500 mt-0.5">
                          Review cadence: every {selectedItem.reviewIntervalDays || 180} days
                          {selectedItem.lastReviewedAt
                            ? ` · Last reviewed ${new Date(selectedItem.lastReviewedAt).toLocaleDateString()}${
                                selectedItem.lastReviewedById?.fullName
                                  ? ` by ${selectedItem.lastReviewedById.fullName}`
                                  : ''
                              }`
                            : ' · Not formally reviewed yet'}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap flex-shrink-0">
                        {canEditKnowledge && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={reviewingId === selectedItem._id}
                            onClick={() => handleMarkReviewed(selectedItem)}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {reviewingId === selectedItem._id ? 'Saving…' : 'Mark as Reviewed'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleOpenHistory}
                        >
                          <History className="w-3.5 h-3.5" /> History (
                          {selectedItem.revisionCount || selectedItem.version || 1})
                        </Button>
                        {canEditKnowledge && (
                          <Button
                            size="sm"
                            onClick={() => {
                              loadStructureLookups();
                              setEditForm({
                                content: selectedItem.content,
                                changeSummary: '',
                                ownerPositionId:
                                  selectedItem.ownerPositionId?._id ||
                                  selectedItem.ownerPositionId ||
                                  '',
                                departmentId:
                                  selectedItem.departmentId?._id ||
                                  selectedItem.departmentId ||
                                  '',
                                reviewIntervalDays: selectedItem.reviewIntervalDays || 180,
                              });
                              setShowEditModal(true);
                            }}
                          >
                            Edit Document
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="prose prose-sm max-w-none text-xs text-charcoal-800 whitespace-pre-wrap font-sans leading-relaxed">
                      {selectedItem.content}
                    </div>

                    {selectedItem.tags && selectedItem.tags.length > 0 && (
                      <div className="flex items-center gap-1.5 mt-6 pt-4 border-t border-border flex-wrap">
                        <Tag className="w-3.5 h-3.5 text-charcoal-400" />
                        {selectedItem.tags.map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] bg-subtle border border-border px-2 py-0.5 rounded text-charcoal-600"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>

                {isAttachmentsEnabled() && (
                  <AttachmentManager
                    clubId={clubId}
                    parentType="KNOWLEDGE"
                    parentId={selectedItem._id}
                    canUpload={canEditKnowledge}
                    canDelete={canDeleteAttachments}
                    title="Supporting Documents & Playbook Files"
                  />
                )}
              </>
            ) : (
              <Card className="h-48 flex items-center justify-center text-xs text-charcoal-400">
                Select a knowledge record to read.
              </Card>
            )}
          </div>
        </div>
      )}

      {/* Create SOP Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Add Standard Operating Procedure or Playbook"
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleCreateKnowledge} className="space-y-4">
          <Input
            label="Document Title"
            value={createForm.title}
            onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
            placeholder="e.g. SOP: Booking Central Campus Auditorium"
            required
          />

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Category"
              value={createForm.category}
              onChange={(e) => setCreateForm({ ...createForm, category: e.target.value })}
              options={[
                { label: 'Standard Operating Procedure (SOP)', value: 'SOP' },
                { label: 'Event Execution Playbook', value: 'EVENT_PLAYBOOK' },
                { label: 'Process Guide', value: 'PROCESS' },
                { label: 'Lessons Learned Retrospective', value: 'LESSONS_LEARNED' },
                { label: 'Budget & Finance Guide', value: 'BUDGET_GUIDE' },
                { label: 'Venue Intel', value: 'VENUE_INTEL' },
              ]}
            />
            <Input
              label="Tags (Comma separated)"
              value={createForm.tags}
              onChange={(e) => setCreateForm({ ...createForm, tags: e.target.value })}
              placeholder="e.g. Facilities, Permits, AV"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Owner Position"
              value={createForm.ownerPositionId}
              onChange={(e) => setCreateForm({ ...createForm, ownerPositionId: e.target.value })}
              options={[
                { label: 'No position assigned', value: '' },
                ...clubPositions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
            <Select
              label="Department"
              value={createForm.departmentId}
              onChange={(e) => setCreateForm({ ...createForm, departmentId: e.target.value })}
              options={[
                { label: 'Org-wide', value: '' },
                ...clubDepartments.map((d) => ({ label: d.name, value: d._id })),
              ]}
            />
            <Input
              label="Review Cadence (Days)"
              type="number"
              min="7"
              max="730"
              value={createForm.reviewIntervalDays}
              onChange={(e) =>
                setCreateForm({ ...createForm, reviewIntervalDays: Number(e.target.value) || 180 })
              }
            />
          </div>

          <Textarea
            label="Document Content (Markdown supported)"
            value={createForm.content}
            onChange={(e) => setCreateForm({ ...createForm, content: e.target.value })}
            placeholder="Document the exact steps, required approvals, vendor contacts, and lead times..."
            rows={10}
            required
          />

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowCreateModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Preserve into Memory</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Knowledge Modal */}
      <Modal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        title={`Edit "${selectedItem?.title}"`}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleUpdateKnowledge} className="space-y-4">
          <Input
            label="Revision Change Summary (Mandatory)"
            value={editForm.changeSummary}
            onChange={(e) => setEditForm({ ...editForm, changeSummary: e.target.value })}
            placeholder="e.g. Updated custodial deposit amount from $100 to $150"
            required
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Owner Position"
              value={editForm.ownerPositionId}
              onChange={(e) => setEditForm({ ...editForm, ownerPositionId: e.target.value })}
              options={[
                { label: 'No position assigned', value: '' },
                ...clubPositions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
            <Select
              label="Department"
              value={editForm.departmentId}
              onChange={(e) => setEditForm({ ...editForm, departmentId: e.target.value })}
              options={[
                { label: 'Org-wide', value: '' },
                ...clubDepartments.map((d) => ({ label: d.name, value: d._id })),
              ]}
            />
            <Input
              label="Review Cadence (Days)"
              type="number"
              min="7"
              max="730"
              value={editForm.reviewIntervalDays}
              onChange={(e) =>
                setEditForm({ ...editForm, reviewIntervalDays: Number(e.target.value) || 180 })
              }
            />
          </div>

          <Textarea
            label="Content"
            value={editForm.content}
            onChange={(e) => setEditForm({ ...editForm, content: e.target.value })}
            rows={10}
            required
          />

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowEditModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Revision (v{(selectedItem?.version || 1) + 1})</Button>
          </div>
        </form>
      </Modal>

      {/* Paginated Version History Modal */}
      <Modal
        isOpen={showVersionModal}
        onClose={() => setShowVersionModal(false)}
        title={`Version History: ${selectedItem?.title}`}
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4 text-xs">
          {revLoading ? (
            <div className="py-6 text-center text-mutedSlate">Loading revision history…</div>
          ) : revisions.length === 0 ? (
            <div className="py-6 text-center text-mutedSlate">No prior revisions recorded.</div>
          ) : (
            <div className="space-y-2.5 max-h-72 overflow-y-auto">
              {revisions.map((rev) => (
                <div
                  key={rev._id || rev.version}
                  className="p-3 rounded border border-border bg-subtle/50 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 font-semibold text-charcoal-900">
                    <span>
                      Version {rev.version} · {rev.changedById?.fullName || 'Member'}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-charcoal-400 font-normal">
                        {new Date(rev.editedAt || rev.createdAt).toLocaleDateString()}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleLoadSnapshot(rev)}
                      >
                        <Eye className="w-3 h-3" /> Snapshot
                      </Button>
                    </div>
                  </div>
                  <p className="text-charcoal-700 italic">"{rev.changeSummary || 'No summary'}"</p>
                </div>
              ))}
            </div>
          )}

          <PaginationBar
            pagination={revPagination}
            onPageChange={(nextPage) => setRevPage(nextPage)}
            itemLabel="revisions"
          />

          {snapshotLoading ? (
            <div className="p-3 rounded border border-border bg-surface text-mutedSlate">
              Loading snapshot content…
            </div>
          ) : selectedSnapshot ? (
            <div className="p-3.5 rounded-xl border border-brand-200 bg-brand-50/30 space-y-1.5">
              <div className="font-semibold text-ink">
                Historical Snapshot (prior to v{selectedSnapshot.version + 1})
              </div>
              <pre className="whitespace-pre-wrap font-sans text-xs text-charcoal-800 max-h-48 overflow-y-auto">
                {selectedSnapshot.previousContent || '(Initial document creation — no prior body)'}
              </pre>
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
