import { getArticle, listArticles, listComments } from "../clients/articles.ts";
import { listTags } from "../clients/tags.ts";
import { datasetArticles, pickArticleSlug } from "../data/dataset.ts";
import { checkResponse } from "./checks.ts";

/** A visitor without an account opens the home page, then reads an article and its comments. */
export function anonymousReader(): void {
  checkResponse(
    listArticles(),
    "article list",
    200,
    ({ articles, articlesCount }) =>
      Array.isArray(articles) &&
      articles.length > 0 &&
      articles.every((article) => hasText(article, "slug", "title")) &&
      typeof articlesCount === "number" &&
      articlesCount >= datasetArticles,
  );
  checkResponse(
    listTags(),
    "tags",
    200,
    ({ tags }) =>
      Array.isArray(tags) && tags.length > 0 && tags.every((tag) => typeof tag === "string"),
  );

  // Not taken from the article list: writers would soon fill it with new articles that nobody has
  // commented on or favorited, and reading those is unrealistically cheap.
  const slug = pickArticleSlug();
  checkResponse(
    getArticle(slug),
    "article",
    200,
    ({ article }) => hasText(article, "slug", "title", "body") && article.slug === slug,
  );
  checkResponse(
    listComments(slug),
    "comments",
    200,
    // Unpopular articles may have no comments.
    ({ comments }) =>
      Array.isArray(comments) && comments.every((comment) => hasText(comment, "body")),
  );
}

/** Whether `value` is an object in which every given field is a non-empty string. */
function hasText<Field extends string>(
  value: unknown,
  ...fields: Field[]
): value is Record<Field, string> {
  const object = (value ?? {}) as Record<string, unknown>;
  return fields.every((field) => typeof object[field] === "string" && object[field] !== "");
}
