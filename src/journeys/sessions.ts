import encoding from "k6/encoding";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import type { Scenario } from "k6/options";
import type { ApiResponse } from "../clients/http.ts";
import { getCurrentUser, logIn, logInAll } from "../clients/users.ts";
import { datasetPassword, datasetUsers, userEmail } from "../data/dataset.ts";
import { checkResponse, hasText } from "./checks.ts";

/** A user from the Dataset who is logged in. */
export interface Session {
  username: string;
  email: string;
  token: string;
}

// Logins and renewals add real load to the Backend, so a run shows how many took place.
const logins = new Counter("logins");
const tokenRenewals = new Counter("token_renewals");

// Tokens last 5 minutes. Renewing well before then leaves room for slow responses under load.
const renewWithinSeconds = 120;
// With less time left than this, a renewal might arrive after the token expired, so the user
// logs in again instead.
const logInAgainWithinSeconds = 15;

/**
 * Logs in one user from the Dataset for every k6 virtual user (VU) the test can start, so that the
 * expensive password checks happen before the measured load. Call it from `setup()` and pass its
 * result to `currentSession()`.
 */
export function logInVirtualUsers(): Session[] {
  const count = maxVirtualUsers();
  if (count > datasetUsers) {
    throw new Error(
      `The test can start ${String(count)} VUs, but the Dataset has only ${String(datasetUsers)} users.`,
    );
  }
  // From the last user down: the first users are the most popular authors, so they would often
  // open their own articles, and most readers aren't popular authors.
  const emails = Array.from({ length: count }, (_, index) => userEmail(datasetUsers - index));
  const responses = logInAll(emails.map((email) => ({ email, password: datasetPassword })));
  return responses.map((response, index) => toSession(response, emails[index] ?? ""));
}

// The VU's own session. Each VU keeps its own copy of the module, so this is never shared.
let session: Session | undefined;

/**
 * The logged-in user of the current VU. Each VU always uses the same user, and no other VU uses
 * it, so a Journey can rely on what it changed earlier. The token is renewed before it expires,
 * and the user logs in again if it already has.
 */
export function currentSession(sessions: readonly Session[]): Session {
  session ??= sessions[exec.vu.idInTest - 1];
  if (session === undefined) {
    throw new Error(`No user was logged in for VU ${String(exec.vu.idInTest)}.`);
  }
  const secondsLeft = expiresAt(session.token) - Date.now() / 1000;
  if (secondsLeft < logInAgainWithinSeconds) {
    session = toSession(logIn({ email: session.email, password: datasetPassword }), session.email);
  } else if (secondsLeft < renewWithinSeconds) {
    session = renew(session);
  }
  return session;
}

function toSession(response: ApiResponse, email: string): Session {
  logins.add(1);
  const body = checkResponse(response, "login", 200, ({ user }) =>
    hasText(user, "username", "token"),
  );
  const user = body?.["user"];
  if (!hasText(user, "username", "token")) {
    throw new Error(`${email} could not log in: ${String(response.status)} ${response.body}`);
  }
  return { username: user.username, email, token: user.token };
}

function renew(old: Session): Session {
  tokenRenewals.add(1);
  const response = getCurrentUser(old.token);
  const body = checkResponse(
    response,
    "token renewal",
    200,
    ({ user }) => hasText(user, "username", "token") && user.username === old.username,
  );
  const user = body?.["user"];
  if (!hasText(user, "token")) {
    throw new Error(`${old.email} could not renew its token: ${String(response.status)}`);
  }
  return { ...old, token: user.token };
}

/** When the token expires, in seconds since 1970, as the token itself says. */
function expiresAt(token: string): number {
  const payload = token.split(".")[1] ?? "";
  const { exp } = JSON.parse(encoding.b64decode(payload, "rawurl", "s")) as { exp?: unknown };
  if (typeof exp !== "number") {
    throw new Error("The token doesn't say when it expires.");
  }
  return exp;
}

/**
 * The most VUs the test can run at once. VU numbers never go above it, so it is also how many
 * users must be logged in.
 */
function maxVirtualUsers(): number {
  const scenarios = Object.values(exec.test.options.scenarios ?? {});
  return scenarios.reduce((total, scenario) => total + scenarioVirtualUsers(scenario), 0);
}

function scenarioVirtualUsers(scenario: Scenario): number {
  switch (scenario.executor) {
    case "constant-arrival-rate":
    case "ramping-arrival-rate":
      return Math.max(scenario.preAllocatedVUs, scenario.maxVUs ?? 0);
    case "ramping-vus":
      return Math.max(scenario.startVUs ?? 1, ...scenario.stages.map((stage) => stage.target));
    default:
      return scenario.vus ?? 1;
  }
}
