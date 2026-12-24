#!/bin/sh
# Writes one encrypted backup: the database, plus the document files (already encrypted with each firm's key).
# Needs OWNER_DATABASE_URL, DATA_DIR, BACKUP_DIR and BACKUP_PASSPHRASE_FILE. Keep MASTER_KEY and the passphrase somewhere else.
set -eu
: "${OWNER_DATABASE_URL:?}" "${DATA_DIR:?}" "${BACKUP_DIR:?}" "${BACKUP_PASSPHRASE_FILE:?}"
umask 077
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
name="practice-$(date -u +%Y%m%dT%H%M%SZ).tar.gpg"
mkdir -p "$BACKUP_DIR" "$DATA_DIR/files"
# Database first: a file added afterwards is extra and harmless, a row without its file would not be.
pg_dump --format=custom --file="$work/db.dump" "$OWNER_DATABASE_URL"
tar -C "$work" -cf "$work/all.tar" db.dump
tar -C "$DATA_DIR" -rf "$work/all.tar" files
gpg --batch --yes --quiet --symmetric --cipher-algo AES256 --passphrase-file "$BACKUP_PASSPHRASE_FILE" --pinentry-mode loopback --output "$BACKUP_DIR/$name.part" "$work/all.tar"
mv "$BACKUP_DIR/$name.part" "$BACKUP_DIR/$name"
# Keep 35 days here. Older copies belong in the off-site store.
find "$BACKUP_DIR" -name 'practice-*.tar.gpg' -mtime +35 -delete
echo "$BACKUP_DIR/$name"
