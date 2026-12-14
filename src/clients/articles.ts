import { type ApiResponse, get } from "./http.ts";

export function listArticles(): ApiResponse {
  return get("/articles", "GET /articles", "article-list");
}

export function getArticle(slug: string): ApiResponse {
  return get(`/articles/${slug}`, "GET /articles/{slug}", "simple-read");
}

export function listComments(slug: string): ApiResponse {
  return get(`/articles/${slug}/comments`, "GET /articles/{slug}/comments", "simple-read");
}
