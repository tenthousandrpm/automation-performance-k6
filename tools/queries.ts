import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * The database queries that took the most time since the Dataset was last restored, from
 * PostgreSQL's `pg_stat_statements`, as a table to read or as CSV.
 */
export function topQueries(format: "aligned" | "csv"): string {
  return execFileSync(
    "docker",
    [
      ...["compose", "exec", "-T", "db", "psql", "--username", "postgres", "--dbname", "postgres"],
      ...["--quiet", "--no-psqlrc", "--set", "ON_ERROR_STOP=1"],
      ...(format === "csv" ? ["--csv"] : []),
    ],
    {
      encoding: "utf8",
      input: readFileSync("docker/db/top-queries.sql", "utf8"),
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
}
