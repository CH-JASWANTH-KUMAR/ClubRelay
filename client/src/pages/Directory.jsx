import React, { useState, useEffect, useCallback, useContext } from 'react';
import { useParams } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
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
import {
  Plus,
  Star,
  Mail,
  Phone,
  Clock,
  AlertTriangle,
  ShieldAlert,
  UserCog,
} from 'lucide-react';

export function Directory() {
  const { clubId } = useParams();
  const auth = useContext(AuthContext);
  const { addToast } = useToast();

  const [contacts, setContacts] = useState([]);
  const [continuitySummary, setContinuitySummary] = useState(null);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [filterType, setFilterType] = useState('ALL');
  const [ownershipFilter, setOwnershipFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingOwnershipContact, setEditingOwnershipContact] = useState(null);
  const [clubMembers, setClubMembers] = useState([]);
  const [clubPositions, setClubPositions] = useState([]);
  const [savingOwnership, setSavingOwnership] = useState(false);

  const [ownershipForm, setOwnershipForm] = useState({
    ownerUserId: '',
    backupUserId: '',
    linkedPositionId: '',
  });

  const [formData, setFormData] = useState({
    contactType: 'VENDOR',
    organizationName: '',
    primaryContactName: '',
    email: '',
    phone: '',
    servicesOffered: '',
    pricingNotes: '',
    leadTimeDays: 7,
    rating: 5,
    notes: '',
    ownerUserId: '',
    backupUserId: '',
    linkedPositionId: '',
  });

  const isCampusAdmin = auth?.user?.campusRole === 'CAMPUS_ADMIN';
  const canCreateContact =
    !auth?.user || (!isCampusAdmin && Boolean(auth.hasClubCapability?.('contacts.create', clubId)));
  const canEditContact =
    !auth?.user || (!isCampusAdmin && Boolean(auth.hasClubCapability?.('contacts.edit', clubId)));

  const cardsRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.contact-card'), {
        opacity: [0, 1],
        translateY: [6, 0],
        duration: 300,
        delay: (el, i) => i * 30,
        ease: 'easeOutQuad',
      });
    },
    [filterType, contacts.length]
  );

  const fetchContacts = useCallback(
    async (signal) => {
      if (!clubId) return;
      try {
        setLoading(true);
        setErrorMessage('');
        const params = new URLSearchParams({
          page: String(page),
          limit: '20',
        });
        if (filterType !== 'ALL') params.set('type', filterType);
        if (ownershipFilter !== 'ALL') params.set('ownershipFilter', ownershipFilter);
        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/contacts?${params.toString()}`,
          { signal }
        );
        setContacts(Array.isArray(json?.data?.contacts) ? json.data.contacts : []);
        setContinuitySummary(json?.data?.continuitySummary || null);
        setPagination(json?.data?.pagination || null);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setContacts([]);
        setErrorMessage(getApiErrorMessage(err, 'Failed to load partner contacts.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, filterType, ownershipFilter, page]
  );

  const loadOwnershipLookups = useCallback(async () => {
    if (!clubId) return;
    try {
      const [membersRes, structureRes] = await Promise.all([
        apiClient.get(`/api/v1/clubs/${clubId}/members`).catch(() => null),
        apiClient.get(`/api/v1/clubs/${clubId}/structure`).catch(() => null),
      ]);
      const loadedMembers = (membersRes?.data?.members || []).filter((m) => m.status === 'ACTIVE');
      setClubMembers(loadedMembers);
      setClubPositions((structureRes?.data?.positions || []).filter((p) => p.isActive !== false));
    } catch {
      // Optional lookups
    }
  }, [clubId]);

  useEffect(() => {
    const controller = new AbortController();
    fetchContacts(controller.signal);
    return () => controller.abort();
  }, [fetchContacts]);

  const handleFilterChange = (type) => {
    setPage(1);
    setFilterType(type);
  };

  const handleOwnershipFilterChange = (next) => {
    setPage(1);
    setOwnershipFilter(next);
  };

  const handleOpenAddModal = () => {
    loadOwnershipLookups();
    setShowAddModal(true);
  };

  const handleOpenOwnershipModal = (contact) => {
    loadOwnershipLookups();
    setEditingOwnershipContact(contact);
    setOwnershipForm({
      ownerUserId: contact?.ownerUserId?._id || contact?.ownerUserId || '',
      backupUserId: contact?.backupUserId?._id || contact?.backupUserId || '',
      linkedPositionId: contact?.linkedPositionId?._id || contact?.linkedPositionId || '',
    });
  };

  const handleSaveOwnership = async (e) => {
    e.preventDefault();
    if (!editingOwnershipContact || savingOwnership) return;
    try {
      setSavingOwnership(true);
      await apiClient.put(`/api/v1/clubs/${clubId}/contacts/${editingOwnershipContact._id}`, {
        ownerUserId: ownershipForm.ownerUserId || null,
        backupUserId: ownershipForm.backupUserId || null,
        linkedPositionId: ownershipForm.linkedPositionId || null,
      });
      addToast(`Updated continuity ownership for "${editingOwnershipContact.organizationName}".`, 'success');
      setEditingOwnershipContact(null);
      await fetchContacts();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to update contact ownership'), 'error');
    } finally {
      setSavingOwnership(false);
    }
  };

  const handleAddContact = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        ...formData,
        ownerUserId: formData.ownerUserId || null,
        backupUserId: formData.backupUserId || null,
        linkedPositionId: formData.linkedPositionId || null,
      };
      const json = await apiClient.post(`/api/v1/clubs/${clubId}/contacts`, payload);

      addToast(`Added "${json.data.contact.organizationName}" to Directory`, 'success');
      setShowAddModal(false);
      setFormData({
        contactType: 'VENDOR',
        organizationName: '',
        primaryContactName: '',
        email: '',
        phone: '',
        servicesOffered: '',
        pricingNotes: '',
        leadTimeDays: 7,
        rating: 5,
        notes: '',
        ownerUserId: '',
        backupUserId: '',
        linkedPositionId: '',
      });
      setPage(1);
      await fetchContacts();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to add contact'), 'error');
    }
  };

  return (
    <div ref={cardsRef} className="space-y-6">
      <PageHeader
        title="Sponsor, Vendor & Partner Network"
        subtitle="Preserve reliable vendor pricing, catering contacts, and corporate partner relationships"
        actions={
          canCreateContact && (
            <Button size="sm" onClick={handleOpenAddModal}>
              <Plus className="w-4 h-4" /> Add Partner / Vendor
            </Button>
          )
        }
      />

      {/* Filter Tabs + Continuity Ownership Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex items-center gap-1 text-xs font-medium overflow-x-auto">
          {['ALL', 'SPONSOR', 'VENDOR', 'SPEAKER', 'MENTOR'].map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => handleFilterChange(type)}
              className={`px-3 py-1.5 rounded transition-colors whitespace-nowrap ${
                filterType === type
                  ? 'bg-forest-700 text-white font-semibold'
                  : 'text-charcoal-600 hover:bg-subtle'
              }`}
            >
              {type}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-xs font-medium">
          {[
            { key: 'ALL', label: 'All Ownership' },
            {
              key: 'ORPHANED',
              label:
                continuitySummary?.orphanedCount !== undefined
                  ? `Orphaned (${continuitySummary.orphanedCount})`
                  : 'Orphaned',
            },
            {
              key: 'NO_BACKUP',
              label:
                continuitySummary?.noBackupCount !== undefined
                  ? `No Backup (${continuitySummary.noBackupCount})`
                  : 'No Backup',
            },
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => handleOwnershipFilterChange(opt.key)}
              className={`px-2.5 py-1 rounded border text-[11px] transition-colors whitespace-nowrap ${
                ownershipFilter === opt.key
                  ? 'border-coral-500 bg-coral-50 text-coral-800 font-semibold'
                  : 'border-border text-charcoal-600 hover:bg-subtle'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Contacts Grid */}
      {loading ? (
        <Card className="text-center py-12 text-xs text-charcoal-400">
          Loading directory contacts...
        </Card>
      ) : errorMessage ? (
        <Card className="text-center py-10 space-y-2">
          <AlertTriangle className="w-5 h-5 text-coral-600 mx-auto" />
          <p className="text-xs text-coral-700">{errorMessage}</p>
          <Button size="sm" variant="outline" onClick={() => fetchContacts()}>
            Retry
          </Button>
        </Card>
      ) : contacts.length === 0 ? (
        <Card className="text-center py-12 text-xs text-charcoal-400">
          No contacts recorded in this category.
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {contacts.map((c) => (
            <Card key={c._id} hover className="contact-card flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <Badge variant={c.contactType === 'SPONSOR' ? 'approved' : 'default'} size="sm">
                    {c.contactType}
                  </Badge>
                  <div className="flex items-center gap-0.5 text-amber-500">
                    {Array.from({ length: c.rating || 5 }).map((_, i) => (
                      <Star key={i} className="w-3 h-3 fill-current" />
                    ))}
                  </div>
                </div>

                <h3 className="text-sm font-bold text-charcoal-900">{c.organizationName}</h3>
                {c.primaryContactName && (
                  <p className="text-xs text-charcoal-600 font-medium mt-0.5">{c.primaryContactName}</p>
                )}

                <div className="mt-3 space-y-1.5 text-xs text-charcoal-600 border-t border-border pt-3">
                  {c.email && (
                    <div className="flex items-center gap-2 text-charcoal-700">
                      <Mail className="w-3.5 h-3.5 text-forest-700 flex-shrink-0" />
                      <a href={`mailto:${c.email}`} className="hover:underline truncate">
                        {c.email}
                      </a>
                    </div>
                  )}
                  {c.phone && (
                    <div className="flex items-center gap-2 text-charcoal-700">
                      <Phone className="w-3.5 h-3.5 text-charcoal-400 flex-shrink-0" />
                      <span>{c.phone}</span>
                    </div>
                  )}
                  {c.leadTimeDays && (
                    <div className="flex items-center gap-2 text-charcoal-500 text-[11px]">
                      <Clock className="w-3.5 h-3.5 text-charcoal-400 flex-shrink-0" />
                      <span>{c.leadTimeDays} days lead time recommended</span>
                    </div>
                  )}
                </div>

                {c.servicesOffered && (
                  <div className="mt-2 text-xs bg-subtle p-2 rounded text-charcoal-700">
                    <span className="font-medium block text-xs text-charcoal-500">
                      Services:
                    </span>
                    {c.servicesOffered}
                  </div>
                )}

                {c.pricingNotes && (
                  <div className="mt-2 text-[11px] text-charcoal-600">
                    <span className="font-semibold text-charcoal-800">Pricing / Terms: </span>
                    {c.pricingNotes}
                  </div>
                )}
              </div>

              {c.notes && (
                <div className="mt-3 pt-2 border-t border-border text-[11px] text-charcoal-500 italic">
                  "{c.notes}"
                </div>
              )}

              {/* Continuity Ownership Footer */}
              <div className="mt-3 pt-2.5 border-t border-border space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-charcoal-500">
                    Owner: <strong className="text-charcoal-800">{c.ownerUserId?.fullName || 'Unassigned'}</strong>
                  </span>
                  {c.continuityRisk?.isOrphaned ? (
                    <Badge variant="urgent" size="sm">
                      <ShieldAlert className="w-3 h-3 mr-1" /> Orphaned
                    </Badge>
                  ) : c.continuityRisk?.missingBackup ? (
                    <Badge variant="proposed" size="sm">
                      No Backup
                    </Badge>
                  ) : (
                    <Badge variant="approved" size="sm">
                      Covered
                    </Badge>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-charcoal-500">
                  <span className="truncate">
                    Backup: {c.backupUserId?.fullName || 'None'}
                    {c.linkedPositionId?.name ? ` · Role: ${c.linkedPositionId.name}` : ''}
                  </span>
                  {canEditContact && (
                    <button
                      type="button"
                      onClick={() => handleOpenOwnershipModal(c)}
                      className="inline-flex items-center gap-1 text-forest-700 hover:underline font-semibold whitespace-nowrap"
                    >
                      <UserCog className="w-3 h-3" /> Owner
                    </button>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <PaginationBar
        pagination={pagination}
        onPageChange={(nextPage) => setPage(nextPage)}
        itemLabel="contacts"
      />

      {/* Add Partner Modal */}
      <Modal isOpen={showAddModal} onClose={() => setShowAddModal(false)} title="Register Partner or Vendor">
        <form onSubmit={handleAddContact} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Contact Type"
              value={formData.contactType}
              onChange={(e) => setFormData({ ...formData, contactType: e.target.value })}
              options={[
                { label: 'Sponsor / Corporate Partner', value: 'SPONSOR' },
                { label: 'Vendor / Contractor', value: 'VENDOR' },
                { label: 'Guest Speaker', value: 'SPEAKER' },
                { label: 'Industry Mentor', value: 'MENTOR' },
              ]}
            />
            <Input
              label="Reliability Rating (1-5)"
              type="number"
              min="1"
              max="5"
              value={formData.rating}
              onChange={(e) => setFormData({ ...formData, rating: Number(e.target.value) })}
            />
          </div>

          <Input
            label="Organization / Company Name"
            value={formData.organizationName}
            onChange={(e) => setFormData({ ...formData, organizationName: e.target.value })}
            placeholder="e.g. Campus Printing Express"
            required
          />

          <Input
            label="Primary Contact Person"
            value={formData.primaryContactName}
            onChange={(e) => setFormData({ ...formData, primaryContactName: e.target.value })}
            placeholder="e.g. Maria Gonzalez (Store Manager)"
          />

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Email"
              type="email"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              placeholder="orders@printing.com"
            />
            <Input
              label="Phone"
              value={formData.phone}
              onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              placeholder="+1 (555) 019-2834"
            />
          </div>

          <Input
            label="Services Offered"
            value={formData.servicesOffered}
            onChange={(e) => setFormData({ ...formData, servicesOffered: e.target.value })}
            placeholder="Large format vinyl banners, laser name badges, lanyards"
          />

          <Textarea
            label="Pricing, Discount Codes & Operational Notes"
            value={formData.pricingNotes}
            onChange={(e) => setFormData({ ...formData, pricingNotes: e.target.value })}
            placeholder="Student discount code: PCU-STUDENT-10. Requires 5 business days advance notice."
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <Select
              label="Primary Owner"
              value={formData.ownerUserId}
              onChange={(e) => setFormData({ ...formData, ownerUserId: e.target.value })}
              options={[
                { label: 'Current User (Default)', value: '' },
                ...clubMembers.map((m) => ({
                  label: m.userId?.fullName || m.userId?.email || 'Member',
                  value: m.userId?._id || m.userId,
                })),
              ]}
            />
            <Select
              label="Backup Owner"
              value={formData.backupUserId}
              onChange={(e) => setFormData({ ...formData, backupUserId: e.target.value })}
              options={[
                { label: 'No backup yet', value: '' },
                ...clubMembers.map((m) => ({
                  label: m.userId?.fullName || m.userId?.email || 'Member',
                  value: m.userId?._id || m.userId,
                })),
              ]}
            />
            <Select
              label="Linked Position"
              value={formData.linkedPositionId}
              onChange={(e) => setFormData({ ...formData, linkedPositionId: e.target.value })}
              options={[
                { label: 'None', value: '' },
                ...clubPositions.map((p) => ({ label: p.name, value: p._id })),
              ]}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" onClick={() => setShowAddModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Partner Record</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Contact Continuity Ownership Modal */}
      <Modal
        isOpen={Boolean(editingOwnershipContact)}
        onClose={() => !savingOwnership && setEditingOwnershipContact(null)}
        title={`Continuity Ownership: ${editingOwnershipContact?.organizationName || ''}`}
      >
        <form onSubmit={handleSaveOwnership} className="space-y-4">
          <p className="text-xs text-charcoal-600">
            Assign an active primary owner, backup owner, and responsible club position so partner relationships remain covered across officer transitions.
          </p>
          <Select
            label="Primary Owner"
            value={ownershipForm.ownerUserId}
            onChange={(e) => setOwnershipForm((prev) => ({ ...prev, ownerUserId: e.target.value }))}
            options={[
              { label: 'Unassigned', value: '' },
              ...clubMembers.map((m) => ({
                label: m.userId?.fullName || m.userId?.email || 'Member',
                value: m.userId?._id || m.userId,
              })),
            ]}
          />
          <Select
            label="Backup Owner"
            value={ownershipForm.backupUserId}
            onChange={(e) => setOwnershipForm((prev) => ({ ...prev, backupUserId: e.target.value }))}
            options={[
              { label: 'None (Single-owner risk)', value: '' },
              ...clubMembers.map((m) => ({
                label: m.userId?.fullName || m.userId?.email || 'Member',
                value: m.userId?._id || m.userId,
              })),
            ]}
          />
          <Select
            label="Responsible Position"
            value={ownershipForm.linkedPositionId}
            onChange={(e) => setOwnershipForm((prev) => ({ ...prev, linkedPositionId: e.target.value }))}
            options={[
              { label: 'None', value: '' },
              ...clubPositions.map((p) => ({ label: p.name, value: p._id })),
            ]}
          />
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={savingOwnership}
              onClick={() => setEditingOwnershipContact(null)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={savingOwnership}>
              {savingOwnership ? 'Saving…' : 'Save Ownership'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
