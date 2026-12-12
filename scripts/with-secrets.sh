#!/bin/sh
# Loads the generated secrets (see init-secrets.mjs), builds DATABASE_URL,
# then runs the given command.
set -e
if [ -f /secrets/app.env ]; then
  set -a
  . /secrets/app.env
  set +a
fi
export DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER:-crm}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-logicsgrid_crm}}"
exec "$@"
