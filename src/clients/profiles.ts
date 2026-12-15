import { type ApiResponse, send } from "./http.ts";

export function followProfile(username: string, token: string): ApiResponse {
  return send({
    method: "POST",
    path: `/profiles/${username}/follow`,
    endpoint: "POST /profiles/{username}/follow",
    group: "write",
    token,
  });
}

export function unfollowProfile(username: string, token: string): ApiResponse {
  return send({
    method: "DELETE",
    path: `/profiles/${username}/follow`,
    endpoint: "DELETE /profiles/{username}/follow",
    group: "write",
    token,
  });
}
