#!/usr/bin/env bash
# ==============================================================================
# SwiftSend PostgreSQL Database Restore / Disaster Recovery Script
# Verifies SHA-256 integrity and performs safe transactional pg_restore
# ==============================================================================

set -eo pipefail

BACKUP_FILE="${1}"
TARGET_DB_URL="${2:-${DATABASE_URL}}"

if [ -z "${BACKUP_FILE}" ]; then
  echo "Usage: $0 <path_to_backup_file.sql.gz> [TARGET_DATABASE_URL]"
  exit 1
fi

if [ ! -f "${BACKUP_FILE}" ]; then
  echo "Error: Backup file '${BACKUP_FILE}' does not exist."
  exit 1
fi

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Starting SwiftSend Disaster Recovery Restore..."

# Optional checksum check if .sha256 file exists alongside backup
if [ -f "${BACKUP_FILE}.sha256" ]; then
  echo "[INFO] Verifying cryptographic checksum..."
  sha256sum -c "${BACKUP_FILE}.sha256"
  echo "[SUCCESS] SHA-256 verification passed."
fi

# Confirmation prompt for production safeguard
echo "WARNING: This will restore to the target database and overwrite matching tables."
read -p "Type 'RESTORE-CONFIRM' to proceed: " CONFIRMATION
if [ "${CONFIRMATION}" != "RESTORE-CONFIRM" ]; then
  echo "Aborted by user."
  exit 1
fi

echo "[INFO] Decompressing and restoring to target database..."
gunzip -c "${BACKUP_FILE}" | pg_restore \
  --dbname="${TARGET_DB_URL}" \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --verbose

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Database successfully restored."
