#!/usr/bin/env bash
# Відновити базу з дампа pg_dump -Fc (docs/DEPLOY.md):
#   bash deploy/restore.sh backups/db-<дата>.dump
# Поточна база ЗАМІНЮЄТЬСЯ. Застосунок зупиняється; після перевірки: docker compose up -d
set -euo pipefail

cd "$(dirname "$0")/.."
export COMPOSE_FILE=docker-compose.prod.yml
DUMP=${1:?Вкажи файл дампа}
[ -s "$DUMP" ] || { echo "Немає файлу або він порожній: $DUMP"; exit 1; }

read -r -p "Базу domovyk буде замінено вмістом $DUMP. Напиши «так»: " answer
[ "$answer" = "так" ] || { echo "Скасовано."; exit 1; }

docker compose stop domovyk-api domovyk-bot domovyk-worker
docker compose up -d --wait domovyk-db
docker compose exec -T domovyk-db pg_restore -f /dev/null < "$DUMP"  # спершу — чи дамп цілий
docker compose exec -T domovyk-db psql -q -v ON_ERROR_STOP=1 -U domovyk -d postgres \
    -c "DROP DATABASE IF EXISTS domovyk WITH (FORCE)" \
    -c "CREATE DATABASE domovyk TEMPLATE template0"
docker compose exec -T domovyk-db pg_restore --exit-on-error -U domovyk -d domovyk < "$DUMP"

echo "Відновлено. Рядків у таблицях:"
docker compose exec -T domovyk-db psql -At -F ' ' -U domovyk -d domovyk < deploy/row-counts.sql
