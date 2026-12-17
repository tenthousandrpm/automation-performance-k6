import type { JudgedGroup } from "../src/targets.ts";
import type { LoginPlan } from "../src/login.ts";
import type { SpikePhase, SpikePlan } from "../src/spike.ts";
import type { JourneyName } from "../src/workload.ts";

/**
 * What a run saves: what was measured, and everything needed to know what it measured. Nothing in
 * it names the machine or its user.
 */
export type SavedResults =
  LoadResults | CapacityResults | LoginResults | SpikeResults | SoakResults;

/** What every saved run records besides its measurements. */
interface RunRecord {
  finishedAt: string;
  setup: Setup;
}

/** What every saved run of the Workload records besides its measurements. */
interface WorkloadRecord extends RunRecord {
  /** Each Journey's share of the Arrival Rate. */
  workload: Record<JourneyName, number>;
}

/** A load test: the Workload at one Arrival Rate. */
export interface LoadResults extends WorkloadRecord, Step {
  test: "load";
}

/**
 * A capacity test: the Workload at a rising Arrival Rate, one Step after another. The Steps that
 * ran are saved in order. The test stops after the first Step that didn't meet every Target, so
 * the planned Steps may not all be there.
 */
export interface CapacityResults extends WorkloadRecord {
  test: "capacity";
  plan: CapacityPlan;
  steps: Step[];
}

/**
 * The login test: logins alone, at a rate that rises in Steps, all in one k6 run. Every planned
 * Step runs and is saved, including those after the first that missed the login Target.
 */
export interface LoginResults extends RunRecord {
  test: "login";
  plan: LoginPlan;
  steps: LoginStep[];
}

/**
 * The spike test: the Workload at Normal Load, a burst at 3 times that, and Normal Load again, all
 * in one k6 run. Each phase is measured on its own Journeys, and each window on the requests of the
 * Journeys that started in it.
 */
export interface SpikeResults extends WorkloadRecord {
  test: "spike";
  plan: SpikePlan;
  phases: Record<SpikePhase, Step>;
  /** Every window of the run, in order. */
  windows: SpikeWindow[];
}

/** A few seconds of the spike test. */
export interface SpikeWindow {
  /** When it starts, in seconds from the start of the load. */
  startSeconds: number;
  phase: SpikePhase;
  /** The judged request groups. A group without requests is missing. */
  groups: Partial<Record<JudgedGroup, GroupResult>>;
}

/**
 * The soak test: a load test that lasts an hour, whose start and end are also measured on their
 * own, and during which the memory of each container is sampled.
 */
export interface SoakResults extends WorkloadRecord, Step {
  test: "soak";
  /** How long the start and the end each last, in seconds. */
  comparedSeconds: number;
  /** The judged request groups during the start and the end. A group without requests is missing. */
  start: Partial<Record<JudgedGroup, GroupResult>>;
  end: Partial<Record<JudgedGroup, GroupResult>>;
  authentication: AuthenticationFailures;
  /** In the order they were taken. */
  memory: MemorySample[];
}

/** What shows that users didn't stay logged in. */
export interface AuthenticationFailures {
  /** Responses with status 401: the Backend refused a token. */
  refused: number;
  /** Logins and token renewals that failed, including logins before the load. */
  failedLogins: number;
  failedRenewals: number;
}

/** The memory each container used at one moment. */
export interface MemorySample {
  /** Seconds from the start of the load. Below 0 while users logged in before it. */
  seconds: number;
  /** Bytes, as `docker stats` counts them. A container that wasn't running is missing. */
  bytes: Partial<Record<MeasuredContainer, number>>;
}

/** The containers whose memory a soak test samples. */
export type MeasuredContainer = "backend" | "db" | "k6";

/** One Step of the login test, measured on its own logins. */
export interface LoginStep {
  /** Logins started per second. */
  loginRate: number;
  durationSeconds: number;
  measured: LoginMeasured;
}

/** What k6 measured during one Step of the login test. */
export interface LoginMeasured {
  /** Logins k6 couldn't start on time. */
  droppedLogins: number;
  /** The VUs k6 had for starting this Step's logins. */
  virtualUsers: number;
  /** How long the slowest 1% of logins took, in seconds, as k6 timed them, checks included. */
  p99Seconds: number;
  /** The logins' requests. Missing if none was measured. */
  login?: GroupResult;
}

/** The Arrival Rates a capacity test's Steps go through, in Journeys per second. */
export interface CapacityPlan {
  firstRate: number;
  increase: number;
  /** No Step goes above it. */
  maximumRate: number;
  stepSeconds: number;
}

/** The Workload at one Arrival Rate, measured on its own. */
export interface Step {
  /** Journeys started per second. */
  arrivalRate: number;
  durationSeconds: number;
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
  /** Gunicorn's workers in the Backend. Missing in results saved before it was recorded. */
  gunicornWorkers?: number;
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
  /**
   * Each Journey's own figures. k6 gives every Journey its own VUs, so one Journey can run out of
   * them while the others have VUs free. Missing in results saved before they were recorded.
   */
  journeyResults?: Record<JourneyName, JourneyResult>;
  /** The judged request groups. A group without requests is missing. */
  groups: Partial<Record<JudgedGroup, GroupResult>>;
}

/** One Journey's figures during the load. */
export interface JourneyResult {
  /** The Journeys of this kind k6 was asked to start per second. */
  arrivalRate: number;
  /** The VUs k6 had for starting them. */
  virtualUsers: number;
  /** Journeys of this kind that k6 couldn't start on time. */
  droppedJourneys: number;
  /** How long the slowest 1% of them took, in seconds. */
  p99Seconds: number;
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
