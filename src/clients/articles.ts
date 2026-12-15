import { type ApiResponse, get, send } from "./http.ts";

export function listArticles(): ApiResponse {
  return get("/articles", "GET /articles", "article-list");
}

/** Articles by the authors the logged-in user follows, newest first. */
export function getFeed(token: string): ApiResponse {
  return send({
    method: "GET",
    path: "/articles/feed",
    endpoint: "GET /articles/feed",
    group: "article-list",
    token,
  });
}

/** With a token, the article also says whether that user favorited it and follows its author. */
export function getArticle(slug: string, token?: string): ApiResponse {
  return send({
    method: "GET",
    path: `/articles/${slug}`,
    endpoint: "GET /articles/{slug}",
    group: "simple-read",
    ...(token === undefined ? {} : { token }),
  });
}

export function listComments(slug: string): ApiResponse {
  return get(`/articles/${slug}/comments`, "GET /articles/{slug}/comments", "simple-read");
}

export function favoriteArticle(slug: string, token: string): ApiResponse {
  return send({
    method: "POST",
    path: `/articles/${slug}/favorite`,
    endpoint: "POST /articles/{slug}/favorite",
    group: "write",
    token,
  });
}

export function unfavoriteArticle(slug: string, token: string): ApiResponse {
  return send({
    method: "DELETE",
    path: `/articles/${slug}/favorite`,
    endpoint: "DELETE /articles/{slug}/favorite",
    group: "write",
    token,
  });
}
