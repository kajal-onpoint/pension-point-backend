# @pp/shared in split repositories

This package is the **API contract** (Zod schemas, permissions, enums) shared with the web app.

- **Source of truth:** `pension-point-backend` → `packages/shared`
- **Web repo:** copy or pin the same version when releasing

Long term: publish as a private npm package and depend on a version range in both repos.
