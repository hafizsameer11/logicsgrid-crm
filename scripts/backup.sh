#!/bin/sh
# Daily Postgres backup. Cron on the VPS:  0 3 * * * cd /opt/logicsgrid-crm && ./scripts/backup.sh
# Then copy ./backups off the server (rclone to S3/B2/Drive). A backup on the same disk is not a backup.
set -eu
mkdir -p backups
STAMP=$(date +%Y-%m-%d_%H%M)
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-crm}" "${POSTGRES_DB:-logicsgrid_crm}" | gzip > "backups/crm_$STAMP.sql.gz"
find backups -name 'crm_*.sql.gz' -mtime +14 -delete
echo "backups/crm_$STAMP.sql.gz"
