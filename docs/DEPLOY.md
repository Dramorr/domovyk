# Розгортання на VPS

Домовик працює в Docker Compose у `~/apps/domovyk` ([docker-compose.prod.yml](../docker-compose.prod.yml)). Сервер спільний із сусіднім проєктом spender. Портів назовні не відкриваємо: 443 тримає Caddy сусіда, він приймає HTTPS і передає запити до API через docker-мережу `edge`.

```
Mini App (GitHub Pages) ──HTTPS──▶ VPS:443 (Caddy сусіда) ──edge──▶ domovyk-api:8000
Telegram ◀──polling── domovyk-bot
domovyk-worker — сповіщення, нагадування, прибирання
domovyk-db (Postgres + PostGIS), domovyk-redis — лише у внутрішній мережі
```

| Що | Де в `~/apps/domovyk` |
|---|---|
| код | клон публічного репозиторію через HTTPS (ключ не потрібен) |
| секрети | `.env`, права 600, в образ не потрапляє |
| база | `data/postgres` |
| Redis (стан діалогів бота, черга) | `data/redis` |
| файли користувачів | `storage/`, зашифровані `FERNET_KEY` |
| копії | `backups/` |
| журнали скриптів | `logs/deploy.log`, `logs/backup.log` |
| логи сервісів | `docker compose logs <сервіс>` (10 МБ × 3) |

Теки `storage logs backups data` створюємо до першого запуску від свого користувача, інакше Docker створить їх від root і застосунок не зможе писати.

## Змінні

Шаблон — `.env.example`. Для сервера важливі:

- `COMPOSE_FILE=docker-compose.prod.yml` — щоб вистачало `docker compose ps` без `-f`;
- `APP_ENV=staging` — без `/docs`, без dev-обходів; модератор не може перевіряти власний об'єкт чи договір;
- `POSTGRES_PASSWORD` — лише літери й цифри (потрапляє в адресу бази);
- `FERNET_KEY`, `HMAC_SECRET` — ті самі, з якими створено дані. **Без `FERNET_KEY` файли й реквізити не прочитати ніколи**: тримай його окремо від сервера;
- `CONTRACTS_REQUIRE_MODERATOR=false` — справжні підписи приймає сам Домовик, модератору лишаються сумнівні ([ADR 0057](decisions/0057-signature-crypto-check.md)). `UAPKI_DIR` задає `Dockerfile`, у `.env` його не пиши;
- `DATABASE_URL`, `REDIS_URL`, `STORAGE_DIR`, `API_HOST`, `TZ` compose задає сам.

Змінив `.env` — `docker compose up -d`.

## HTTPS

Раз на сервері: `docker network create edge`. У репозиторії сусіда (не звідси): його Caddy підключено до `edge`, а в `Caddyfile` є блок

```
<піддомен Домовика> {
	tls {
		issuer acme {
			disable_http_challenge
		}
	}
	reverse_proxy domovyk-api:8000
}
```

Адреса API вшивається в Mini App під час збірки: змінна репозиторію GitHub `API_URL` = `https://<піддомен>`, потім Actions → **pages** → Run workflow.

Після зміни `API_URL` Mini App може казати «Немає зв'язку із сервером», хоча `/health` відповідає: Telegram показує закешовану збірку зі старою адресою. Допомагає очистити кеш Telegram.

## Оновлення коду: автодеплой

Cron раз на 2 хв запускає [deploy/autodeploy.sh](../deploy/autodeploy.sh). Є новий коміт у `main`:

1. юніт-тести в Docker (`--target test`) на коді з `origin/main`, робоча тека не змінюється;
2. якщо змінились міграції — копія бази;
3. `git merge --ff-only`;
4. `docker compose up -d --build` (міграції застосовує сервіс `domovyk-migrate`);
5. `docker image prune -f` і чищення кешу збирання, яким не користувались 3 доби (кеш спільний із сусідом: йому це коштує лише довшого збирання).

Тести впали — працює стара версія, цей коміт більше не пробуємо, чекаємо наступного. Інтеграційні тести ганяє лише CI, автодеплой їх не чекає.

**Кожен push у `main` за кілька хвилин іде на сервер.** Код на сервері не правити: `merge --ff-only` зупинить автодеплой.

## Копії

[deploy/backup.sh](../deploy/backup.sh) щодня: `db-<дата>.dump` (`pg_dump -Fc`, перевірений читанням) і `storage-<дата>.tar.gz`. Лишаються 7 найновіших. Без `storage/ownership`, `storage/trust-lists` і без `.env` ([ADR 0029](decisions/0029-document-retention.md)).

Копії лежать на тому самому сервері: рятують від зіпсованої бази чи невдалої міграції, але не від втрати VPS.

Cron (`crontab -e`; рядків сусіда не чіпати, хвилини зсунуті від нього):

```
1-59/2 * * * * bash $HOME/apps/domovyk/deploy/autodeploy.sh
10 4 * * * bash $HOME/apps/domovyk/deploy/backup.sh
```

### Відновити

```bash
bash deploy/restore.sh backups/db-<дата>.dump    # замінює базу, друкує кількість рядків
tar -xzf backups/storage-<дата>.tar.gz           # файли, якщо треба
docker compose up -d
```

## Правило

Одночасно працює **одна** копія бота з бойовим токеном. Дві ділять оновлення Telegram навпіл і пишуть у різні бази. Для розробки на ноуті — окремий тестовий бот (@BotFather) у локальному `.env`.
