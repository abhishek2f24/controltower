# ControlTower control plane — Render deployment (TRD §10).
# Render: set env GITHUB_TOKEN (+ CT_MOCK=0) and attach a disk at /data for SQLite.
FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY tower ./tower
COPY sdk ./sdk
COPY policies ./policies
COPY fixtures ./fixtures

ENV CT_DB_PATH=/data/controltower.db \
    GITHUB_MODELS_BASE_URL=https://models.github.ai/inference \
    CT_MODEL=gpt-4o-mini

EXPOSE 8100
# Render injects PORT; default to the TRD port locally.
CMD ["sh", "-c", "mkdir -p /data && uvicorn tower.app:app --host 0.0.0.0 --port ${PORT:-8100}"]
