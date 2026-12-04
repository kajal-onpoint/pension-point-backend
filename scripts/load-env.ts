/** Load repo-root `.env` when running scripts via tsx (Node does not load it automatically). */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";

const root = resolve(import.meta.dirname, "..");
const envPath = resolve(root, ".env");
if (existsSync(envPath)) config({ path: envPath });