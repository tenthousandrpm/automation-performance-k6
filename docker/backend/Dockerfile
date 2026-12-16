# The Backend's own Dockerfile runs a development server, so this repo has its own.
# The build context is the unmodified `backend` submodule.
FROM python:3.12.16-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

# psycopg2 is compiled during installation.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev libpq-dev \
    && rm -rf /var/lib/apt/lists/*

COPY --from=image-files requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --requirement /tmp/requirements.txt

COPY . .
COPY --from=image-files settings_with_error_log.py ./
ENV DJANGO_SETTINGS_MODULE=settings_with_error_log

EXPOSE 8000

# The number of workers is part of the setup, 4 unless GUNICORN_WORKERS says otherwise: results
# measured with another number aren't comparable.
ENV GUNICORN_WORKERS=4
CMD ["sh", "-c", "python manage.py migrate && exec gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers \"$GUNICORN_WORKERS\""]
