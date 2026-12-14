"""The Backend's own settings, plus errors written to the container's log.

With debug mode off, Django doesn't log unhandled errors to the console, so a failed request
would leave no trace. Only errors are logged, so this adds no work to successful requests.
"""

from config.settings import *  # noqa: F403

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"stderr": {"class": "logging.StreamHandler", "level": "ERROR"}},
    "root": {"handlers": ["stderr"]},
}
