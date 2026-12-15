-- The queries that took the most time in the Backend's database since the statistics were last
-- reset, which `make restore` does. Times are in milliseconds.
SELECT calls,
       round(total_exec_time::numeric, 1) AS total_ms,
       round(mean_exec_time::numeric, 2) AS mean_ms,
       round(max_exec_time::numeric, 1) AS max_ms,
       rows,
       shared_blks_hit,
       shared_blks_read,
       regexp_replace(query, '\s+', ' ', 'g') AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = 'realworld')
ORDER BY total_exec_time DESC
LIMIT 25;
