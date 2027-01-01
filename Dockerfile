FROM python:3.12-slim AS base

COPY --from=ghcr.io/astral-sh/uv:0.5 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    TZ=Europe/Kyiv

# Pango і шрифти з кирилицею — для WeasyPrint (PDF договорів); tzdata — час у логах;
# libcurl — для UAPKI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        tzdata libpango-1.0-0 libpangoft2-1.0-0 fonts-dejavu-core libcurl4 \
    && rm -rf /var/lib/apt/lists/*

# UID/GID збігаються з власником теки storage/ на сервері
ARG UID=1000
ARG GID=1000
RUN groupadd -g "$GID" app && useradd -u "$UID" -g app -m -s /usr/sbin/nologin app

WORKDIR /app

# Криптоперевірка підписів (ADR 0057): версію й SHA-256 закріплено в скрипті
COPY scripts/get_uapki.py /tmp/get_uapki.py
RUN python /tmp/get_uapki.py /opt/uapki
ENV UAPKI_DIR=/opt/uapki

COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project


# Тести перед деплоєм (deploy/autodeploy.sh): docker build --target test. У робочий образ
# не потрапляють. Інтеграційні потребують Docker — їх ганяє CI.
FROM base AS test
RUN uv sync --frozen --no-install-project
COPY . .
RUN uv sync --frozen
RUN python -m pytest -q tests/unit


FROM base AS runtime
# Код належить root і лише читається; писати процес може тільки в storage/ (том з compose)
COPY src ./src
COPY migrations ./migrations
COPY alembic.ini ./
RUN uv sync --frozen --no-dev
RUN mkdir -p storage && chown app:app storage

USER app
CMD ["python", "-m", "domovyk.interfaces.api"]
