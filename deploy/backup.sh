#!/usr/bin/env bash
# Щоденна копія бази й файлів (docs/DEPLOY.md). cron на сервері, зі зсувом від сусіда:
#   10 4 * * * bash $HOME/apps/domovyk/deploy/backup.sh
# Без storage/ownership (довідки стираються одразу, ADR 0029) і без .env: файли в копії
# зашифровані, а ключ FERNET_KEY зберігається окремо.
set -uo pipefail
umask 077

cd "$(dirname "$0")/.." || exit 1
export COMPOSE_FILE=docker-compose.prod.yml
DIR=backups
KEEP=7
mkdir -p "$DIR" logs
LOG=logs/backup.log
STAMP=$(TZ=Europe/Kyiv date '+%F_%H%M%S')
DB="$DIR/db-$STAMP.dump"
FILES="$DIR/storage-$STAMP.tar.gz"

log() { echo "$(TZ=Europe/Kyiv date '+%F %T') $*" >> "$LOG"; }
fail() { log "$1"; rm -f "$DB" "$FILES"; exit 1; }

docker compose exec -T domovyk-db pg_dump -U domovyk -Fc domovyk > "$DB" 2>> "$LOG" \
    || fail "копія бази не вдалась"
# Файл читається від початку до кінця, а не лише існує
docker compose exec -T domovyk-db pg_restore -f /dev/null < "$DB" 2>> "$LOG" \
    || fail "копія бази не читається"

tar --exclude=storage/ownership --exclude=storage/trust-lists -czf "$FILES" storage 2>> "$LOG"
[ $? -le 1 ] || fail "копія файлів не вдалась"  # 1 — файл змінився під час читання, не біда

# Лишаємо KEEP найновіших
for kind in db storage; do
    ls -1t "$DIR/$kind"-* 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
done
log "копія $STAMP: база $(du -h "$DB" | cut -f1), файли $(du -h "$FILES" | cut -f1)"
