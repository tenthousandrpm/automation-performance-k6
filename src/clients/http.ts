import http, { type RefinedParams, type RefinedResponse } from "k6/http";
import type { RequestGroup } from "../request-groups.ts";

export type { RequestGroup };

export type ApiResponse = RefinedResponse<"text">;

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

// Remembers each response's request group, so that whoever judges a response can count it in the
// right group without being told again.
const groups = new WeakMap<ApiResponse, RequestGroup>();

/** Sends a request. Never judges the response. */
export function send(request: ApiRequest): ApiResponse {
  const { method, url, body, params } = prepare(request);
  const response = http.request(method, url, body, params);
  groups.set(response, request.group);
  return response;
}

/** Sends several requests in parallel, and returns the responses in the same order. */
export function sendAll(requests: ApiRequest[]): ApiResponse[] {
  // Copied once, because k6 gives a new object each time an element of its batch is read, and the
  // group must be remembered for the objects the caller gets.
  const responses = [
    ...http.batch(
      requests.map((request) => {
        const { method, url, body, params } = prepare(request);
        return { method, url, body, params };
      }),
    ),
  ];
  responses.forEach((response, index) => {
    const group = requests[index]?.group;
    if (group !== undefined) {
      groups.set(response, group);
    }
  });
  return responses;
}

/** The request group of a response from `send()` or `sendAll()`. */
export function requestGroupOf(response: ApiResponse): RequestGroup {
  const group = groups.get(response);
  if (group === undefined) {
    throw new Error(`The response from ${response.url} wasn't sent through the API clients.`);
  }
  return group;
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
