#!/bin/sh
# Restores a backup into an EMPTY database and an EMPTY folder, then checks it with check-restore.ts.
# Usage: scripts/restore.sh <backup file>. Needs OWNER_DATABASE_URL, DATA_DIR and BACKUP_PASSPHRASE_FILE; the check also needs DATABASE_URL and MASTER_KEY.
set -eu
: "${1:?Give the backup file}" "${OWNER_DATABASE_URL:?}" "${DATA_DIR:?}" "${BACKUP_PASSPHRASE_FILE:?}"
umask 077
if [ -n "$(psql -At "$OWNER_DATABASE_URL" -c "select 1 from pg_tables where schemaname='public' limit 1")" ]; then echo "The target database is not empty. Nothing was changed." >&2; exit 1; fi
if [ -e "$DATA_DIR/files" ]; then echo "$DATA_DIR/files already exists. Nothing was changed." >&2; exit 1; fi
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
gpg --batch --quiet --decrypt --passphrase-file "$BACKUP_PASSPHRASE_FILE" --pinentry-mode loopback --output "$work/all.tar" "$1"
mkdir -p "$DATA_DIR"
tar -C "$work" -xf "$work/all.tar" db.dump
tar -C "$DATA_DIR" -xf "$work/all.tar" files
pg_restore --no-owner --exit-on-error --single-transaction --dbname="$OWNER_DATABASE_URL" "$work/db.dump"
if command -v node >/dev/null; then node "$(dirname "$0")/check-restore.ts"
else echo "Restored but NOT checked. Now run: docker compose run --rm app node scripts/check-restore.ts"; fi
