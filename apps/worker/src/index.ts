import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env") });

import { JOBS, summarize, type JobName } from "./jobs";

/**
 * Background jobs: send due emails, generate sequence steps, sync replies, housekeeping.
 * With REDIS_URL (the Docker setup) jobs run on BullMQ. Without it (e.g. a laptop with
 * no Redis) the same jobs run on a timer in this process. Run one worker in timer mode.
 */
const names = Object.keys(JOBS) as JobName[];
const log = (name: string, r: unknown) => {
  const s = summarize(name, r);
  if (s) console.log(new Date().toISOString(), s);
};

// catch deals up once at start, then hourly
void JOBS["deal-stages"].run().then((r) => log("deal-stages", r)).catch((e) => console.error("deal-stages failed", e));

if (process.env.REDIS_URL) {
  const { Queue, Worker } = await import("bullmq");
  const { default: IORedis } = await import("ioredis");
  const connection = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue("crm", { connection });
  for (const name of names) await queue.upsertJobScheduler(name, { every: JOBS[name].every }, { name, opts: { removeOnComplete: 100, removeOnFail: 500 } });
  new Worker(
    "crm",
    async (job) => {
      const def = JOBS[job.name as JobName];
      if (!def) throw new Error(`Unknown job ${job.name}`);
      const r = await def.run();
      log(job.name, r);
      return r;
    },
    { connection, concurrency: 1 },
  ).on("failed", (job, err) => console.error(`job ${job?.name} failed`, err));
  console.log(`Worker running on BullMQ: ${names.join(", ")}`);
} else {
  const running = new Set<string>();
  const tick = async (name: JobName) => {
    if (running.has(name)) return;
    running.add(name);
    try {
      log(name, await JOBS[name].run());
    } catch (e) {
      console.error(`job ${name} failed`, e);
    } finally {
      running.delete(name);
    }
  };
  for (const name of names) {
    setTimeout(() => void tick(name), 2_000);
    setInterval(() => void tick(name), JOBS[name].every);
  }
  console.log(`Worker running on a timer (no REDIS_URL): ${names.join(", ")}`);
}
