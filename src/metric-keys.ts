/**
 * The key under which k6 reports a metric's figures for some tags, such as
 * `http_req_duration{request_group:write,phase:burst}`. k6 reports them under the key as a threshold
 * names it, and only for metrics with a threshold.
 *
 * Pure TypeScript without k6 imports, so that the verdict logic can use it in Node.
 */
export function metricKey(metric: string, tags: Readonly<Record<string, string>> = {}): string {
  const pairs = Object.entries(tags).map(([name, value]) => `${name}:${value}`);
  return pairs.length === 0 ? metric : `${metric}{${pairs.join(",")}}`;
}
