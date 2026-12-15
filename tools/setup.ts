import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import type { Setup } from "./results.ts";

type Container = keyof Setup["cpuPinning"];
const containers: readonly Container[] = ["backend", "db", "k6"];
/** The monitoring containers, which share their CPUs with each other and with the system. */
const monitoringServices = ["prometheus", "grafana", "cadvisor"] as const;
type Owner = Container | "monitoring";

/**
 * Everything about the machine and the versions that a run's results depend on. Nothing in it
 * names the machine or its user.
 */
export function collectSetup(dataset: string): Setup {
  const config = composeConfig();
  return {
    hardware: {
      cpu: os.cpus()[0]?.model.trim() ?? "unknown",
      cores: physicalCores(),
      threads: os.cpus().length,
      memoryGiB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
      kernel: os.release(),
    },
    cpuPinning: cpuPinning(config),
    monitoring: monitoringIsRunning(),
    versions: {
      repository: run("git", ["describe", "--always", "--dirty", "--abbrev=12"]),
      backend: run("git", ["-C", "backend", "rev-parse", "--short=12", "HEAD"]),
      k6: config.services.k6?.image ?? "unknown",
      postgres: config.services.db?.image ?? "unknown",
      docker: run("docker", ["version", "--format", "{{.Server.Version}}"]),
    },
    dataset,
  };
}

/**
 * Why the configured CPU pinning can't be used, if it can't: a CPU that doesn't exist, a core
 * whose hardware threads are split between containers or only partly given to one, or a CPU given
 * to two containers. A container without CPUs isn't pinned, which is always allowed.
 */
export function cpuPinningProblems(): string[] {
  const config = composeConfig();
  const pinning: Record<Owner, string | null> = {
    ...cpuPinning(config),
    monitoring: monitoringCpus(config),
  };
  const owners = new Map<number, Owner>();
  const problems: string[] = [];
  for (const container of [...containers, "monitoring"] as const) {
    const cpus = parseCpuList(pinning[container] ?? "");
    for (const cpu of cpus) {
      const owner = owners.get(cpu);
      if (owner !== undefined) {
        problems.push(`CPU ${String(cpu)} is given to both ${owner} and ${container}.`);
      }
      owners.set(cpu, container);
      const siblings = hardwareThreadsOfCore(cpu);
      if (siblings === undefined) {
        problems.push(`${container}: CPU ${String(cpu)} doesn't exist on this machine.`);
        continue;
      }
      const missing = siblings.filter((sibling) => !cpus.includes(sibling));
      if (missing.length > 0) {
        problems.push(
          `${container}: CPU ${String(cpu)} shares its core with CPU ${missing.join(", ")}, which must go to the same container.`,
        );
      }
    }
  }
  return problems;
}

interface ComposeConfig {
  services: Partial<
    Record<Container | (typeof monitoringServices)[number], { image?: string; cpuset?: string }>
  >;
}

/** The Compose setup as Docker Compose resolves it, with `.env` and environment variables. */
function composeConfig(): ComposeConfig {
  return JSON.parse(
    run("docker", [
      "compose",
      "--profile",
      "k6",
      "--profile",
      "monitoring",
      "config",
      "--format",
      "json",
    ]),
  ) as ComposeConfig;
}

/** The CPUs of the monitoring containers, or `null` if they aren't pinned. */
function monitoringCpus(config: ComposeConfig): string | null {
  const cpus = new Set(
    monitoringServices.flatMap((service) => parseCpuList(config.services[service]?.cpuset ?? "")),
  );
  return cpus.size === 0 ? null : [...cpus].join(",");
}

/** Whether Prometheus is running, so that k6 sends it its metrics. */
function monitoringIsRunning(): boolean {
  return (
    run("docker", [
      "compose",
      "--profile",
      "monitoring",
      "ps",
      "--quiet",
      "--status",
      "running",
      "prometheus",
    ]) !== ""
  );
}

function cpuPinning(config: ComposeConfig): Setup["cpuPinning"] {
  const pinned = (container: Container) => {
    const cpuset = config.services[container]?.cpuset ?? "";
    return cpuset === "" ? null : cpuset;
  };
  return { backend: pinned("backend"), db: pinned("db"), k6: pinned("k6") };
}

/** The CPUs in a list such as `1,2,9-10`. */
function parseCpuList(list: string): number[] {
  return list
    .split(",")
    .filter((part) => part.trim() !== "")
    .flatMap((part) => {
      const [first = "", last = first] = part.split("-");
      const from = Number(first);
      const to = Number(last);
      return Array.from({ length: to - from + 1 }, (_, index) => from + index);
    });
}

/** All hardware threads of the core that `cpu` belongs to, or `undefined` if there is no such CPU. */
function hardwareThreadsOfCore(cpu: number): number[] | undefined {
  const path = `/sys/devices/system/cpu/cpu${String(cpu)}/topology/thread_siblings_list`;
  return existsSync(path) ? parseCpuList(readFileSync(path, "utf8").trim()) : undefined;
}

/** How many physical cores the machine has, or `null` where Linux's CPU topology isn't available. */
function physicalCores(): number | null {
  const cores = new Set<string>();
  for (let cpu = 0; cpu < os.cpus().length; cpu++) {
    const threads = hardwareThreadsOfCore(cpu);
    if (threads === undefined) {
      return null;
    }
    cores.add(threads.join(","));
  }
  return cores.size;
}

/**
 * The database queries that took the most time since the Dataset was last restored, from
 * PostgreSQL's `pg_stat_statements`, as a table to read or as CSV.
 */
export function topQueries(format: "aligned" | "csv"): string {
  return execFileSync(
    "docker",
    [
      ...["compose", "exec", "-T", "db", "psql", "--username", "postgres", "--dbname", "postgres"],
      ...["--quiet", "--no-psqlrc", "--set", "ON_ERROR_STOP=1"],
      ...(format === "csv" ? ["--csv"] : []),
    ],
    {
      encoding: "utf8",
      input: readFileSync("docker/db/top-queries.sql", "utf8"),
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}
