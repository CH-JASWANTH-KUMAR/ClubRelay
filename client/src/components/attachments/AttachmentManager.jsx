import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FileText,
  Upload,
  Download,
  Trash2,
  ShieldCheck,
  ShieldAlert,
  Clock,
  AlertTriangle,
  Paperclip,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../../lib/apiClient';
import { isAttachmentsEnabled } from '../../lib/features';
import { useToast } from '../../context/ToastContext';
import { Card, CardHeader } from '../ui/Card';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { Modal } from '../ui/Modal';
import { PaginationBar } from '../ui/PaginationBar';

const DEFAULT_ACCEPT_STRING =
  '.pdf,.jpg,.jpeg,.png,.webp,.txt,.log,.md,.csv,.docx,.xlsx,.pptx';

function formatBytes(bytes = 0) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function AttachmentManager({
  clubId,
  parentType,
  parentId,
  canUpload = false,
  canDelete = false,
  title = 'Documents & Attachments',
  subtitle = 'Private tenant-scoped files stored via presigned cloud URLs',
}) {
  const { addToast } = useToast();
  const fileInputRef = useRef(null);
  const attachmentsEnabled = isAttachmentsEnabled();
  const [disabledByServer, setDisabledByServer] = useState(false);

  const [attachments, setAttachments] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [policy, setPolicy] = useState({
    maxFileSizeBytes: 10 * 1024 * 1024,
    scanRequired: false,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const fetchAttachments = useCallback(
    async (signal) => {
      if (!clubId || !parentType || !parentId) return;
      try {
        setLoading(true);
        setLoadError('');
        const params = new URLSearchParams({
          parentType,
          parentId,
          page: String(page),
          limit: '10',
        });
        const json = await apiClient.get(
          `/api/v1/clubs/${clubId}/attachments?${params.toString()}`,
          { signal }
        );
        setAttachments(Array.isArray(json?.data?.items) ? json.data.items : []);
        setPagination(json?.data?.pagination || null);
        if (json?.data?.policy) {
          setPolicy(json.data.policy);
        }
      } catch (err) {
        if (err?.code === 'ABORT_ERROR') return;
        if (err?.code === 'ATTACHMENTS_DISABLED') {
          setDisabledByServer(true);
          setAttachments([]);
          return;
        }
        setAttachments([]);
        setLoadError(getApiErrorMessage(err, 'Unable to load attachments.'));
      } finally {
        setLoading(false);
      }
    },
    [clubId, parentType, parentId, page]
  );

  useEffect(() => {
    setPage(1);
  }, [clubId, parentType, parentId]);

  useEffect(() => {
    if (!attachmentsEnabled || disabledByServer) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    fetchAttachments(controller.signal);
    return () => controller.abort();
  }, [attachmentsEnabled, disabledByServer, fetchAttachments]);

  const handleFileUpload = async (file) => {
    if (!file || uploading || !canUpload) return;

    const maxBytes = policy?.maxFileSizeBytes || 10 * 1024 * 1024;
    if (file.size <= 0 || file.size > maxBytes) {
      addToast(
        `File size must be between 1 byte and ${formatBytes(maxBytes)}.`,
        'error'
      );
      return;
    }

    try {
      setUploading(true);
      setUploadStage('Requesting secure upload ticket…');

      const intentJson = await apiClient.post(
        `/api/v1/clubs/${clubId}/attachments/upload-intent`,
        {
          parentType,
          parentId,
          originalName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
        }
      );

      const attachmentId = intentJson?.data?.attachment?._id;
      const uploadSpec = intentJson?.data?.upload;
      if (!attachmentId || !uploadSpec?.uploadUrl) {
        throw new Error('Server returned an invalid upload intent response.');
      }

      setUploadStage('Uploading directly to private object storage…');
      const uploadRes = await fetch(uploadSpec.uploadUrl, {
        method: uploadSpec.method || 'PUT',
        headers: uploadSpec.headers || { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
        credentials: 'omit',
      });

      if (!uploadRes?.ok) {
        throw new Error(`Storage upload failed (HTTP ${uploadRes?.status || 'error'}).`);
      }

      setUploadStage('Verifying object integrity and security scan…');
      const completedJson = await apiClient.post(
        `/api/v1/clubs/${clubId}/attachments/${attachmentId}/complete`,
        {}
      );

      const completedStatus = completedJson?.data?.attachment?.status;
      if (completedStatus === 'PENDING_SCAN') {
        addToast(
          completedJson?.message || 'File uploaded and queued for security scanning.',
          'info'
        );
      } else {
        addToast(`Attached "${file.name}" securely.`, 'success');
      }

      await fetchAttachments();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Attachment upload failed.'), 'error');
    } finally {
      setUploading(false);
      setUploadStage('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    if (file) handleFileUpload(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (!canUpload || uploading) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileUpload(file);
  };

  const handleDownload = async (attachment) => {
    if (downloadingId) return;
    try {
      setDownloadingId(attachment._id);
      const json = await apiClient.get(
        `/api/v1/clubs/${clubId}/attachments/${attachment._id}/download`
      );
      const url = json?.data?.downloadUrl;
      if (!url) throw new Error('Download URL was not provided.');

      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = json?.data?.originalName || attachment.originalName || 'download';
      anchor.rel = 'noopener noreferrer';
      anchor.target = '_blank';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Unable to download attachment.'), 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    try {
      setDeleting(true);
      await apiClient.delete(`/api/v1/clubs/${clubId}/attachments/${deleteTarget._id}`);
      addToast(`Deleted "${deleteTarget.originalName}".`, 'success');
      setDeleteTarget(null);
      await fetchAttachments();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Unable to delete attachment.'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const renderStatusBadge = (att) => {
    if (att.status === 'AVAILABLE') {
      return (
        <Badge variant="approved" size="sm">
          <ShieldCheck className="w-3 h-3 mr-1" />
          Available
        </Badge>
      );
    }
    if (att.status === 'PENDING_SCAN' || att.status === 'UPLOADED') {
      return (
        <Badge variant="proposed" size="sm">
          <Clock className="w-3 h-3 mr-1" />
          Quarantined (Scan Pending)
        </Badge>
      );
    }
    if (att.status === 'REJECTED' || att.status === 'FAILED') {
      return (
        <Badge variant="danger" size="sm">
          <ShieldAlert className="w-3 h-3 mr-1" />
          Rejected
        </Badge>
      );
    }
    return (
      <Badge variant="default" size="sm">
        {att.status}
      </Badge>
    );
  };

  if (!attachmentsEnabled || disabledByServer) {
    return null;
  }

  return (
    <Card className="space-y-4">
      <CardHeader
        title={title}
        subtitle={`${subtitle} · Max ${formatBytes(policy?.maxFileSizeBytes || 10 * 1024 * 1024)} · PDF, Images, Office docs, TXT/CSV`}
        action={
          canUpload && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept={DEFAULT_ACCEPT_STRING}
                onChange={handleFileInputChange}
                className="sr-only"
                aria-label="Select file to attach"
              />
              <Button
                type="button"
                size="sm"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="w-3.5 h-3.5" />
                {uploading ? 'Uploading…' : 'Upload File'}
              </Button>
            </>
          )
        }
      />

      {canUpload && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-xl border border-dashed p-3.5 text-center text-xs transition-colors ${
            isDragging
              ? 'border-brand-600 bg-brand-50/60 text-brand-900'
              : 'border-border bg-subtle/40 text-mutedSlate'
          }`}
        >
          {uploading ? (
            <span className="font-semibold text-brand-700">{uploadStage || 'Processing upload…'}</span>
          ) : (
            <span className="flex items-center justify-center gap-2">
              <Paperclip className="w-3.5 h-3.5 text-brand-600" />
              Drag and drop a document here, or click <strong>Upload File</strong> above.
            </span>
          )}
        </div>
      )}

      {loading ? (
        <div className="py-6 text-center text-xs text-mutedSlate">Loading attachments…</div>
      ) : loadError ? (
        <div className="p-3 rounded-lg border border-coral-200 bg-coral-50 text-xs text-coral-800 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      ) : attachments.length === 0 ? (
        <div className="py-8 text-center text-xs text-mutedSlate">
          No attachments uploaded yet for this record.
        </div>
      ) : (
        <div className="space-y-2">
          {attachments.map((att) => (
            <div
              key={att._id}
              className="p-3 rounded-xl border border-border bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <FileText className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-ink truncate max-w-[260px]">
                      {att.originalName}
                    </span>
                    {renderStatusBadge(att)}
                  </div>
                  <div className="text-[11px] text-mutedSlate flex flex-wrap gap-2">
                    <span>{formatBytes(att.sizeBytes)}</span>
                    <span>·</span>
                    <span>{att.mimeType}</span>
                    {att.uploadedById?.fullName && (
                      <>
                        <span>·</span>
                        <span>Uploaded by {att.uploadedById.fullName}</span>
                      </>
                    )}
                  </div>
                  {att.rejectionReason && (
                    <p className="text-[11px] text-coral-700">{att.rejectionReason}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={att.status !== 'AVAILABLE' || downloadingId === att._id}
                  onClick={() => handleDownload(att)}
                  aria-label={`Download ${att.originalName}`}
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingId === att._id ? 'Preparing…' : 'Download'}
                </Button>
                {canDelete && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setDeleteTarget(att)}
                    aria-label={`Delete ${att.originalName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-coral-700" />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <PaginationBar
        pagination={pagination}
        onPageChange={(nextPage) => setPage(nextPage)}
        itemLabel="files"
      />

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title="Delete Attachment"
      >
        <div className="space-y-4 text-xs">
          <p className="text-charcoal-700 leading-relaxed">
            Permanently remove <strong>{deleteTarget?.originalName}</strong> from organization storage? This action cannot be undone.
          </p>
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={deleting}
              onClick={handleConfirmDelete}
            >
              {deleting ? 'Deleting…' : 'Confirm Delete'}
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

