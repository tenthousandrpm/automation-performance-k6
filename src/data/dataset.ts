/**
 * What the tests know about the Dataset. The values must match `dataset/content.py`, which
 * generates it.
 */

/** How many users the Dataset holds. They are numbered from 1, the most popular author. */
export const datasetUsers = 1_000;

/** The password every user in the Dataset logs in with. */
export const datasetPassword = "dataset-password";

/**
 * The email addresses of `count` different users for the Journeys that log in, from the least
 * popular upwards: the most popular authors would often open their own articles, and most visitors
 * aren't popular authors.
 */
export function loggedInUserEmails(count: number): string[] {
  if (count > datasetUsers) {
    throw new Error(
      `${String(count)} users must log in, one per VU, but the Dataset has only ${String(datasetUsers)}.`,
    );
  }
  return Array.from(
    { length: count },
    (_, index) => `user-${String(datasetUsers - index)}@example.com`,
  );
}

/**
 * The email address of any user in the Dataset, each as likely as the others. Only for logging
 * in: two VUs may pick the same user at once, which a login doesn't mind, because it changes
 * nothing that a later request relies on. Journeys keep one user per VU instead.
 */
export function pickUserEmail(): string {
  return `user-${String(1 + Math.floor(Math.random() * datasetUsers))}@example.com`;
}

/** How many articles the Dataset holds. Writers can add more during a run. */
export const datasetArticles = 10_000;

/** How many tags the Dataset holds. */
const datasetTags = 200;

const popularitySpread = 20;

/**
 * The slug of a random article from the Dataset. Popular articles are picked more often, with the
 * same distribution that their comments and favorites have.
 */
export function pickArticleSlug(): string {
  return `article-${String(pickRank(datasetArticles))}`;
}

/**
 * One to three different tags from the Dataset for a new article, popular tags more often. Writers
 * don't make up new tags, so the tag list keeps its size however long a run is.
 */
export function pickTagNames(): string[] {
  const count = 1 + Math.floor(Math.random() * 3);
  const ranks = new Set(Array.from({ length: count }, () => pickRank(datasetTags)));
  return [...ranks].map((rank) => `tag-${String(rank)}`);
}

/** A random rank from 1, the most popular, to `count`. */
function pickRank(count: number): number {
  const steepness = (count + popularitySpread) / popularitySpread;
  const rank = Math.floor(popularitySpread * (steepness ** Math.random() - 1)) + 1;
  return Math.min(rank, count);
}
