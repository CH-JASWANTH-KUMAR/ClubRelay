import React, { useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { Card, CardHeader } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { PageHeader } from '../components/layout/PageHeader';
import { useAnimeScope } from '../hooks/useAnimeScope';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import {
  Download,
  Printer,
  Calendar,
  DollarSign,
  Users,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';

export function AnnualReports() {
  const { clubId } = useParams();
  const { addToast } = useToast();

  const [reportData, setReportData] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  const containerRef = useAnimeScope(
    ({ root, animate }) => {
      animate(root.querySelectorAll('.report-stat-card'), {
        opacity: [0, 1],
        translateY: [6, 0],
        duration: 350,
        delay: (el, i) => i * 35,
        ease: 'easeOutQuad',
      });
    },
    [loading]
  );

  const fetchReport = useCallback(
    async (signal) => {
      if (!clubId) return;
      try {
        setLoading(true);
        setErrorMessage('');
        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/reports/annual?page=${page}&limit=50`,
          { signal }
        );
        setReportData(json?.data || null);
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        setErrorMessage(getApiErrorMessage(err, 'Failed to load annual organization report.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, page]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchReport(controller.signal);
    return () => controller.abort();
  }, [fetchReport]);

  const handleDownloadCsv = () => {
    window.open(`/api/v1/clubs/${clubId}/reports/export/csv`, '_blank');
    addToast('Downloading annual events CSV data...', 'info');
  };

  const summary = reportData?.summary;
  const club = reportData?.club;
  const events = Array.isArray(reportData?.events) ? reportData.events : [];
  const pagination = reportData?.pagination || null;
  const termName =
    reportData?.academicTerm?.name ||
    reportData?.academicYear ||
    club?.activeTermId?.name ||
    null;

  const chartData = events.map((e) => ({
    name: e.title && e.title.length > 18 ? `${e.title.substring(0, 16)}...` : e.title || 'Event',
    Expected: e.expectedAttendance || 0,
    Actual: e.actualAttendance || 0,
  }));

  return (
    <div ref={containerRef} className="space-y-6">
      <PageHeader
        title="Annual Organization Performance Report"
        subtitle={`Official institutional audit for ${club?.name || 'Club'} · ${
          termName ? `Academic Term ${termName}` : 'Current term not configured'
        }`}
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={handleDownloadCsv}>
              <Download className="w-3.5 h-3.5" /> Export CSV Data
            </Button>
            <Button size="sm" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" /> Print Audit Dossier
            </Button>
          </div>
        }
      />

      {errorMessage && (
        <Card role="alert" className="p-4 flex items-center justify-between gap-3 border-red-200 bg-red-50/40">
          <div className="flex items-center gap-2 text-xs text-red-700 font-medium">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => fetchReport()}>
            Retry
          </Button>
        </Card>
      )}

      {/* KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="report-stat-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-1">
            <span className="text-xs font-semibold text-charcoal-700">Events Executed</span>
            <Calendar className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {summary?.eventsCompleted || 0} / {summary?.totalEventsPlanned || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">Conducted vs Scheduled</p>
        </Card>

        <Card className="report-stat-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-1">
            <span className="text-xs font-semibold text-charcoal-700">Total Attendees</span>
            <Users className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {summary?.totalAttendeesReached || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">Verified attendance across term</p>
        </Card>

        <Card className="report-stat-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-1">
            <span className="text-xs font-semibold text-charcoal-700">Budget Spent</span>
            <DollarSign className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            ${summary?.totalActualBudget || 0}
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">
            Allocated: ${summary?.totalAllocatedBudget || 0}
          </p>
        </Card>

        <Card className="report-stat-card">
          <div className="flex items-center justify-between text-charcoal-500 mb-1">
            <span className="text-xs font-semibold text-charcoal-700">Handover Readiness</span>
            <ArrowRightLeft className="w-4 h-4 text-forest-700" />
          </div>
          <div className="text-2xl font-bold text-charcoal-900">
            {summary?.handoverCompletionPercentage || 0}%
          </div>
          <p className="text-[11px] text-charcoal-400 mt-1">
            Status: {summary?.handoverStatus?.replace('_', ' ') || 'Pending'}
          </p>
        </Card>
      </div>

      {/* Attendance Reach Chart */}
      {chartData.length > 0 && (
        <Card className="p-5">
          <CardHeader
            title="Event Attendance Performance (Expected vs Actual)"
            subtitle="Participation analytics across conducted university initiatives"
          />
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E0D8" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#5F6662' }} />
                <YAxis tick={{ fontSize: 11, fill: '#5F6662' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--cr-bg-surface)',
                    border: '1px solid var(--cr-border)',
                    borderRadius: '6px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="Expected" fill="#B7E4C7" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Actual" fill="#1B4332" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}

      {/* Event Audit Register Table */}
      <Card>
        <CardHeader
          title="Events Conducted & Operational Register"
          subtitle="Full academic term log for student affairs accreditation"
        />

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-charcoal-700">
            <thead className="bg-subtle text-charcoal-600 text-xs font-semibold border-b border-border">
              <tr>
                <th className="py-2.5 px-3">Event Title</th>
                <th className="py-2.5 px-3">Category</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Attendance</th>
                <th className="py-2.5 px-3">Budget</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.map((e) => (
                <tr key={e._id} className="hover:bg-subtle/50 transition-colors">
                  <td className="py-2.5 px-3 font-semibold text-charcoal-900">{e.title}</td>
                  <td className="py-2.5 px-3">{e.eventType}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant={e.status === 'COMPLETED' ? 'approved' : 'default'} size="sm">
                      {e.status}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3">{new Date(e.startDate).toLocaleDateString()}</td>
                  <td className="py-2.5 px-3">
                    {e.actualAttendance || e.expectedAttendance || 0} attendees
                  </td>
                  <td className="py-2.5 px-3">
                    ${e.actualBudget || e.estimatedBudget || 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {pagination && pagination.totalPages > 1 && (
          <div className="flex items-center justify-between text-xs text-charcoal-600 pt-4 border-t border-border mt-4">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} events)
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
      </Card>
    </div>
  );
}

