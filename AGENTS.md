# Karakeep Project Overview

This document provides context about the Karakeep project for coding agents. `CLAUDE.md` and `GEMINI.md` are symlinks to this file — edit `AGENTS.md`.

## What it is

Karakeep (formerly Hoarder) is a self-hostable "bookmark-everything" app with AI tagging/summarization. Turborepo monorepo, pnpm workspaces.

- **Web:** Next.js (app router), React 19, Tailwind, NextAuth.
- **API:** Hono REST (`packages/api`) wrapping tRPC (`packages/trpc`).
- **DB:** SQLite only (`better-sqlite3`) via Drizzle ORM (`drizzle-orm/sqlite-core`).
- **Search:** Meilisearch (full-text + semantic).
- **Queue:** `liteque` (SQLite-backed job queue).
- **Crawling:** Puppeteer against a headless Chrome instance.
- **Mobile:** Expo / React Native (new architecture).
- **Tooling:** oxfmt (format), oxlint (lint), Vitest (test), Node 24.

## Architecture (the big picture)

Request/business-logic flow:

1. **`packages/trpc/routers/*`** — tRPC procedures. **Most business logic lives here.** Each router has a co-located `*.test.ts`.
2. **`packages/api`** — public REST v1 surface (`/api/v1/...`). Thin: `middlewares/trpcAdapter.ts` invokes the tRPC caller and maps `TRPCError` codes to HTTP status. OpenAPI spec generated from this (`packages/open-api`).
3. **`apps/web`** — Next.js frontend, calls tRPC directly (not through REST). NextAuth with the Drizzle adapter.
4. **`apps/workers`** — long-running background processors, one per job type in `apps/workers/workers/`:
   `crawler` (link fetch + parse, YouTube transcripts), `inference` (LLM tag/summarize, OpenAI or Ollama), `feed` (RSS ingest), `embeddings`, `search` (Meili indexing), `ruleEngine`, `video` (yt-dlp archival), `webhook`, `import`, `backup`, `adminMaintenance`.
   Jobs are enqueued via helpers in `packages/shared/queueing.ts` (these are mocked in tRPC tests — see `packages/trpc/testUtils.ts`).

Cross-cutting:

- **`packages/shared`** — zod types (`types/`), central config parser (`config.ts`), logger, search-query parser, inference client. Imported everywhere.
- **`packages/shared-server`** / **`packages/shared-react`** — server-only and React-only shared code.
- **`packages/db`** — `schema.ts` (single Drizzle schema file), `drizzle/` migrations, `drizzle.ts` exposes `getInMemoryDB()` used by tests.
- **`packages/sdk`** — generated TS client for the REST API. **`apps/cli`** and **`apps/mcp`** consume it.
- **`tooling/*`** — shared base configs (tsconfig, tailwind, oxlint, prettier). **`tools/*`** — `compare-models`, `seed-snapshot` scripts.

## Configuration

All configuration is via environment variables, parsed and validated centrally in **`packages/shared/config.ts`**. User docs: `docs/docs/03-configuration/`. Local `.env` needs at least `DATA_DIR` and `NEXTAUTH_SECRET` (`.env.sample`).

## Local development

Runtime deps (both via Docker): **Meilisearch** on `:7700`, **headless Chrome** on `:9222`.

- **`./start-dev.sh`** — starts Meilisearch + Chrome containers, runs `db:migrate`, then `pnpm web` and `pnpm workers`. Cleans up on Ctrl+C.
- Or run pieces manually:
  - `pnpm web` — Next.js dev server on `:3000` (does not return).
  - `pnpm workers` — background workers (does not return).
  - `pnpm db:migrate` — apply migrations.

## Common commands

Run from repo root (Turborepo fans out to all packages):

- `pnpm typecheck` / `pnpm lint` / `pnpm lint:fix` / `pnpm format` / `pnpm format:fix`
- `pnpm test` — all package test suites.
- `pnpm preflight` — typecheck + lint + format together. `pnpm preflight:fix` — the autofix variant. Run before committing (a Husky pre-commit hook also runs checks).
- `pnpm db:generate --name description_of_change` — generate a migration after editing `packages/db/schema.ts`.
- `pnpm db:studio` — Drizzle Studio.
- To scope any of the above to one package, pass a turbo filter: `pnpm typecheck --filter=@karakeep/web` (prefer this over `pnpm --filter`).

### Running a single test

Vitest is configured per-package; there is no root vitest workspace. `cd` into the package first:

```
cd packages/trpc && pnpm vitest run routers/bookmarks.test.ts
cd packages/trpc && pnpm vitest run -t "creates a bookmark"
```

E2E tests: `cd packages/e2e_tests && pnpm test` (builds first; `pnpm test:no-build` to skip).

## Conventions

- **oxfmt owns import ordering and Tailwind class sorting** (`.oxfmtrc.json`; sorts args to `cn` and `cva`). Don't hand-order imports or classes — run `pnpm format:fix`.
- shadcn/ui components live in **`apps/web/components/ui`**.
- Migrations in `packages/db/drizzle/` are generated, never hand-edited; they're excluded from formatting.
- Some deps are patched (`patches/`, listed in `pnpm-workspace.yaml`) — notably React Native, Expo, `react-tweet`. `react`/`react-dom` versions are pinned workspace-wide for RN compatibility.
- Skills in `.agents/skills`: `dev-env` (run web + workers in a worktree and log in as the seeded user) and `fill-translations` (sync locales from English).
- `pnpm dev:worktree` starts web + workers in a git worktree, avoiding port and DB clashes with other worktrees.

## How to work in this repo

### Keep changes small

- Build the simplest version that solves the problem and is easy to review. If complexity grows, propose cutting scope or corner cases before adding machinery.
- Keep one concern per change. Leave unrelated code, formatting, copy and translations alone; report unrelated bugs separately.
- Fix the cause where it belongs. Remove unused code and dependencies instead of adding workarounds around them.
- Keep the main flow easy to follow. Add helpers, modules, error handling and tracing only when they clarify enough to justify their cost.

### Work with the framework

- Follow the framework's model of the app. If a solution bypasses it, stop and find the intended approach, or propose simplifying the feature.
- Check official documentation, current releases and reported issues before claiming a limitation or patching a dependency.
- Reuse existing helpers and standard components. Supply chain risk is real: add a dependency only when it's widely used and actively maintained, and when it's worth the ongoing cost.

### Protect compatibility and production data

- Keep API changes compatible both ways: old mobile and extension clients call new servers, and new clients call old servers. Explain and verify how the change handles both.
- Design queries for a large multi-tenant SQLite database. Check index use, keep lookups targeted and avoid scans across users or redundant I/O.
- Check permissions against each role's responsibilities and use the least privilege needed.
- Make features requiring extra services opt-in through environment variables, preserving existing behavior by default. Keep mobile feature switches server-controlled.

### Verify the actual behavior

- Run the change; passing typechecks is not enough. For bug fixes, reproduce the failure before and verify the behavior after.
- Match tests to risk. Avoid elaborate mocks or new internal exports for obvious fixes; give new subsystems coverage comparable to existing ones, and exercise core flows with varied scenarios.
- Supply before/after screenshots for every visual change without being asked, in light and dark mode at desktop and phone widths. Inspect them yourself for contrast, spacing, alignment and missing styling on every affected page.
- Exercise affected interactions in the browser, especially after shared component changes, and audit every callsite for behavior changes.
- Verify against the dev environment's seed data (see the `dev-env` skill) rather than creating your own test data.
- Verify mobile changes on iOS and Android, layout changes on tablets, and extension changes in supported browsers.

### Preserve the product's conventions

- Preserve established appearance, interactions and terminology unless a change is requested. Keep shared flows consistent across clients and respect platform conventions, including system gestures.
- Keep UI copy short and plain, and use translation keys. English is the source of truth and the only special locale.
- Add only English strings in feature PRs; other locales follow separately.
