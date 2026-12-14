import { type ApiResponse, get } from "./http.ts";

export function listTags(): ApiResponse {
  return get("/tags", "GET /tags", "simple-read");
}
