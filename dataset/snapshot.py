"""Saves the Dataset as a snapshot, restores the Backend's database from it, and identifies it.

The snapshot is a second database on the same PostgreSQL server. PostgreSQL copies it file by
file, so a restore is fast and every run starts from the same table layout and statistics.

Runs in the Backend's image, because it needs the Backend's migrations and password hashing.
"""

import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
import time
from collections.abc import Iterable
from importlib.metadata import distributions
from pathlib import Path
from urllib.parse import urlsplit

import content
import psycopg2
from psycopg2 import sql

BACKEND = Path("/app")
DATABASE_URL = os.environ["DATABASE_URL"]
LIVE = urlsplit(DATABASE_URL).path.removeprefix("/")
SNAPSHOT = f"{LIVE}_snapshot"
# Work happens in these two, so an interrupted command never leaves a half-finished database
# under one of the names above.
NEW_SNAPSHOT = f"{LIVE}_snapshot_new"
NEW_LIVE = f"{LIVE}_new"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["save", "restore", "identify"])
    command = parser.parse_args().command

    server = connect("postgres")
    try:
        if command == "save":
            save(server)
        elif command == "restore":
            restore(server)
        else:
            identify(server)
    finally:
        server.close()


def save(server) -> None:
    """Generates the Dataset in a new database and makes that the snapshot."""
    print("Generating the Dataset...", flush=True)
    started = time.monotonic()
    drop(server, NEW_SNAPSHOT)
    execute(server, "CREATE DATABASE {}", NEW_SNAPSHOT)
    migrate(NEW_SNAPSHOT)

    database = connect(NEW_SNAPSHOT)
    try:
        check_tables(database)
        with database.cursor() as cursor:
            for table, rows in content.generate():
                load(cursor, table, rows)
            identifier = contents_hash(cursor)
            # Otherwise PostgreSQL would do this work during a run.
            cursor.execute("VACUUM (FREEZE, ANALYZE)")
    finally:
        database.close()

    description = json.dumps({"dataset": identifier, "inputs": inputs_hash()})
    with server.cursor() as cursor:
        cursor.execute(
            sql.SQL("COMMENT ON DATABASE {} IS %s").format(sql.Identifier(NEW_SNAPSHOT)),
            [description],
        )
    # Nothing can change the snapshot by accident.
    execute(server, "ALTER DATABASE {} ALLOW_CONNECTIONS false", NEW_SNAPSHOT)
    drop(server, SNAPSHOT)
    execute(server, "ALTER DATABASE {} RENAME TO {}", NEW_SNAPSHOT, SNAPSHOT)
    print(f"Saved Dataset {identifier} in {time.monotonic() - started:.1f} s")


def restore(server) -> None:
    """Replaces the Backend's database with a copy of the snapshot."""
    saved = describe_snapshot(server)
    if saved is None or saved["inputs"] != inputs_hash():
        print("There is no snapshot yet." if saved is None else "The snapshot is out of date.")
        save(server)
        saved = describe_snapshot(server)

    started = time.monotonic()
    drop(server, NEW_LIVE)
    # Copies files instead of writing every page to the log, so that the run that follows doesn't
    # share the disk with leftover work.
    execute(server, "CREATE DATABASE {} TEMPLATE {} STRATEGY file_copy", NEW_LIVE, SNAPSHOT)
    drop(server, LIVE)
    execute(server, "ALTER DATABASE {} RENAME TO {}", NEW_LIVE, LIVE)
    reset_query_statistics(server)
    print(f"Restored Dataset {saved['dataset']} in {time.monotonic() - started:.1f} s")


def reset_query_statistics(server) -> None:
    """Starts PostgreSQL's query statistics afresh, so that they only show the run that follows.

    The extension lives in the server's own database rather than the Backend's, so that the
    snapshot stays as the Backend's migrations made it. Its statistics cover every database.
    """
    try:
        with server.cursor() as cursor:
            cursor.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
            cursor.execute("SELECT pg_stat_statements_reset()")
    except psycopg2.errors.ObjectNotInPrerequisiteState:
        sys.exit("PostgreSQL doesn't collect query statistics yet. Run make up to restart it.")


def identify(server) -> None:
    """Prints only the identifier of the snapshot's Dataset, so that results can record it."""
    saved = describe_snapshot(server)
    if saved is None:
        sys.exit("There is no snapshot yet. Run make restore first.")
    print(saved["dataset"])


def connect(database: str):
    connection = psycopg2.connect(DATABASE_URL, dbname=database, options="-c timezone=UTC")
    connection.autocommit = True
    return connection


def execute(server, statement: str, *databases: str) -> None:
    with server.cursor() as cursor:
        cursor.execute(sql.SQL(statement).format(*map(sql.Identifier, databases)))


def drop(server, database: str) -> None:
    # The Backend may still be connected.
    execute(server, "DROP DATABASE IF EXISTS {} WITH (FORCE)", database)


def migrate(database: str) -> None:
    """Creates the Backend's tables with its own migrations."""
    url = urlsplit(DATABASE_URL)._replace(path=f"/{database}").geturl()
    subprocess.run(
        [sys.executable, "manage.py", "migrate", "--verbosity", "0"],
        cwd=BACKEND,
        env={**os.environ, "DATABASE_URL": url},
        check=True,
    )


def check_tables(database) -> None:
    """Stops if a table isn't exactly as the generated rows expect it."""
    problems = []
    with database.cursor() as cursor:
        for table, expected in content.COLUMNS.items():
            cursor.execute(
                """
                SELECT attname,
                       format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN ' not null' ELSE '' END
                FROM pg_attribute
                WHERE attrelid = to_regclass(%s) AND attnum > 0 AND NOT attisdropped
                """,
                [table],
            )
            actual = dict(cursor.fetchall())
            if not actual:
                problems.append(f"{table}: the table is missing")
                continue
            for column in sorted(expected.keys() | actual.keys()):
                wanted, found = expected.get(column), actual.get(column)
                if wanted != found:
                    problems.append(
                        f"{table}.{column}: expected {wanted or 'no such column'}, "
                        f"found {found or 'no such column'}"
                    )
    if problems:
        sys.exit(
            "The Backend's tables don't match what the Dataset expects:\n"
            + "\n".join(f"  {problem}" for problem in problems)
            + "\nUpdate dataset/content.py to match the Backend's new tables."
        )


def load(cursor, table: str, rows: Iterable[content.Row]) -> None:
    data = io.StringIO("".join("\t".join(map(copy_value, row)) + "\n" for row in rows))
    columns = sql.SQL(", ").join(map(sql.Identifier, content.COLUMNS[table]))
    name = sql.Identifier(table)
    cursor.copy_expert(sql.SQL("COPY {} ({}) FROM STDIN").format(name, columns), data)
    # The rows bring their own ids, so new rows must continue after them.
    cursor.execute(
        sql.SQL("SELECT setval(pg_get_serial_sequence(%s, 'id'), max(id)) FROM {}").format(name),
        [table],
    )


def copy_value(value: object) -> str:
    if value is None:
        return r"\N"
    return str(value).replace("\\", r"\\").replace("\n", r"\n").replace("\t", r"\t")


def contents_hash(cursor) -> str:
    """A short hash of everything the Dataset's tables contain."""
    digest = hashlib.sha256()

    class Digest:
        write = staticmethod(digest.update)

    for table in content.COLUMNS:
        digest.update(f"{table}\n".encode())
        query = sql.SQL("COPY (SELECT * FROM {} ORDER BY id) TO STDOUT WITH (HEADER)")
        cursor.copy_expert(query.format(sql.Identifier(table)), Digest)
    return digest.hexdigest()[:12]


def inputs_hash() -> str:
    """Changes when the snapshot might come out differently, so that an old one isn't restored.

    Covers the files next to this one, the Backend's source and the installed packages. Those
    decide the rows, the tables and how passwords are hashed.
    """
    digest = hashlib.sha256()
    for folder in (Path(__file__).parent, BACKEND):
        for file in sorted(folder.rglob("*.py")):
            digest.update(f"{file}\n".encode())
            digest.update(file.read_bytes())
    packages = sorted(f"{package.name}=={package.version}" for package in distributions())
    digest.update("\n".join(packages).encode())
    return digest.hexdigest()


def describe_snapshot(server) -> dict[str, str] | None:
    with server.cursor() as cursor:
        cursor.execute(
            "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = %s",
            [SNAPSHOT],
        )
        row = cursor.fetchone()
    return json.loads(row[0]) if row else None


if __name__ == "__main__":
    main()
