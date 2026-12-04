import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import "reflect-metadata";

let dir = process.cwd();
for (let i = 0; i < 6; i++) {
  const envPath = resolve(dir, ".env");
  if (existsSync(envPath)) {
    loadDotenv({ path: envPath });
    break;
  }
  dir = resolve(dir, "..");
}
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import { AppModule } from "./app.module";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Behind Railway's proxy and the Next.js rewrite: trust one hop so req.ip is the client.
  app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 1));
  app.use(cookieParser());
  app.setGlobalPrefix("api/v1");
  // PORT is injected by container hosts (Railway, Cloud Run, ...); API_PORT is the local-dev name.
  const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4000);
  await app.listen(port, "0.0.0.0");
  console.log(`api listening on :${port}/api/v1`);
}

void bootstrap();
