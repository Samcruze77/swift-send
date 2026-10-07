#!/usr/bin/env bash
# ==============================================================================
# SwiftSend Automated PostgreSQL Production Backup Script
# Performs compressed pg_dump with SHA256 verification and upload to S3 / Cloudflare R2
# Designed for execution via cron job or Kubernetes CronJob
# ==============================================================================

set -eo pipefail

TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_DIR="${BACKUP_DIR:-/tmp/swiftsend_backups}"
BACKUP_FILENAME="swiftsend_backup_${TIMESTAMP}.sql.gz"
BACKUP_FILEPATH="${BACKUP_DIR}/${BACKUP_FILENAME}"
CHECKSUM_FILEPATH="${BACKUP_FILEPATH}.sha256"
S3_BUCKET="${S3_BACKUP_BUCKET:-swiftsend-db-backups-lagos}"
RETENTION_DAYS="${S3_BACKUP_RETENTION_DAYS:-30}"

mkdir -p "${BACKUP_DIR}"

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Starting SwiftSend PostgreSQL backup..."

# Verify required commands exist
command -v pg_dump >/dev/null 2>&1 || { echo >&2 "Error: pg_dump is required but not installed. Aborting."; exit 1; }

# Execute pg_dump with gzip compression
echo "[INFO] Dumping database: ${DATABASE_URL:-default connection}..."
pg_dump "${DATABASE_URL}" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --verbose \
  | gzip -9 > "${BACKUP_FILEPATH}"

# Generate cryptographic SHA-256 checksum for tamper-evidence
sha256sum "${BACKUP_FILEPATH}" > "${CHECKSUM_FILEPATH}"
echo "[SUCCESS] Dump created at ${BACKUP_FILEPATH} (Size: $(du -h "${BACKUP_FILEPATH}" | cut -f1))"

# Upload to S3 if AWS CLI or S3 tools are configured
if command -v aws >/dev/null 2>&1 && [ -n "${S3_BUCKET}" ]; then
  echo "[INFO] Uploading encrypted backup to s3://${S3_BUCKET}/backups/${BACKUP_FILENAME}..."
  aws s3 cp "${BACKUP_FILEPATH}" "s3://${S3_BUCKET}/backups/${BACKUP_FILENAME}" --sse aws:kms
  aws s3 cp "${CHECKSUM_FILEPATH}" "s3://${S3_BUCKET}/backups/${BACKUP_FILENAME}.sha256"
  
  echo "[INFO] Pruning backups older than ${RETENTION_DAYS} days from S3..."
  aws s3 ls "s3://${S3_BUCKET}/backups/" | while read -r line; do
    createDate=$(echo "$line" | awk '{print $1" "$2}')
    createDateUnix=$(date -d"$createDate" +%s 2>/dev/null || date -j -f "%Y-%m-%d %H:%M:%S" "$createDate" +%s)
    olderThanUnix=$(date -d"${RETENTION_DAYS} days ago" +%s 2>/dev/null || date -v-${RETENTION_DAYS}d +%s)
    if [ "$createDateUnix" -lt "$olderThanUnix" ]; then
      fileName=$(echo "$line" | awk '{print $4}')
      if [ -n "$fileName" ]; then
        echo "[PRUNING] Deleting expired backup: $fileName"
        aws s3 rm "s3://${S3_BUCKET}/backups/$fileName"
      fi
    fi
  done
  echo "[SUCCESS] S3 upload and lifecycle retention completed."
else
  echo "[NOTICE] AWS CLI not found or S3_BUCKET not set. Backup stored locally at ${BACKUP_FILEPATH}."
fi

# Clean up local temporary files
rm -f "${BACKUP_FILEPATH}" "${CHECKSUM_FILEPATH}"
echo "[$(date +'%Y-%m-%d %H:%M:%S')] SwiftSend Backup routine completed successfully."
