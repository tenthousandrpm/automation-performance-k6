/**
 * Requests are judged per group, so that slow article lists aren't hidden by fast, simple reads.
 * - `article-list`: article lists and the feed
 * - `simple-read`: a single article, comments, tags or a profile
 * - `write`: anything that changes data, such as publishing an article or following an author
 * - `login`: logging in, which is slow on purpose because it hashes the password
 * - `token-renewal`: getting a fresh token through the current user. Kept apart from the reads,
 *   because a run renews tokens only now and then, whatever its load
 *
 * Pure TypeScript without k6 imports, so that the verdict logic can use it in Node.
 */
export type RequestGroup = "article-list" | "simple-read" | "write" | "login" | "token-renewal";
