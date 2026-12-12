FROM python:3.12-alpine

WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY attackmap_worker /app/attackmap_worker

RUN addgroup -S attackmap && adduser -S -G attackmap attackmap \
    && mkdir -p /var/lib/attackmap /fixtures \
    && chown -R attackmap:attackmap /var/lib/attackmap /app

USER attackmap
ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "-m", "attackmap_worker.main"]
CMD ["--loop", "--interval", "15"]
