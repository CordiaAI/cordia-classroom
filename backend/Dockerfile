# Same Python as CI (release-checks.yml), so what passes there is what runs here.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libreoffice-impress \
    && rm -rf /var/lib/apt/lists/*

# Pinned versions with hashes: every deploy installs exactly what CI tested.
COPY requirements.txt .
RUN pip install --require-hashes -r requirements.txt

# The API (and LibreOffice reading uploaded decks) runs as an unprivileged user that can't
# change the app's own files.
RUN useradd --create-home --uid 10001 app
COPY . .
USER app

EXPOSE 8080

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--timeout-graceful-shutdown", "20"]
