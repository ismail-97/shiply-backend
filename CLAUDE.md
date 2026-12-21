@AGENTS.md
@docs/DOMAIN.md

# Project rules (Shiply backend)

Multi-tenant freight/shipment SaaS. NestJS (ESM), Sequelize, Postgres 17 with Row-Level Security, pnpm, Vitest.

## Workflow
- Do not commit or push unless asked. Never commit `.env`.
- Before calling work done run: `pnpm typecheck`, `pnpm lint`, and only the tests related to the change (see "Which tests to run").
- Prefer first-party `@nestjs/*` packages over new libraries. Ask before adding a dependency.
- Only stop processes you started. Port 5432 belongs to a native Postgres; Docker Postgres uses 5433.

## File structure (one folder per concern, per feature)
```
src/modules/<feature>/
  <feature>.module.ts
  controllers/   services/   schemas/ (Zod)   types/   interfaces/   constants/   guards|providers/ (if needed)
```
- Models live only in `src/database/models/`, migrations only in `src/database/migrations/`.
- Cross-feature helpers go in `src/common/`; only `common/`, `config/`, `database/` and the app files sit outside `modules/`. Never import another feature's internals; export through its module.
- Existing `src/modules/auth` is flat; leave it unless asked to restructure.
- Relative imports end in `.js`. One class per file, file names kebab-case.

## Database
- Before adding an index, review the existing ones on that table (all migrations, including primary key and unique constraints). Reuse one if it already covers the query, e.g. as its leftmost columns.
- Add an index only when a query needs it and none covers it: foreign keys, filter/sort columns, composite with `tenant_id` first. Add unique indexes for business rules.
- Every tenant table: `tenant_id uuid not null`, RLS enabled and forced, policy, grants to `shiply_app`, all in the same migration.
- All tenant data access goes through `TenantDb.run`. Never query tenant tables outside a tenant context.
- Never edit an applied migration; add a new one. Use raw SQL for anything security-related, hybrid `.js` (QueryInterface) otherwise. Follow `_template.js.example`.
- `uuid` ids, `timestamptz` (UTC) timestamps, snake_case columns. Money is integer minor units plus a currency code, never floats.
- Wrap multi-write operations in a transaction. Use `returning: false` on inserts into tables whose SELECT policy may hide the row.
- Select only needed columns.
- Avoid N+1 queries: never query inside a loop or per row. Use `include`, a join, or one `IN (...)` query and map the results; use bulk operations for multi-row writes.

## API
- Every list endpoint is paginated: `limit` (default 20, max 100) plus `page`/`cursor`, a stable `ORDER BY` with a unique tiebreaker, and a total or `hasMore`. No unbounded `findAll`.
- Validate every input with Zod via `@Body({ schema })` / `@Param`/`@Query`.
- Errors carry a machine `code` (see `src/common/api-error.ts`); the frontend translates them. No user-facing prose in the API.
- Roles gate access; money and profit fields are stripped for roles that may not see them.
- Audit-log security-relevant and status changes.

## Shared building blocks
- Lists: `listQuerySchema([...sortKeys])` for the query string and `paginate()` / `searchWhere()` from `src/common/pagination`. Don't hand-roll paging.
- Access: authorization is deny-by-default (`@nestjs/authorization`). Every route needs `@Can(AccessPolicy, 'ability')`, `@Can.Anyone()` or `@Public()`. Role tables live in `src/common/permissions/types/ability.types.ts`.
- Money fields: pass responses through `omitMoney` / `omitMoneyFromList` so roles without `viewMoney` never receive them.
- A new tenant table must pass `test/rls-coverage.e2e-spec.ts`. A deliberately global table must be added to its allowlist.

## Code style
- Comments only for non-obvious "why", one or two lines. No restating code, no banner comments.
- No `any`; no dead code; no speculative abstractions.
- Don't log secrets, tokens or personal data.

## Tests

### Which tests to run
While developing, never run the whole suite for a small change. Run only what covers the changed file or module:
- Unit: `pnpm exec vitest related --run <changed files>`
- E2E: `pnpm test:e2e test/<feature>.e2e-spec.ts`. If no file is named after the module, search `test/` for its routes. Don't use `vitest related` for e2e: each file boots the whole app, so it matches nearly everything.
- Docs or comment-only changes: no tests.

Run the whole suite (`pnpm test && pnpm test:e2e`) only:
- before committing, or
- after a big change: `src/common/`, `src/config/`, `src/database/`, auth or permissions, app bootstrap files, `test/helpers.ts`, dependencies, or three or more modules.

### Writing tests
- New table: add an isolation test (tenant A cannot read or write tenant B).
- New endpoint: cover success, validation failure, auth/role failure.

## Formatting

Prettier owns formatting (`printWidth` 100, see `.prettierrc`). Do not hand-wrap or fight it: staged files are formatted on commit, `pnpm format` formats everything, and CI runs `pnpm format:check`. Keep lines under 100 characters.
