import http, { type RefinedResponse } from "k6/http";

export type ApiResponse = RefinedResponse<"text">;

/** Requests are judged per group, so that a slow list isn't hidden by fast single reads. */
export type RequestGroup = "list" | "single";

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
