import React, { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient, getApiErrorMessage } from '../../lib/apiClient';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { PaginationBar } from '../ui/PaginationBar';
import {
  CheckCircle2,
  XCircle,
  Clock,
  Download,
  QrCode,
  RotateCcw,
  ArrowUpCircle,
  Search,
  Lock,
  AlertTriangle,
} from 'lucide-react';

function registrationBadgeVariant(status) {
  switch (status) {
    case 'CONFIRMED':
    case 'ATTENDED':
      return 'approved';
    case 'WAITLISTED':
      return 'proposed';
    case 'NO_SHOW':
      return 'urgent';
    case 'CANCELLED':
    default:
      return 'archived';
  }
}

export function EventOperationsTab({
  eventId,
  eventData,
  initialSummary,
  canManageOperations,
  canReadReport,
  addToast,
  onSummaryChange,
  onOpenConfigModal,
}) {
  const [subView, setSubView] = useState('roster'); // 'roster' | 'waitlist' | 'report'
  const [summary, setSummary] = useState(initialSummary || null);
  const [registrations, setRegistrations] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [rosterError, setRosterError] = useState('');

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [ticketCode, setTicketCode] = useState('');
  const [checkingTicket, setCheckingTicket] = useState(false);
  const [actingId, setActingId] = useState(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;

  useEffect(() => {
    if (initialSummary) setSummary(initialSummary);
  }, [initialSummary]);

  const applySummary = useCallback((nextSummary) => {
    if (!nextSummary) return;
    setSummary(nextSummary);
    if (onSummaryChangeRef.current) onSummaryChangeRef.current(nextSummary);
  }, []);

  const loadOperationsData = useCallback(
    async (signal) => {
      try {
        setLoadingRoster(true);
        setRosterError('');

        if (!canManageOperations) {
          if (canReadReport) {
            const reportJson = await apiClient.get(`/api/v1/events/${eventId}/report`, { signal });
            applySummary(reportJson?.data?.summary);
          }
          setRegistrations([]);
          setPagination(null);
          return;
        }

        if (subView === 'report') {
          const reportJson = await apiClient.get(`/api/v1/events/${eventId}/report`, { signal });
          applySummary(reportJson?.data?.summary);
          return;
        }

        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '20');
        if (subView === 'waitlist') {
          const wlJson = await apiClient.get(
            `/api/v1/events/${eventId}/waitlist?${params.toString()}`,
            { signal }
          );
          setRegistrations(wlJson?.data?.registrations || []);
          setPagination(wlJson?.data?.pagination || null);
          applySummary(wlJson?.data?.summary);
        } else {
          if (statusFilter !== 'ALL') params.set('status', statusFilter);
          if (appliedSearch) params.set('search', appliedSearch);
          const rosterJson = await apiClient.get(
            `/api/v1/events/${eventId}/registrations?${params.toString()}`,
            { signal }
          );
          setRegistrations(rosterJson?.data?.registrations || []);
          setPagination(rosterJson?.data?.pagination || null);
          applySummary(rosterJson?.data?.summary);
        }
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        const msg = getApiErrorMessage(err, 'Unable to load registration operations.');
        setRosterError(msg);
      } finally {
        setLoadingRoster(false);
      }
    },
    [
      eventId,
      canManageOperations,
      canReadReport,
      subView,
      statusFilter,
      appliedSearch,
      page,
      applySummary,
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadOperationsData(controller.signal);
    return () => controller.abort();
  }, [loadOperationsData]);

  const handleAttendanceAction = async (regId, targetStatus) => {
    if (actingId) return;
    try {
      setActingId(regId);
      setRosterError('');
      const notes =
        targetStatus === 'CONFIRMED'
          ? 'Reverted from attendance list by organizer'
          : targetStatus === 'ATTENDED'
          ? 'Verified check-in at event desk'
          : 'Marked no-show by organizer';
      const json = await apiClient.post(
        `/api/v1/events/${eventId}/registrations/${regId}/attendance`,
        { status: targetStatus, notes }
      );
      addToast(`Attendee status updated to ${targetStatus}`, 'success');
      if (json?.data?.summary) applySummary(json.data.summary);
      await loadOperationsData();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to update attendance status.');
      setRosterError(msg);
      addToast(msg, 'error');
    } finally {
      setActingId(null);
    }
  };

  const handlePromoteWaitlist = async (regId) => {
    if (actingId) return;
    try {
      setActingId(regId);
      setRosterError('');
      const json = await apiClient.post(
        `/api/v1/events/${eventId}/registrations/${regId}/promote`,
        {}
      );
      addToast('Waitlisted attendee promoted to CONFIRMED!', 'success');
      if (json?.data?.summary) applySummary(json.data.summary);
      await loadOperationsData();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to promote waitlisted attendee.');
      setRosterError(msg);
      addToast(msg, 'error');
    } finally {
      setActingId(null);
    }
  };

  const handleTicketCheckIn = async (e) => {
    e.preventDefault();
    if (!ticketCode.trim() || checkingTicket) return;
    try {
      setCheckingTicket(true);
      setRosterError('');
      const json = await apiClient.post(`/api/v1/events/${eventId}/check-in-ticket`, {
        ticketCode: ticketCode.trim(),
      });
      const attendeeName = json?.data?.registration?.userId?.fullName || 'Attendee';
      addToast(`${attendeeName} checked in via ticket verification!`, 'success');
      setTicketCode('');
      if (json?.data?.summary) applySummary(json.data.summary);
      await loadOperationsData();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Ticket verification failed.');
      setRosterError(msg);
      addToast(msg, 'error');
    } finally {
      setCheckingTicket(false);
    }
  };

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    try {
      setExportingCsv(true);
      const csvText = await apiClient.get(`/api/v1/events/${eventId}/report/export`, {
        expectText: true,
      });
      const blob = new Blob([csvText || ''], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const slug = String(eventData?.title || 'event')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48);
      anchor.href = url;
      anchor.download = `${slug || 'event'}-attendance-report.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      addToast('Attendance report CSV exported.', 'success');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to export attendance CSV.');
      setRosterError(msg);
      addToast(msg, 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const confirmedSeats = summary?.eligibleConfirmedCount ?? 0;
  const capacityLabel =
    summary?.capacity === null || summary?.capacity === undefined
      ? 'Unlimited'
      : `${summary.capacity} seats`;

  return (
    <div className="space-y-5">
      {/* Operational KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card className="p-4">
          <span className="text-[11px] font-semibold text-charcoal-500 block">
            Confirmed Seats
          </span>
          <span className="text-2xl font-bold text-charcoal-900 mt-1 block">
            {confirmedSeats}
            {summary?.capacity !== null && summary?.capacity !== undefined ? ` / ${summary.capacity}` : ''}
          </span>
          <span className="text-[11px] text-charcoal-400 mt-0.5 block">
            {summary?.remainingCapacity === null || summary?.remainingCapacity === undefined
              ? 'Open capacity'
              : `${summary.remainingCapacity} remaining`}
          </span>
        </Card>

        <Card className="p-4">
          <span className="text-[11px] font-semibold text-amberGold-800 block">
            Waitlist Queue
          </span>
          <span className="text-2xl font-bold text-amberGold-900 mt-1 block">
            {summary?.waitlistedCount ?? 0}
          </span>
          <span className="text-[11px] text-charcoal-400 mt-0.5 block">
            {summary?.waitlistEnabled ? 'FIFO waitlist active' : 'Waitlist disabled'}
          </span>
        </Card>

        <Card className="p-4">
          <span className="text-[11px] font-semibold text-forest-800 block">
            Checked In
          </span>
          <span className="text-2xl font-bold text-forest-900 mt-1 block">
            {summary?.attendedCount ?? 0}
          </span>
          <span className="text-[11px] text-charcoal-400 mt-0.5 block">
            No-show: {summary?.noShowCount ?? 0} · Cancelled: {summary?.cancelledCount ?? 0}
          </span>
        </Card>

        <Card className="p-4">
          <span className="text-[11px] font-semibold text-charcoal-500 block">
            Attendance Rate
          </span>
          <span className="text-2xl font-bold text-charcoal-900 mt-1 block">
            {summary?.attendanceRate ?? 0}%
          </span>
          <span className="text-[11px] text-charcoal-400 mt-0.5 block">
            Target audience: {summary?.audiencePolicy || 'CLUB_MEMBERS'}
          </span>
        </Card>
      </div>

      {/* Organizer Sub-navigation */}
      {canManageOperations ? (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div className="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setSubView('roster');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  subView === 'roster'
                    ? 'bg-forest-700 text-white'
                    : 'bg-subtle text-charcoal-700 hover:bg-muted'
                }`}
              >
                Roster & Attendance
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubView('waitlist');
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  subView === 'waitlist'
                    ? 'bg-forest-700 text-white'
                    : 'bg-subtle text-charcoal-700 hover:bg-muted'
                }`}
              >
                Waitlist ({summary?.waitlistedCount ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setSubView('report')}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  subView === 'report'
                    ? 'bg-forest-700 text-white'
                    : 'bg-subtle text-charcoal-700 hover:bg-muted'
                }`}
              >
                Reports & Export
              </button>
            </div>

            <div className="flex items-center gap-2">
              {onOpenConfigModal && (
                <Button size="sm" variant="outline" onClick={onOpenConfigModal}>
                  Registration Settings
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={exportingCsv} onClick={handleExportCsv}>
                <Download className="w-3.5 h-3.5" />
                {exportingCsv ? 'Exporting…' : 'Export CSV'}
              </Button>
            </div>
          </div>

          {rosterError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
            >
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              <span>{rosterError}</span>
            </div>
          )}

          {subView === 'roster' && (
            <div className="space-y-4">
              {/* Ticket Verification + Filter Controls */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <form
                  onSubmit={handleTicketCheckIn}
                  className="flex items-end gap-2 p-3 rounded-lg border border-border bg-subtle/50"
                >
                  <div className="flex-1">
                    <Input
                      label="Verify Digital Pass Code"
                      value={ticketCode}
                      onChange={(e) => setTicketCode(e.target.value)}
                      placeholder="Paste cr_tkt_... code"
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={checkingTicket || !ticketCode.trim()}>
                    <QrCode className="w-3.5 h-3.5" />
                    {checkingTicket ? 'Verifying…' : 'Verify Ticket'}
                  </Button>
                </form>

                <div className="flex flex-wrap items-end gap-2 p-3 rounded-lg border border-border bg-subtle/50">
                  <div className="flex-1 min-w-[160px]">
                    <Input
                      label="Search Attendee"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Name or email…"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setAppliedSearch(searchInput.trim());
                      setPage(1);
                    }}
                  >
                    <Search className="w-3.5 h-3.5" /> Search
                  </Button>
                  <div className="w-36">
                    <Select
                      label="Status"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value);
                        setPage(1);
                      }}
                      options={[
                        { label: 'All Statuses', value: 'ALL' },
                        { label: 'Confirmed', value: 'CONFIRMED' },
                        { label: 'Attended', value: 'ATTENDED' },
                        { label: 'No-Show', value: 'NO_SHOW' },
                        { label: 'Waitlisted', value: 'WAITLISTED' },
                        { label: 'Cancelled', value: 'CANCELLED' },
                      ]}
                    />
                  </div>
                </div>
              </div>

              {loadingRoster ? (
                <div className="text-center py-8 text-xs text-charcoal-500">
                  Loading registrant roster…
                </div>
              ) : registrations.length === 0 ? (
                <div className="text-center py-10 text-xs text-charcoal-400">
                  No registrations match the current filters.
                </div>
              ) : (
                <div className="space-y-2">
                  {registrations.map((reg) => {
                    const attendee = reg.userId || {};
                    const isActing = actingId === reg._id;
                    return (
                      <div
                        key={reg._id}
                        className="p-3 rounded-lg border border-border bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-charcoal-900">
                              {attendee.fullName || 'Campus Member'}
                            </span>
                            <Badge variant={registrationBadgeVariant(reg.status)} size="sm">
                              {reg.status}
                            </Badge>
                            {reg.promotedFromWaitlist && (
                              <Badge variant="planning" size="sm">
                                Promoted from Waitlist
                              </Badge>
                            )}
                          </div>
                          <p className="text-[11px] text-charcoal-500 truncate">
                            {attendee.email || 'No email'}
                            {attendee.department ? ` · ${attendee.department}` : ''}
                            {reg.registeredAt
                              ? ` · Registered ${new Date(reg.registeredAt).toLocaleString()}`
                              : ''}
                          </p>
                          {reg.attendanceMarkedAt && (
                            <p className="text-[11px] text-forest-800">
                              Marked {reg.status} on{' '}
                              {new Date(reg.attendanceMarkedAt).toLocaleString()}
                              {reg.attendanceMarkedById?.fullName
                                ? ` by ${reg.attendanceMarkedById.fullName}`
                                : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          {reg.status === 'CONFIRMED' && (
                            <>
                              <Button
                                size="sm"
                                disabled={isActing}
                                onClick={() => handleAttendanceAction(reg._id, 'ATTENDED')}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" /> Check In
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isActing}
                                onClick={() => handleAttendanceAction(reg._id, 'NO_SHOW')}
                              >
                                <XCircle className="w-3.5 h-3.5" /> No-Show
                              </Button>
                            </>
                          )}
                          {(reg.status === 'ATTENDED' || reg.status === 'NO_SHOW') && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isActing}
                              onClick={() => handleAttendanceAction(reg._id, 'CONFIRMED')}
                            >
                              <RotateCcw className="w-3.5 h-3.5" /> Revert Check-In
                            </Button>
                          )}
                          {reg.status === 'WAITLISTED' && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isActing}
                              onClick={() => handlePromoteWaitlist(reg._id)}
                            >
                              <ArrowUpCircle className="w-3.5 h-3.5" /> Promote
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <PaginationBar
                pagination={pagination}
                onPageChange={(nextPage) => setPage(nextPage)}
                itemLabel="registrations"
              />
            </div>
          )}

          {subView === 'waitlist' && (
            <div className="space-y-3">
              <div className="text-xs text-charcoal-600 flex items-center gap-2">
                <Clock className="w-4 h-4 text-amberGold-700" />
                <span>
                  Ordered strictly by FIFO waitlist entry timestamp. Eligible queued members are
                  automatically promoted on cancellation or manual seat expansion.
                </span>
              </div>

              {loadingRoster ? (
                <div className="text-center py-8 text-xs text-charcoal-500">
                  Loading FIFO waitlist…
                </div>
              ) : registrations.length === 0 ? (
                <div className="text-center py-10 text-xs text-charcoal-400">
                  No members are currently waiting in the queue.
                </div>
              ) : (
                <div className="space-y-2">
                  {registrations.map((reg, index) => (
                    <div
                      key={reg._id}
                      className="p-3 rounded-lg border border-border bg-surface flex items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-amberGold-900">
                            #{reg.fifoPosition || index + 1}
                          </span>
                          <span className="font-bold text-charcoal-900">
                            {reg.userId?.fullName || 'Member'}
                          </span>
                          <Badge variant="proposed" size="sm">
                            WAITLISTED
                          </Badge>
                        </div>
                        <p className="text-[11px] text-charcoal-500 mt-0.5">
                          {reg.userId?.email} · Entered{' '}
                          {reg.waitlistEnteredAt
                            ? new Date(reg.waitlistEnteredAt).toLocaleString()
                            : 'Recently'}
                        </p>
                      </div>

                      <Button
                        size="sm"
                        disabled={actingId === reg._id}
                        onClick={() => handlePromoteWaitlist(reg._id)}
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" /> Promote to Confirmed
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <PaginationBar
                pagination={pagination}
                onPageChange={(nextPage) => setPage(nextPage)}
                itemLabel="waitlisted"
              />
            </div>
          )}

          {subView === 'report' && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">Total Registration Records</span>
                  <span className="font-bold text-base text-charcoal-900">
                    {summary?.totalRegistrations ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">Eligible Confirmed Roster</span>
                  <span className="font-bold text-base text-charcoal-900">
                    {summary?.eligibleConfirmedCount ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">Configured Capacity</span>
                  <span className="font-bold text-base text-charcoal-900">{capacityLabel}</span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">Attended</span>
                  <span className="font-bold text-base text-forest-800">
                    {summary?.attendedCount ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">No-Show</span>
                  <span className="font-bold text-base text-red-700">
                    {summary?.noShowCount ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded bg-subtle border border-border">
                  <span className="text-charcoal-500 block">Attendance Turnout Rate</span>
                  <span className="font-bold text-base text-charcoal-900">
                    {summary?.attendanceRate ?? 0}%
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-subtle/40">
                <div>
                  <span className="font-semibold text-charcoal-900 block">
                    Export Spreadsheet Attendance Report
                  </span>
                  <span className="text-[11px] text-charcoal-500">
                    Downloads formula-sanitized CSV with attendee status and check-in audit timestamps.
                  </span>
                </div>
                <Button size="sm" disabled={exportingCsv} onClick={handleExportCsv}>
                  <Download className="w-3.5 h-3.5" />
                  {exportingCsv ? 'Generating…' : 'Download CSV Report'}
                </Button>
              </div>
            </div>
          )}
        </Card>
      ) : (
        <Card className="p-6 text-xs space-y-2">
          <div className="flex items-center gap-2 text-charcoal-800 font-semibold">
            <Lock className="w-4 h-4 text-forest-700" />
            <span>Aggregate Operational View</span>
          </div>
          <p className="text-charcoal-500 leading-relaxed">
            {canReadReport
              ? 'Read-only oversight accounts display aggregate registration and turnout counts. Attendee PII rosters and CSV exports are restricted to active club organizers.'
              : 'Detailed attendee rosters are visible only to authorized club event organizers.'}
          </p>
        </Card>
      )}
    </div>
  );
}
