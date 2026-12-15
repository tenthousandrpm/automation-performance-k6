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

/** What the Backend takes for a new article. */
export interface NewArticle {
  title: string;
  description: string;
  body: string;
  tagList: string[];
}

/** The Backend makes the slug from the title. */
export function createArticle(article: NewArticle, token: string): ApiResponse {
  return send({
    method: "POST",
    path: "/articles",
    endpoint: "POST /articles",
    group: "write",
    token,
    body: { article },
  });
}

/** Changes only the given fields, so the article keeps its slug unless the title changes. */
export function updateArticle(
  slug: string,
  changes: Partial<NewArticle>,
  token: string,
): ApiResponse {
  return send({
    method: "PUT",
    path: `/articles/${slug}`,
    endpoint: "PUT /articles/{slug}",
    group: "write",
    token,
    body: { article: changes },
  });
}

export function addComment(slug: string, body: string, token: string): ApiResponse {
  return send({
    method: "POST",
    path: `/articles/${slug}/comments`,
    endpoint: "POST /articles/{slug}/comments",
    group: "write",
    token,
    body: { comment: { body } },
  });
}
