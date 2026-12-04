import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { withTenant } from "./tenant-job.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});

/** Placeholder queue proving the tenant guard; real processors (pdf, imports, roll, ...) come later. */
const worker = new Worker(
  "ping",
  async (job) =>
    withTenant(async (data: { tenantId: string }) => ({ pong: data.tenantId }))(job.data),
  { connection },
);

worker.on("ready", () => console.log("worker ready (queue: ping)"));
worker.on("failed", (job, err) => console.error(`job ${job?.id} failed: ${err.message}`));

const shutdown = async () => {
  await worker.close();
  await connection.quit();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
