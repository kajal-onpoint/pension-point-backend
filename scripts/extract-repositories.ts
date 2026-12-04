/**
 * Builds standalone backend and frontend repository layouts next to the monorepo.
 * See docs/ops/repository-split.md.
 *
 *   pnpm split:repos
 *   pnpm split:repos -- --out E:\Onpoint
 *   pnpm split:repos -- --dry-run
 */
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "dist",
  ".turbo",
  "coverage",
  ".git",
]);

function shouldSkip(src: string): boolean {
  const parts = src.split(/[/\\]/);
  return parts.some((p) => SKIP_DIRS.has(p));
}

async function copyTree(from: string, to: string, dryRun: boolean): Promise<void> {
  if (dryRun) {
    console.log(`  copy ${from} → ${to}`);
    return;
  }
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, {
    recursive: true,
    filter: (src) => !shouldSkip(src),
  });
}

function parseArgs(): { outDir: string; dryRun: boolean } {
  const argv = process.argv.slice(2);
  let outDir = resolve(repoRoot, "..");
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) {
      outDir = resolve(argv[++i]!);
    } else if (argv[i] === "--dry-run") {
      dryRun = true;
    }
  }
  return { outDir, dryRun };
}

const BACKEND_ROOT_FILES = [
  ".nvmrc",
  "tsconfig.base.json",
  "eslint.config.mjs",
  ".prettierrc.json",
  ".prettierignore",
  ".gitignore",
  "docker-compose.yml",
] as const;

const FRONTEND_ROOT_FILES = [
  ".nvmrc",
  "tsconfig.base.json",
  "eslint.config.mjs",
  ".prettierrc.json",
  ".prettierignore",
  ".gitignore",
] as const;

const BACKEND_BACKEND_PATHS = [
  "apps/api",
  "apps/worker",
  "packages/shared",
  "packages/rules-engine",
  "packages/workflow-engine",
  "packages/doc-templates",
  "db",
  "seed",
  "scripts",
  "infra",
  "docs",
] as const;

const FRONTEND_PATHS = ["apps/web", "packages/ui", "packages/shared", "e2e", "playwright.config.ts"] as const;

const BACKEND_PACKAGE_JSON = {
  name: "pension-point-backend",
  private: true,
  type: "module",
  packageManager: "pnpm@10.28.0",
  engines: { node: ">=22" },
  scripts: {
    dev: "dotenv -e .env -- turbo run dev --filter=@pp/api --filter=@pp/worker",
    "dev:api": "dotenv -e .env -- pnpm --filter @pp/api dev",
    "dev:worker": "dotenv -e .env -- pnpm --filter @pp/worker dev",
    build: "turbo run build",
    lint: "eslint . --max-warnings=0",
    "format:check": "prettier --check .",
    typecheck: "turbo run typecheck",
    test: "turbo run test",
    "db:setup": "tsx scripts/setup-local-db.ts",
    "db:migrate": "tsx scripts/db-migrate.ts",
    "db:seed": "tsx scripts/db-seed.ts",
    "db:roles": "tsx scripts/db-roles.ts",
    "platform:user": "tsx scripts/platform-user.ts",
  },
  devDependencies: {
    "@eslint/js": "9.39.5",
    "@node-rs/argon2": "2.2.2",
    "@types/node": "22.20.7",
    "@types/pg": "8.23.1",
    dotenv: "16.6.1",
    "dotenv-cli": "8.0.0",
    eslint: "9.39.5",
    globals: "16.5.0",
    pg: "8.23.1",
    prettier: "3.10.1",
    tsx: "4.23.15",
    turbo: "2.11.13",
    typescript: "5.9.3",
    "typescript-eslint": "8.74.0",
    vitest: "3.2.7",
  },
};

const FRONTEND_PACKAGE_JSON = {
  name: "pension-point-frontend",
  private: true,
  type: "module",
  packageManager: "pnpm@10.28.0",
  engines: { node: ">=22" },
  scripts: {
    dev: "dotenv -e .env -- turbo run dev --filter=@pp/web",
    build: "turbo run build",
    lint: "eslint . --max-warnings=0",
    "format:check": "prettier --check .",
    typecheck: "turbo run typecheck",
    test: "turbo run test",
    "test:e2e": "playwright test",
  },
  devDependencies: {
    "@eslint/js": "9.39.5",
    "@playwright/test": "1.63.0",
    "@types/node": "22.20.7",
    dotenv: "16.6.1",
    "dotenv-cli": "8.0.0",
    eslint: "9.39.5",
    globals: "16.5.0",
    prettier: "3.10.1",
    turbo: "2.11.13",
    typescript: "5.9.3",
    "typescript-eslint": "8.74.0",
    vitest: "3.2.7",
  },
};

const BACKEND_WORKSPACE = `packages:
  - "apps/*"
  - "packages/*"
`;

const FRONTEND_WORKSPACE = `packages:
  - "apps/*"
  - "packages/*"
`;

const BACKEND_TURBO = {
  $schema: "https://turbo.build/schema.json",
  tasks: {
    build: { dependsOn: ["^build"], outputs: ["dist/**"] },
    typecheck: { dependsOn: ["^build"] },
    test: {
      dependsOn: ["^build"],
      passThroughEnv: ["CI", "TEST_DATABASE_URL", "TEST_APP_DATABASE_URL"],
    },
    dev: {
      dependsOn: ["^build"],
      cache: false,
      persistent: true,
      passThroughEnv: [
        "APP_DATABASE_URL",
        "DATABASE_URL",
        "REDIS_URL",
        "API_PORT",
        "TENANT_BASE_DOMAINS",
        "AUTH_COOKIE_SECURE",
        "AUTH_MFA_DISABLED",
        "AUTH_JWT_SECRET",
        "AUTH_MFA_KEY",
        "NODE_ENV",
      ],
    },
  },
};

const FRONTEND_TURBO = {
  $schema: "https://turbo.build/schema.json",
  tasks: {
    build: { dependsOn: ["^build"], outputs: [".next/**", "!.next/cache/**"], env: ["API_ORIGIN"] },
    typecheck: { dependsOn: ["^build"] },
    test: { dependsOn: ["^build"] },
    dev: {
      dependsOn: ["^build"],
      cache: false,
      persistent: true,
      passThroughEnv: ["API_ORIGIN", "TENANT_BASE_DOMAINS"],
    },
  },
};

const BACKEND_ENV_EXAMPLE = `# pension-point-backend — local only. Never commit secrets.
DATABASE_URL=postgres://app_owner:app_owner_dev@localhost:5432/pension_point
APP_DATABASE_URL=postgres://app_user:app_user_dev@localhost:5432/pension_point
REDIS_URL=redis://localhost:6379
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=pension-point
SMTP_HOST=localhost
SMTP_PORT=1025
API_PORT=4000
TENANT_BASE_DOMAINS=pensionpoint.in,localhost
AUTH_COOKIE_SECURE=false
AUTH_MFA_DISABLED=true
SEED_DEV_PASSWORD=
# POSTGRES_SUPERUSER_URL=postgres://postgres:PASSWORD@localhost:5432/postgres
`;

const FRONTEND_ENV_EXAMPLE = `# pension-point-frontend — local only.
# NestJS base URL (no /api/v1 suffix). Production: your deployed API host.
API_ORIGIN=http://localhost:4000
TENANT_BASE_DOMAINS=pensionpoint.in,localhost
`;

const BACKEND_README = `# Pension Point — API (backend)

NestJS API, worker, database migrations, seed data, and **canonical** \`packages/shared\`.

## Setup

\`\`\`bash
corepack enable
pnpm install
cp .env.example .env
# Windows local Postgres: pnpm db:setup
pnpm db:migrate && pnpm db:seed
docker compose up -d   # optional: Redis, MinIO, Mailpit
pnpm dev               # API :4000, worker
\`\`\`

## Docs

- Split guide: \`docs/ops/repository-split.md\` (in this tree if copied from monorepo)
- Architecture: \`docs/07-architecture.md\`

Pair with **pension-point-frontend**; set frontend \`API_ORIGIN\` to this backend.
`;

const FRONTEND_README = `# Pension Point — Web (frontend)

Next.js staff/platform UI. Talks to the API via same-origin \`/api/v1\` rewrites.

## Setup

\`\`\`bash
corepack enable
pnpm install
cp .env.example .env   # API_ORIGIN=http://localhost:4000
pnpm dev               # :3000
\`\`\`

Run **pension-point-backend** on port 4000 first.

## Shared types

\`packages/shared\` is a copy from the backend repo. When API contracts change, sync from **pension-point-backend/packages/shared** before release.

## Docs

- Split guide: see API repo \`docs/ops/repository-split.md\`
- UX: \`docs/11-ux-guidelines.md\` (if present in monorepo docs copy)
`;

const BACKEND_CI = `name: API CI
on:
  pull_request:
  push:
    branches: [main]
jobs:
  check:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_DB: pension_point
          POSTGRES_USER: app_owner
          POSTGRES_PASSWORD: app_owner_ci
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U app_owner -d pension_point"
          --health-interval 5s --health-timeout 3s --health-retries 10
    env:
      DATABASE_URL: postgres://app_owner:app_owner_ci@localhost:5432/pension_point
      APP_DB_PASSWORD: app_user_ci_password_0123456789abcdef
      TEST_DATABASE_URL: postgres://app_owner:app_owner_ci@localhost:5432/pension_point
      TEST_APP_DATABASE_URL: postgres://app_user:app_user_ci_password_0123456789abcdef@localhost:5432/pension_point
      APP_DATABASE_URL: postgres://app_user:app_user_ci_password_0123456789abcdef@localhost:5432/pension_point
      SEED_DEV_PASSWORD: Ci-Synthetic-Only-2026!
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm format:check
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm db:roles && pnpm db:migrate && pnpm db:seed && pnpm db:roles --check
      - run: pnpm test
      - run: pnpm build
`;

const FRONTEND_CI = `name: Web CI
on:
  pull_request:
  push:
    branches: [main]
jobs:
  check:
    runs-on: ubuntu-latest
    env:
      API_ORIGIN: http://127.0.0.1:9   # build-time only; no API in this job
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm format:check
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test
      - run: pnpm build
`;

const SHARED_SPLIT_NOTE = `# @pp/shared in split repositories

This package is the **API contract** (Zod schemas, permissions, enums) shared with the web app.

- **Source of truth:** \`pension-point-backend\` → \`packages/shared\`
- **Web repo:** copy or pin the same version when releasing

Long term: publish as a private npm package and depend on a version range in both repos.
`;

async function writeJson(path: string, data: unknown, dryRun: boolean): Promise<void> {
  const body = `${JSON.stringify(data, null, 2)}\n`;
  if (dryRun) {
    console.log(`  write ${path}`);
    return;
  }
  await writeFile(path, body, "utf8");
}

async function writeText(path: string, body: string, dryRun: boolean): Promise<void> {
  if (dryRun) {
    console.log(`  write ${path}`);
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, "utf8");
}

async function buildBackend(target: string, dryRun: boolean): Promise<void> {
  console.log(`\nBackend → ${target}`);
  if (!dryRun) await rm(target, { recursive: true, force: true });
  if (!dryRun) await mkdir(target, { recursive: true });

  for (const rel of BACKEND_ROOT_FILES) {
    await copyTree(join(repoRoot, rel), join(target, rel), dryRun);
  }
  for (const rel of BACKEND_BACKEND_PATHS) {
    await copyTree(join(repoRoot, rel), join(target, rel), dryRun);
  }

  await writeJson(join(target, "package.json"), BACKEND_PACKAGE_JSON, dryRun);
  await writeText(join(target, "pnpm-workspace.yaml"), BACKEND_WORKSPACE, dryRun);
  await writeJson(join(target, "turbo.json"), BACKEND_TURBO, dryRun);
  await writeText(join(target, ".env.example"), BACKEND_ENV_EXAMPLE, dryRun);
  await writeText(join(target, "README.md"), BACKEND_README, dryRun);
  await writeText(join(target, "packages/shared/SPLIT.md"), SHARED_SPLIT_NOTE, dryRun);
  await writeText(join(target, ".github/workflows/ci.yml"), BACKEND_CI, dryRun);

  const backendTsconfig = {
    extends: "./tsconfig.base.json",
    compilerOptions: { noEmit: true, types: ["node"] },
    include: ["scripts/**/*.ts"],
  };
  await writeJson(join(target, "tsconfig.json"), backendTsconfig, dryRun);
}

async function buildFrontend(target: string, dryRun: boolean): Promise<void> {
  console.log(`\nFrontend → ${target}`);
  if (!dryRun) await rm(target, { recursive: true, force: true });
  if (!dryRun) await mkdir(target, { recursive: true });

  for (const rel of FRONTEND_ROOT_FILES) {
    await copyTree(join(repoRoot, rel), join(target, rel), dryRun);
  }
  for (const rel of FRONTEND_PATHS) {
    await copyTree(join(repoRoot, rel), join(target, rel), dryRun);
  }

  await writeJson(join(target, "package.json"), FRONTEND_PACKAGE_JSON, dryRun);
  await writeText(join(target, "pnpm-workspace.yaml"), FRONTEND_WORKSPACE, dryRun);
  await writeJson(join(target, "turbo.json"), FRONTEND_TURBO, dryRun);
  await writeText(join(target, ".env.example"), FRONTEND_ENV_EXAMPLE, dryRun);
  await writeText(join(target, "README.md"), FRONTEND_README, dryRun);
  await writeText(join(target, "packages/shared/SPLIT.md"), SHARED_SPLIT_NOTE, dryRun);
  await writeText(join(target, ".github/workflows/ci.yml"), FRONTEND_CI, dryRun);

  const frontendTsconfig = {
    extends: "./tsconfig.base.json",
    compilerOptions: { noEmit: true, types: ["node"] },
    include: ["e2e/**/*.ts", "playwright.config.ts"],
  };
  await writeJson(join(target, "tsconfig.json"), frontendTsconfig, dryRun);
}

const { outDir, dryRun } = parseArgs();
const apiDir = join(outDir, "pension-point-backend");
const webDir = join(outDir, "pension-point-frontend");

console.log(dryRun ? "Dry run — no files written." : "Extracting repositories…");
console.log(`Output parent: ${outDir}`);

await buildBackend(apiDir, dryRun);
await buildFrontend(webDir, dryRun);

console.log("\nDone.");
if (!dryRun) {
  console.log(`  Backend:  ${apiDir}`);
  console.log(`  Frontend: ${webDir}`);
  console.log("\nNext: cd into each folder, pnpm install, git init, push to separate remotes.");
  console.log("See docs/ops/repository-split.md");
}