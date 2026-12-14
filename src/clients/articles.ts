import { type ApiResponse, get } from "./http.ts";

export function listArticles(): ApiResponse {
  return get("/articles", "GET /articles", "article-list");
}
