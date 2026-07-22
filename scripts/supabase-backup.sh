#!/usr/bin/env bash
# Self-hosted Supabase (OVH) daily logical backup of the `supabase-db` container.
#
# DEPLOYED ON THE BOX as /usr/local/bin/supabase-backup.sh, run by root cron:
#   30 3 * * * /usr/local/bin/supabase-backup.sh >/dev/null 2>&1        # 03:30 UTC daily
# (this repo copy is the version-controlled source — scp it to the box + re-add the
#  cron line if the box is ever rebuilt; the box has NO .git.)
#
# WHAT IT CAPTURES → /var/backups/supabase (root:root 700), keeps 14 days:
#   globals-<ts>.sql.gz   roles/grants (pg_dumpall --globals-only)
#   db-<ts>.dump          the whole `postgres` DB, custom format (all schemas: public,
#                         auth, storage, realtime, _realtime, vault, pgmq, …)
#   storage-<ts>.tar.gz   the storage volume (avatars / lottery images)
#
# RESTORE (onto a fresh stack):
#   gunzip -c globals-<ts>.sql.gz | docker exec -i supabase-db psql -U supabase_admin
#   docker exec -i supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists < db-<ts>.dump
#   tar xzf storage-<ts>.tar.gz -C /opt/supabase/volumes
#
# NOTE: local-only rotation. For real DR, replicate /var/backups/supabase off-box
# (S3 / another host) — see [[db-backup-howto]]. Backups contain the full DB incl.
# encrypted vault secrets, so keep the dir root-only.
set -uo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
DEST=/var/backups/supabase
CONTAINER=supabase-db
KEEP_DAYS=14
TS=$(date -u +%Y%m%d-%H%M%S)
LOG=$DEST/backup.log
mkdir -p "$DEST"; chmod 700 "$DEST"
log(){ echo "$(date -u +%FT%TZ) $*" >> "$LOG"; }
log "=== start $TS ==="
rc=0
# 1) globals (roles/grants)
if docker exec "$CONTAINER" pg_dumpall -U supabase_admin --globals-only 2>>"$LOG" | gzip > "$DEST/globals-$TS.sql.gz.tmp"; then
  mv "$DEST/globals-$TS.sql.gz.tmp" "$DEST/globals-$TS.sql.gz"; log "globals ok $(du -h "$DEST/globals-$TS.sql.gz"|cut -f1)"
else log "ERROR globals failed"; rm -f "$DEST/globals-$TS.sql.gz.tmp"; rc=1; fi
# 2) full db (custom format, compressed)
if docker exec "$CONTAINER" pg_dump -U supabase_admin -Fc -d postgres 2>>"$LOG" > "$DEST/db-$TS.dump.tmp"; then
  mv "$DEST/db-$TS.dump.tmp" "$DEST/db-$TS.dump"
  N=$(docker exec -i "$CONTAINER" pg_restore -l < "$DEST/db-$TS.dump" 2>>"$LOG" | wc -l); N=${N:-0}
  log "db ok $(du -h "$DEST/db-$TS.dump"|cut -f1), $N toc lines"
  [ "$N" -lt 50 ] && log "WARN db dump thin ($N)"
else log "ERROR db failed"; rm -f "$DEST/db-$TS.dump.tmp"; rc=1; fi
# 3) storage objects (bonus, guarded)
SV=/opt/supabase/volumes/storage
if [ -d "$SV" ]; then
  if tar czf "$DEST/storage-$TS.tar.gz.tmp" -C "$(dirname "$SV")" "$(basename "$SV")" 2>>"$LOG"; then
    mv "$DEST/storage-$TS.tar.gz.tmp" "$DEST/storage-$TS.tar.gz"; log "storage ok $(du -h "$DEST/storage-$TS.tar.gz"|cut -f1)"
  else log "WARN storage tar failed"; rm -f "$DEST/storage-$TS.tar.gz.tmp"; fi
else log "storage volume $SV not found — skipped"; fi
chmod 600 "$DEST"/globals-*.sql.gz "$DEST"/db-*.dump "$DEST"/storage-*.tar.gz 2>/dev/null || true
# 4) rotate (keep KEEP_DAYS)
find "$DEST" -maxdepth 1 -name 'db-*.dump' -mtime +$KEEP_DAYS -delete 2>>"$LOG"
find "$DEST" -maxdepth 1 -name 'globals-*.sql.gz' -mtime +$KEEP_DAYS -delete 2>>"$LOG"
find "$DEST" -maxdepth 1 -name 'storage-*.tar.gz' -mtime +$KEEP_DAYS -delete 2>>"$LOG"
log "rotate: $(ls -1 "$DEST"/db-*.dump 2>/dev/null|wc -l) db dumps kept"
log "=== end rc=$rc ==="
exit $rc
