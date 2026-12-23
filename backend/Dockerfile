FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY index.html styles.css app.js logic.js icon.svg manifest.webmanifest robots.txt sitemap.xml 404.html ./
COPY backend/server.py backend/server.py

# Non-loopback bind inside the container, so a token is mandatory.
# docker-compose.yml maps the port to 127.0.0.1 on the host only.
ENV DIRSEARCH_WEB_HOST=0.0.0.0 \
    DIRSEARCH_WEB_PORT=8000 \
    DIRSEARCH_WEB_DATA=/app/backend/data
EXPOSE 8000
CMD ["python", "backend/server.py"]
