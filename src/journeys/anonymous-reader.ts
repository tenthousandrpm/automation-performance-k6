import { listArticles } from "../clients/articles.ts";
import { listTags } from "../clients/tags.ts";
import { checkResponse } from "./checks.ts";

/** A visitor without an account opens the home page. */
export function anonymousReader(): void {
  checkResponse(
    listArticles(),
    "article list",
    200,
    // The list may only be empty if the Backend has no articles.
    ({ articles, articlesCount }) =>
      Array.isArray(articles) &&
      articles.every(hasSlugAndTitle) &&
      typeof articlesCount === "number" &&
      articles.length > 0 === articlesCount > 0,
  );
  checkResponse(
    listTags(),
    "tags",
    201,
    ({ tags }) => Array.isArray(tags) && tags.every((tag) => typeof tag === "string"),
  );
}

function hasSlugAndTitle(article: unknown): boolean {
  const { slug, title } = (article ?? {}) as Record<string, unknown>;
  return typeof slug === "string" && slug !== "" && typeof title === "string" && title !== "";
}
