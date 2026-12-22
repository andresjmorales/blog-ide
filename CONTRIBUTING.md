# Contributing to BlogIDE

BlogIDE is early-stage software. Small, well-tested changes that preserve the
markdown format are preferred.

## Local setup

1. Install Node.js 22 and run `npm install`.
2. Copy `.env.example` to `.env.local`.
3. To use authentication, create a Supabase project, run
   `supabase/schema.sql` (or `supabase db push` with the CLI), and add the
   project credentials described in the README. Without credentials, the
   editor runs in preview mode. Pushes to `main` can apply
   `supabase/migrations/` automatically when the CI secrets in the README
   are configured.
4. Start the app with `npm run dev`. To try the production Docker image
   instead, run `docker compose up --build` (it reads `.env`).

## Before submitting a change

Run:

```bash
npm run lint
npm test
npm run build
```

Browser tests cover what needs a real page and database: sync, sharing and
suggested edits. They need a local Postgres 15+ they may create a
`blogide_e2e` database on, and `psql`; PostgREST is downloaded on first run.

```bash
npx playwright install chromium   # once
npm run e2e:build                 # a build pointed at the test backend
E2E_DATABASE_URL=postgres://postgres:password@127.0.0.1:5432 npm run e2e
```

`e2e:build` overwrites `.next`, so run `npm run build` again before
`npm start`.

The round-trip guarantee is non-negotiable:

```text
serializeToMarkdown(parseFromMarkdown(markdown)) === markdown
```

Every new editor node or mark must have a fixture in `tests/fixtures/`.
Unsupported markdown must be preserved as literal text or produce a visible
warning; it must never disappear silently.

## Pull requests

- Keep changes focused and explain the user-visible reason for them.
- Include tests for parsing, serialization, and conflict-prone behavior.
- Test editor changes in both light and dark themes.
- Test responsive UI changes at desktop and phone widths.
- Do not commit credentials, generated build output, or private writing.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for system boundaries and
[SECURITY.md](./SECURITY.md) for vulnerability reporting. Publishing
targets and clipboard formats are documented in
[docs/PUBLISH_EXPORT.md](./docs/PUBLISH_EXPORT.md).
