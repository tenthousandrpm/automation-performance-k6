import { favoriteArticle, getArticle, getFeed, unfavoriteArticle } from "../clients/articles.ts";
import { followProfile, unfollowProfile } from "../clients/profiles.ts";
import { pickArticleSlug } from "../data/dataset.ts";
import { checkResponse, hasText } from "./checks.ts";
import { currentSession, type Session } from "./sessions.ts";

/** What the Journey needs from an article read by a logged-in user. */
interface ArticleState {
  slug: string;
  favorited: boolean;
  author: { username: string; following: boolean };
}

/**
 * A visitor with an account reads their feed, then opens an article, favorites it and follows its
 * author. Pass it the sessions that `setup()` logged in.
 *
 * Favoriting or following twice is a known Backend Bug, so the Journey does the opposite when the
 * article is already favorited or the author already followed. It never follows its own user.
 */
export function loggedInReader(sessions: readonly Session[]): void {
  const { username, token } = currentSession(sessions);
  checkResponse(
    getFeed(token),
    "feed",
    200,
    ({ articles, articlesCount }) =>
      Array.isArray(articles) &&
      articles.length > 0 &&
      articles.every((article) => hasText(article, "slug", "title")) &&
      typeof articlesCount === "number",
  );

  // Not taken from the feed: everyone in it is already followed, so the Journey would only ever
  // unfollow, and feeds would empty over a long run.
  const slug = pickArticleSlug();
  const opened = checkResponse(
    getArticle(slug, token),
    "article",
    200,
    ({ article }) => hasText(article, "body") && isArticleState(article) && article.slug === slug,
  );
  const article = opened?.["article"];
  if (!isArticleState(article)) {
    return;
  }

  checkResponse(
    article.favorited ? unfavoriteArticle(slug, token) : favoriteArticle(slug, token),
    article.favorited ? "unfavorite" : "favorite",
    200,
    ({ article: changed }) =>
      isArticleState(changed) && changed.slug === slug && changed.favorited === !article.favorited,
  );

  const { author } = article;
  if (author.username === username) {
    return;
  }
  checkResponse(
    author.following
      ? unfollowProfile(author.username, token)
      : followProfile(author.username, token),
    author.following ? "unfollow" : "follow",
    200,
    ({ profile }) =>
      hasText(profile, "username") &&
      profile.username === author.username &&
      (profile as Record<string, unknown>)["following"] === !author.following,
  );
}

function isArticleState(value: unknown): value is ArticleState {
  if (!hasText(value, "slug")) {
    return false;
  }
  const { favorited, author } = value as Record<string, unknown>;
  return (
    typeof favorited === "boolean" &&
    hasText(author, "username") &&
    typeof (author as Record<string, unknown>)["following"] === "boolean"
  );
}
