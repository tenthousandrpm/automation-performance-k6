import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MeasuredContainer } from "./results.ts";

const run = promisify(execFile);
/** The containers whose memory a soak test samples, in the order reports show them. */
export const measuredContainers: readonly MeasuredContainer[] = ["backend", "db", "k6"];

/** One sample of the memory each container used, at a moment in milliseconds since 1970. */
export interface TimedMemory {
  at: number;
  bytes: Partial<Record<MeasuredContainer, number>>;
}

/**
 * Samples the memory of the Backend's, PostgreSQL's and k6's containers every `intervalSeconds`,
 * from now until `stop()`, which returns the samples. A sample that fails is left out, so that the
 * run itself carries on: `docker stats` is only asked between them.
 */
export function sampleMemory(intervalSeconds: number): { stop: () => Promise<TimedMemory[]> } {
  const samples: TimedMemory[] = [];
  let pending: Promise<void> = Promise.resolve();
  const takeSample = () => {
    pending = pending.then(async () => {
      try {
        samples.push(await memoryNow());
      } catch (error) {
        console.error(`Couldn't sample the containers' memory: ${String(error)}`);
      }
    });
  };
  takeSample();
  const timer = setInterval(takeSample, intervalSeconds * 1000);
  return {
    stop: async () => {
      clearInterval(timer);
      takeSample();
      await pending;
      return samples;
    },
  };
}

/** The memory each container of this Compose project uses now, as `docker stats` counts it. */
async function memoryNow(): Promise<TimedMemory> {
  const at = Date.now();
  const { stdout: config } = await run("docker", ["compose", "config", "--format", "json"]);
  const project = (JSON.parse(config) as { name: string }).name;
  // Includes k6's container, which `docker compose run` starts for one test.
  const { stdout: listed } = await run("docker", [
    ...["ps", "--filter", `label=com.docker.compose.project=${project}`],
    ...["--format", '{{.ID}}\t{{.Label "com.docker.compose.service"}}'],
  ]);
  const services = new Map(
    listed
      .trim()
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((fields): fields is [string, MeasuredContainer] =>
        measuredContainers.includes(fields[1] as MeasuredContainer),
      ),
  );
  if (services.size === 0) {
    return { at, bytes: {} };
  }
  const { stdout: stats } = await run("docker", [
    ...["stats", "--no-stream", "--format", "{{.ID}}\t{{.MemUsage}}"],
    ...services.keys(),
  ]);
  const bytes: TimedMemory["bytes"] = {};
  for (const line of stats.trim().split("\n")) {
    const [id = "", usage = ""] = line.split("\t");
    const service = services.get(id);
    if (service !== undefined) {
      // A run's k6 container is the only one, so a second can't overwrite it.
      bytes[service] = parseBytes(usage.split("/")[0]?.trim() ?? "");
    }
  }
  return { at, bytes };
}

const units: Record<string, number> = {
  B: 1,
  KiB: 2 ** 10,
  MiB: 2 ** 20,
  GiB: 2 ** 30,
  kB: 1e3,
  MB: 1e6,
  GB: 1e9,
};

/** Bytes in an amount such as `203.5MiB`, as `docker stats` writes it. */
export function parseBytes(amount: string): number {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(amount);
  const unit = units[match?.[2] ?? ""];
  if (match === null || unit === undefined) {
    throw new Error(`"${amount}" isn't an amount of memory.`);
  }
  return Math.round(Number(match[1]) * unit);
}
