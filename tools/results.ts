import type { JudgedGroup } from "../src/targets.ts";
import type { JourneyName } from "../src/workload.ts";

/**
 * What a run saves: what was measured, and everything needed to know what it measured. Nothing in
 * it names the machine or its user.
 */
export interface SavedResults {
  test: "load";
  finishedAt: string;
  /** Journeys started per second. */
  arrivalRate: number;
  durationSeconds: number;
  /** Each Journey's share of the Arrival Rate. */
  workload: Record<JourneyName, number>;
  setup: Setup;
  measured: Measured;
}

/** What a run's results depend on besides the Backend's own code. */
export interface Setup {
  hardware: {
    cpu: string;
    /** Physical cores, or `null` where the machine doesn't say. */
    cores: number | null;
    /** Hardware threads. */
    threads: number;
    memoryGiB: number;
    kernel: string;
  };
  /**
   * The CPUs each container may use, or `null` if it isn't pinned. `monitoring` is there only when
   * monitoring ran, and holds the CPUs its containers share.
   */
  cpuPinning: Record<"backend" | "db" | "k6", string | null> & { monitoring?: string | null };
  /**
   * Whether monitoring ran. It shares no CPUs with the containers above, but k6 sends it its
   * metrics, which is extra work for k6. Missing in results saved before it was recorded.
   */
  monitoring?: boolean;
  versions: Record<string, string>;
  /** The identifier of the Dataset the run started from. */
  dataset: string;
}

/** What k6 measured during the load, not counting `setup()`. */
export interface Measured {
  journeys: number;
  journeysPerSecond: number;
  /** Journeys k6 couldn't start on time. */
  droppedJourneys: number;
  /** The VUs k6 had for starting Journeys. */
  virtualUsers: number;
  /** The most VUs that were busy with a Journey at once. */
  mostBusyVirtualUsers: number;
  /** Every request sent during the load, including logins and token renewals. */
  requests: number;
  requestsPerSecond: number;
  /** Logins during the load, not counting those before it. */
  logins: number;
  tokenRenewals: number;
  /** The judged request groups. A group without requests is missing. */
  groups: Partial<Record<JudgedGroup, GroupResult>>;
}

/** What k6 measured for one request group. */
export interface GroupResult {
  requests: number;
  /** Responses with the wrong status or without their main content. */
  failures: number;
  /** Response times in milliseconds. */
  p95: number;
  p99: number;
}
