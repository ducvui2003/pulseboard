# syntax=docker/dockerfile:1

# --- Stage 1: Builder (dùng uv cài dependencies vào /opt/venv) ---
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS builder

WORKDIR /app

ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

COPY pyproject.toml ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --no-dev --no-install-project

# --- Stage 2: Runtime (chỉ giữ Python slim + /opt/venv + source) ---
FROM python:3.12-slim-bookworm AS runtime

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/venv/bin:$PATH"

COPY --from=builder /opt/venv /opt/venv
COPY main.py ./

EXPOSE 8000

CMD ["sh", "-c", "set -- --host \"${SIMULATOR_HOST:-0.0.0.0}\" --port \"${SIMULATOR_PORT:-8000}\" --log-level \"${SIMULATOR_LOG_LEVEL:-info}\"; [ \"${SIMULATOR_RELOAD:-false}\" = \"true\" ] && set -- \"$@\" --reload; exec uvicorn main:app \"$@\""]
