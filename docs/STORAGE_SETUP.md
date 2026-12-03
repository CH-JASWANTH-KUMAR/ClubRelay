# ClubRelay Private Object Storage Setup Guide (AWS S3 & Cloudflare R2)

## Architecture Summary

ClubRelay stores attachments in **private** S3-compatible object storage using short-lived presigned upload (`PUT`) and download (`GET`) URLs so binary payloads never buffer in Express or serverless function memory (`api/index.js`).

> **Optional Initial Deployment Mode (No R2/S3 Required):**
> - **Backend:** `ATTACHMENTS_ENABLED` defaults to `false` when `NODE_ENV=production` (and `true` in `development`/`test`). When `ATTACHMENTS_ENABLED=false`, Express starts in production without requiring `STORAGE_PROVIDER`, `STORAGE_BUCKET`, `STORAGE_ENDPOINT`, or R2/S3 keys, and all attachment endpoints return `503 ATTACHMENTS_DISABLED`.
> - **Frontend (Vercel):** Set `VITE_ATTACHMENTS_ENABLED=false` in Vercel environment variables to hide attachment upload/download panels cleanly until R2 is configured.
> - **Enabling Later:** Provision your private R2 or S3 bucket below, set `ATTACHMENTS_ENABLED=true` on the backend (Render) along with the required `STORAGE_*` variables, and set `VITE_ATTACHMENTS_ENABLED=true` (or unset it) on Vercel.

> **Verification Distinction:**
> - **Implemented:** `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` provider abstraction (`server/src/services/storageService.js`), `MockStorageProvider`, and unit/integration verification via mock storage & deterministic scanner hooks.
> - **Pending External Staging Verification:** Live presigned `PUT`/`GET` round-trips against a provisioned AWS S3 or Cloudflare R2 bucket once staging credentials, bucket CORS, and optional antivirus webhooks are supplied.

---

## 1. Bucket Creation & Privacy Hardening

### AWS S3
1. Create a dedicated bucket per environment (e.g. `clubrelay-staging-attachments`, `clubrelay-prod-attachments`).
2. **Block All Public Access:** Enable all four S3 Block Public Access settings (`BlockPublicAcls`, `IgnorePublicAcls`, `BlockPublicPolicy`, `RestrictPublicBuckets`).
3. **Object Ownership:** Set `Bucket owner enforced` (ACLs disabled). ClubRelay never uses `public-read` ACLs.
4. **Encryption at Rest:** Enable default SSE-S3 (`AES-256`) or SSE-KMS.
5. **Versioning & Backups:** Enable bucket versioning in production to protect against accidental deletion before lifecycle expiry; configure cross-region replication only if required by institutional policy.

### Cloudflare R2
1. Create a private R2 bucket without enabling any `r2.dev` public subdomain or custom public domain.
2. Note your R2 S3 API endpoint: `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com`.
3. Set `STORAGE_PROVIDER=r2`, `STORAGE_REGION=auto`, and `STORAGE_ENDPOINT=https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com`.

---

## 2. Least-Privilege IAM / Service-Account Permissions

Grant the ClubRelay backend IAM user/role (or R2 Object Read & Write API token) permissions scoped strictly to `clubs/*` inside the target bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ClubRelayBucketList",
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": ["arn:aws:s3:::clubrelay-prod-attachments"],
      "Condition": {
        "StringLike": {
          "s3:prefix": ["clubs/*"]
        }
      }
    },
    {
      "Sid": "ClubRelayScopedObjects",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject",
        "s3:HeadObject"
      ],
      "Resource": ["arn:aws:s3:::clubrelay-prod-attachments/clubs/*"]
    }
  ]
}
```

Do **not** grant wildcard bucket admin, `s3:PutBucketPolicy`, or `s3:PutObjectAcl`.

---

## 3. Bucket CORS Configuration

Direct browser-to-storage presigned `PUT` uploads require strict CORS matching your explicit production frontend origins (`CLIENT_ORIGIN` — never `*` in production):

```json
[
  {
    "AllowedOrigins": ["https://clubrelay.edu", "https://app.clubrelay.edu"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

Browsers upload using `credentials: 'omit'` to avoid sending ClubRelay cookies to storage endpoints.

---

## 4. Lifecycle Rules & Orphan Cleanup

1. Configure a bucket lifecycle rule to **AbortIncompleteMultipartUpload** after **1 day**.
2. Configure **Delete expired object delete markers / noncurrent versions** (for example, expire noncurrent versions after 30 days) if versioning is enabled.
3. Schedule the ClubRelay orphan audit/cleanup worker to reconcile stuck `DELETE_PENDING` database records and abandoned `PENDING_UPLOAD` storage keys:
   - Dry-run CLI: `node server/src/scripts/cleanOrphanedAttachments.js`
   - Apply CLI: `node server/src/scripts/cleanOrphanedAttachments.js --apply`
   - Protected HTTP cron (Vercel/serverless safe): `POST /api/v1/internal/attachments/cleanup` with header `X-Email-Worker-Secret: <EMAIL_WORKER_SECRET>` and JSON `{ "apply": true }`.

---

## 5. Required Production Environment Variables

Configure these in your server/Vercel secrets (never commit real secrets or `.env` files):

```bash
STORAGE_PROVIDER=s3            # or 'r2'
STORAGE_BUCKET=clubrelay-prod-attachments
STORAGE_REGION=us-east-1       # use 'auto' for Cloudflare R2
STORAGE_ENDPOINT=              # required HTTPS endpoint for Cloudflare R2
STORAGE_ACCESS_KEY_ID=<IAM_ACCESS_KEY>
STORAGE_SECRET_ACCESS_KEY=<IAM_SECRET_KEY>
STORAGE_MAX_FILE_SIZE_BYTES=10485760
STORAGE_ALLOWED_MIME_TYPES=application/pdf,image/jpeg,image/png,image/webp,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation
STORAGE_REQUIRE_SCAN=false     # set 'true' only with STORAGE_SCAN_PROVIDER=webhook
STORAGE_SCAN_PROVIDER=none     # 'webhook' when connecting an external AV scanner
STORAGE_SCAN_WEBHOOK_URL=      # HTTPS AV scanning webhook endpoint if enabled
```

---

## 6. Security, Signature Inspection & Malware Scanning Policy

- Presigned upload URLs default to **300 seconds** (`ContentType` and `ContentLength` bound) and download URLs default to **120 seconds** (`ResponseContentDisposition: attachment; filename="..."` and server-verified MIME type).
- `completeUpload` verifies actual object presence, size limits, header MIME match, and magic-byte head inspection (`file-type` + active-content HTML/SVG/executable/shebang detection over the first 8 KB).
- Partial range reads are an intentional serverless-memory safeguard; they do not scan full multi-megabyte streams for dormant viruses.
- **Explicit Production Scan Policy:** ClubRelay does not ship an embedded antivirus engine. Setting `STORAGE_REQUIRE_SCAN=true` without an external scanner keeps completed uploads quarantined (`PENDING_SCAN` / `UNSCANNED_QUARANTINED`) and blocks downloads until an external scanner posts a `CLEAN` verdict to `POST /api/v1/internal/attachments/:attachmentId/scan-result`.

---

## 7. Cost & Upload-Size Guardrails

- Default per-file cap is **10 MB** (`STORAGE_MAX_FILE_SIZE_BYTES=10485760`), with a hard ceiling of **50 MB** validated at startup.
- Keeping file bytes out of Express/Vercel avoids serverless 4.5 MB request-body ceilings and outbound egress charges through the API tier.

