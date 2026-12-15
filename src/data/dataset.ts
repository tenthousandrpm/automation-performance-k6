/**
 * What the tests know about the Dataset. The values must match `dataset/content.py`, which
 * generates it.
 */

/** How many users the Dataset holds. They are numbered from 1, the most popular author. */
export const datasetUsers = 1_000;

/** The password every user in the Dataset logs in with. */
export const datasetPassword = "dataset-password";

/**
 * The email addresses of `count` different users who read and log in, from the least popular
 * upwards: the most popular authors would often open their own articles, and most readers aren't
 * popular authors.
 */
export function readerEmails(count: number): string[] {
  if (count > datasetUsers) {
    throw new Error(
      `${String(count)} users are needed, but the Dataset has ${String(datasetUsers)}.`,
    );
  }
  return Array.from(
    { length: count },
    (_, index) => `user-${String(datasetUsers - index)}@example.com`,
  );
}

/** How many articles the Dataset holds. Writers can add more during a run. */
export const datasetArticles = 10_000;

const popularitySpread = 20;

/**
 * The slug of a random article from the Dataset. Popular articles are picked more often, with the
 * same distribution that their comments and favorites have.
 */
export function pickArticleSlug(): string {
  return `article-${String(pickRank(datasetArticles))}`;
}

/** A random rank from 1, the most popular, to `count`. */
function pickRank(count: number): number {
  const steepness = (count + popularitySpread) / popularitySpread;
  const rank = Math.floor(popularitySpread * (steepness ** Math.random() - 1)) + 1;
  return Math.min(rank, count);
}
