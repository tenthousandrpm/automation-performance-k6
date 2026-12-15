import { type ApiRequest, type ApiResponse, send, sendAll } from "./http.ts";

export interface Credentials {
  email: string;
  password: string;
}

export function logIn(credentials: Credentials): ApiResponse {
  return send(logInRequest(credentials));
}

/** Logs several users in at once. Responses come back in the same order. */
export function logInAll(credentials: Credentials[]): ApiResponse[] {
  return sendAll(credentials.map(logInRequest));
}

/** The logged-in user. The response holds a fresh token, so this is also how tokens are renewed. */
export function getCurrentUser(token: string): ApiResponse {
  return send({
    method: "GET",
    path: "/user",
    endpoint: "GET /user",
    group: "token-renewal",
    token,
  });
}

function logInRequest(credentials: Credentials): ApiRequest {
  return {
    method: "POST",
    path: "/users/login",
    endpoint: "POST /users/login",
    group: "login",
    body: { user: credentials },
  };
}
