import http, { type RefinedParams, type RefinedResponse } from "k6/http";

export type ApiResponse = RefinedResponse<"text">;

/**
 * Requests are judged per group, so that slow article lists aren't hidden by fast, simple reads.
 * - `article-list`: article lists and the feed
 * - `simple-read`: a single article, comments, tags or a profile
 * - `write`: anything that changes data, such as publishing an article or following an author
 * - `login`: logging in, which is slow on purpose because it hashes the password
 * - `token-renewal`: getting a fresh token through the current user. Kept apart from the reads,
 *   because a run renews tokens only now and then, whatever its load
 */
export type RequestGroup = "article-list" | "simple-read" | "write" | "login" | "token-renewal";

/** A request to send, labelled with its endpoint and request group. */
export interface ApiRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  endpoint: string;
  group: RequestGroup;
  /** Sent as the logged-in user's token. Without it, the request is anonymous. */
  token?: string;
  /** Sent as JSON. */
  body?: object;
}

const baseUrl = requireSetting("BACKEND_BASE_URL");

/** Sends a request. Never judges the response. */
export function send(request: ApiRequest): ApiResponse {
  const { method, url, body, params } = prepare(request);
  return http.request(method, url, body, params);
}

/** Sends several requests in parallel, and returns the responses in the same order. */
export function sendAll(requests: ApiRequest[]): ApiResponse[] {
  return http.batch(
    requests.map((request) => {
      const { method, url, body, params } = prepare(request);
      return { method, url, body, params };
    }),
  );
}

/** Sends a GET request without a token. */
export function get(path: string, endpoint: string, group: RequestGroup): ApiResponse {
  return send({ method: "GET", path, endpoint, group });
}

function prepare({ method, path, endpoint, group, token, body }: ApiRequest) {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers["Authorization"] = `Token ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const params: RefinedParams<"text"> = {
    responseType: "text",
    headers,
    tags: { name: endpoint, request_group: group },
  };
  return {
    method,
    url: `${baseUrl}${path}`,
    body: body === undefined ? null : JSON.stringify(body),
    params,
  };
}

function requireSetting(name: string): string {
  const value = __ENV[name];
  if (!value) {
    throw new Error(`${name} is not set. Run the tests with make.`);
  }
  return value;
}
