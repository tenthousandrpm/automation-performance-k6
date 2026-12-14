import { check } from "k6";
import type { ApiResponse } from "../clients/http.ts";

type Body = Record<string, unknown>;

/**
 * Checks a response's status and main content. `hasContent` gets the parsed JSON object.
 * A body that can't be read is a failed check, not an exception, because k6 doesn't fail a run
 * for exceptions.
 */
export function checkResponse(
  response: ApiResponse,
  name: string,
  status: number,
  hasContent: (body: Body) => boolean,
): void {
  check(response, {
    [`${name}: status is ${String(status)}`]: (r) => r.status === status,
    [`${name}: has its main content`]: (r) => {
      const body = parseObject(r.body);
      return body !== undefined && hasContent(body);
    },
  });
}

function parseObject(text: string | null): Body | undefined {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null ? (value as Body) : undefined;
  } catch {
    return undefined;
  }
}
