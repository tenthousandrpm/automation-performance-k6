import exec from "k6/execution";
import { addComment, createArticle, type NewArticle, updateArticle } from "../clients/articles.ts";
import { pickTagNames } from "../data/dataset.ts";
import { checkResponse, hasText } from "./checks.ts";
import { currentSession, type Session } from "./sessions.ts";

/**
 * A visitor with an account publishes an article, edits it and comments on it. Pass it the sessions
 * that `setup()` logged in.
 *
 * It always edits the article it has just published, because only the author may edit one. The
 * edit keeps the title, so the article keeps its slug.
 */
export function writer(sessions: readonly Session[]): void {
  const { username, token } = currentSession(sessions);

  const id = uniqueId();
  const draft = newArticle(id);
  const published = checkResponse(
    createArticle(draft, token),
    "publish",
    201,
    ({ article }) =>
      isWrittenArticle(article) &&
      // The Backend adds a random suffix to a slug that another article already has.
      article.slug.endsWith(id) &&
      article.title === draft.title &&
      article.body === draft.body &&
      article.author.username === username,
  );
  const article = published?.["article"];
  if (!isWrittenArticle(article)) {
    return;
  }
  const { slug } = article;

  const body = `${draft.body} Edited after a reader pointed out a mistake.`;
  checkResponse(
    updateArticle(slug, { body }, token),
    "edit",
    200,
    ({ article: edited }) =>
      isWrittenArticle(edited) &&
      edited.slug === slug &&
      edited.title === draft.title &&
      edited.body === body,
  );

  const comment = "Thanks for reading. Questions are welcome below.";
  checkResponse(addComment(slug, comment, token), "comment", 201, ({ comment: added }) => {
    const author = (added as { author?: unknown } | undefined)?.author;
    return (
      hasText(added, "body") &&
      added.body === comment &&
      hasText(author, "username") &&
      author.username === username
    );
  });
}

/** What the Journey needs from an article it wrote. */
interface WrittenArticle {
  slug: string;
  title: string;
  body: string;
  author: { username: string };
}

function isWrittenArticle(value: unknown): value is WrittenArticle {
  const author = (value as { author?: unknown } | undefined)?.author;
  return hasText(value, "slug", "title", "body") && hasText(author, "username");
}

/**
 * An id that no other iteration, VU or run uses: the iteration's number in this run, and when the
 * run started.
 */
function uniqueId(): string {
  return `${String(exec.scenario.startTime)}-${String(exec.scenario.iterationInTest)}`;
}

/**
 * An article whose title contains `id`, so that no other article has it. The Backend makes the
 * slug from the title, and two VUs publishing the same title at once could both pass its duplicate
 * check, so one of them would fail.
 */
function newArticle(id: string): NewArticle {
  return {
    title: `Notes from a load test ${id}`,
    description: "What a writer learned this week",
    body: `A new article, number ${id}, written during a load test.`,
    tagList: pickTagNames(),
  };
}
