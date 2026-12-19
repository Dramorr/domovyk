#!/usr/bin/env bash
# Автодеплой (docs/DEPLOY.md). cron запускає раз на 2 хв, зі зсувом від сусіднього проєкту:
#   1-59/2 * * * * bash $HOME/apps/domovyk/deploy/autodeploy.sh
# Якщо в origin/main з'явився новий коміт: тести в Docker -> копія бази (коли є міграції)
# -> git merge -> перезбирання й перезапуск.
# Тести впали — працює стара версія, а цей коміт більше не пробуємо (чекаємо наступного).
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
mkdir -p logs
LOG=logs/deploy.log
FAILED=logs/.deploy-failed
export COMPOSE_FILE=docker-compose.prod.yml

exec 9>/tmp/domovyk-autodeploy.lock
flock -n 9 || exit 0  # попередній запуск ще триває

log() { echo "$(TZ=Europe/Kyiv date '+%F %T') $*" >> "$LOG"; }

# Журнал не росте без меж
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1000000 ]; then
    tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

git fetch --quiet origin main || { log "git fetch не вдався"; exit 1; }
old=$(git rev-parse HEAD)
new=$(git rev-parse origin/main)
[ "$old" = "$new" ] && exit 0
[ "$(cat "$FAILED" 2>/dev/null)" = "$new" ] && exit 0

fail() { log "$1"; echo "$new" > "$FAILED"; exit 1; }

log "нова версія ${new:0:7} (була ${old:0:7}): $(git log -1 --format=%s "$new")"

# Тести на коді з origin/main, не чіпаючи робочу теку
git archive "$new" | docker build --quiet --target test - >> "$LOG" 2>&1 \
    || fail "тести впали; працює стара версія ${old:0:7}"

# Міграцію назад не відмотаєш без копії
if ! git diff --quiet "$old" "$new" -- migrations; then
    bash deploy/backup.sh || fail "копія бази перед міграцією не вдалась; працює стара версія ${old:0:7}"
fi

git merge --ff-only --quiet "$new" \
    || fail "git merge --ff-only не вдався (локальні зміни на сервері?); працює стара версія ${old:0:7}"

docker compose up -d --build --remove-orphans >> "$LOG" 2>&1 \
    || fail "docker compose up не вдався, код уже ${new:0:7}: перевір docker compose ps і logs"
docker image prune -f > /dev/null 2>&1
# Спільний зі spender кеш збирання: прибираємо лише те, чим ніхто не користувався 3 доби
docker builder prune -f --filter until=72h > /dev/null 2>&1
rm -f "$FAILED"
log "оновлено до ${new:0:7}"
