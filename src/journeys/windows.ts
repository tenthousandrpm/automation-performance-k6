import exec from "k6/execution";
import { logInVirtualUsers, type Session } from "./sessions.ts";

/** What `setup()` passes to the Journeys of a test that judges its requests by when they started. */
export interface TimedLoad {
  sessions: Session[];
  /** When the load started, in milliseconds since 1970: just after `setup()`. */
  loadStartedAt: number;
}

/** Logs users in, as `logInVirtualUsers()` does, and notes when the load starts after it. */
export function logInAndStartLoad(): TimedLoad {
  const sessions = logInVirtualUsers();
  return { sessions, loadStartedAt: Date.now() };
}

/**
 * `journey`, with its requests tagged `window` with the part of the run it started in, as
 * `windowAt` names it from the seconds since the load started. The tag stays with the Journey's
 * later requests, so that one slow Journey is counted where it started.
 */
export function inWindows(
  journey: (sessions: readonly Session[]) => void,
  windowAt: (seconds: number) => string,
): (load: TimedLoad) => void {
  return ({ sessions, loadStartedAt }) => {
    exec.vu.metrics.tags["window"] = windowAt((Date.now() - loadStartedAt) / 1000);
    journey(sessions);
  };
}
