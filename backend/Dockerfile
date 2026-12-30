# Same Python as CI (release-checks.yml), so what passes there is what runs here. CI pulls the same official image
# through Google's Docker Hub mirror (BASE_IMAGE), because anonymous Docker Hub pulls from shared runners hit its rate
# limit; fly deploy keeps the default.
ARG BASE_IMAGE=python:3.13-slim
FROM ${BASE_IMAGE}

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

# No access log: it records raw addresses (search words, calendar links). services/request_watch.py logs every request
# by its route template instead.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--timeout-graceful-shutdown", "20", "--no-access-log"]
