import { check } from "k6";
import { Counter, Rate } from "k6/metrics";
import { type ApiResponse, requestGroupOf } from "../clients/http.ts";
import { failureMetric } from "../targets.ts";

const failures = new Rate(failureMetric);
// The same responses as a count, tagged with whether they failed, for monitoring. Prometheus gets
// a Rate only as a share since the start of the run, which hides a burst of failures late in a
// long run. Counts show it. The dashboard in docker/monitoring/ reads this metric by its name.
const checkedResponses = new Counter("checked_responses");

export type Body = Record<string, unknown>;

/**
 * Checks a response's status and main content. `hasContent` gets the parsed JSON object.
 * A body that can't be read is a failed check, not an exception, because k6 doesn't fail a run
 * for exceptions.
 *
 * Either failed check makes the response count as one failure in its request group.
 *
 * Returns the parsed body if both checks passed, so that the Journey can continue with it.
 */
export function checkResponse(
  response: ApiResponse,
  name: string,
  status: number,
  hasContent: (body: Body) => boolean,
): Body | undefined {
  const body = parseObject(response.body);
  const passed = check(response, {
    [`${name}: status is ${String(status)}`]: (r) => r.status === status,
    [`${name}: has its main content`]: () => body !== undefined && hasContent(body),
  });
  const tags = { request_group: requestGroupOf(response) };
  failures.add(!passed, tags);
  checkedResponses.add(1, { ...tags, failed: String(!passed) });
  return passed ? body : undefined;
}

/** Whether `value` is an object in which every given field is a non-empty string. */
export function hasText<Field extends string>(
  value: unknown,
  ...fields: Field[]
): value is Record<Field, string> {
  const object = (value ?? {}) as Record<string, unknown>;
  return fields.every((field) => typeof object[field] === "string" && object[field] !== "");
}

/** The field `name` of `value`, or `undefined` if `value` isn't an object. */
export function fieldOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** Whether `value` is an object in which every given field is `true` or `false`. */
export function hasBoolean<Field extends string>(
  value: unknown,
  ...fields: Field[]
): value is Record<Field, boolean> {
  const object = (value ?? {}) as Record<string, unknown>;
  return fields.every((field) => typeof object[field] === "boolean");
}

function parseObject(text: string | null): Body | undefined {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null ? (value as Body) : undefined;
  } catch {
    return undefined;
  }
}
