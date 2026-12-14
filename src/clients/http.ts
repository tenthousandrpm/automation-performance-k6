import http, { type RefinedResponse } from "k6/http";

export type ApiResponse = RefinedResponse<"text">;

/**
 * Requests are judged per group, so that slow article lists aren't hidden by fast, simple reads.
 * - `article-list`: article lists and the feed
 * - `simple-read`: a single article, comments, tags or a profile
 */
export type RequestGroup = "article-list" | "simple-read";

const baseUrl = requireSetting("BACKEND_BASE_URL");

/** Sends a GET request, labelled with its endpoint and request group. Never judges the response. */
export function get(path: string, endpoint: string, group: RequestGroup): ApiResponse {
  return http.get(`${baseUrl}${path}`, {
    responseType: "text",
    tags: { name: endpoint, request_group: group },
  });
}

function requireSetting(name: string): string {
  const value = __ENV[name];
  if (!value) {
    throw new Error(`${name} is not set. Run the tests with make.`);
  }
  return value;
}
