<p align="center">
  <a href="https://blogide.com">
    <img src="./public/icons/blogide-logo.png" alt="BlogIDE logo" width="128" height="128">
  </a>
</p>

<h1 align="center">BlogIDE</h1>

<p align="center">
  A writing IDE for essays and blog posts, with a research pad beside the draft.
</p>

<p align="center">
  <a href="https://github.com/andresjmorales/blog-ide/actions/workflows/ci.yml"><img src="https://github.com/andresjmorales/blog-ide/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/andresjmorales/blog-ide?color=blue" alt="License: MIT"></a>
  <a href="https://github.com/andresjmorales/blog-ide/commits/main"><img src="https://img.shields.io/github/last-commit/andresjmorales/blog-ide" alt="Last commit"></a>
  <a href="https://github.com/andresjmorales/blog-ide/stargazers"><img src="https://img.shields.io/github/stars/andresjmorales/blog-ide?style=flat" alt="GitHub stars"></a>
  <a href="https://blogide.com"><img src="https://img.shields.io/website?url=https%3A%2F%2Fblogide.com&label=blogide.com" alt="blogide.com status"></a>
  <br>
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/TipTap-3-1a1a1a" alt="TipTap 3">
  <img src="https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white" alt="Supabase">
  <a href="#3a-run-with-docker"><img src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white" alt="Docker ready"></a>
  <img src="https://img.shields.io/badge/PWA-installable-5A0FC8?logo=pwa&logoColor=white" alt="Installable PWA">
  <a href="https://buymeacoffee.com/andresjmorales"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee"></a>
</p>

<p align="center">
  <a href="https://blogide.com"><b>Try it</b></a> ·
  <a href="#self-hosting"><b>Self-host</b></a> ·
  <a href="./ARCHITECTURE.md"><b>Architecture</b></a> ·
  <a href="./CONTRIBUTING.md"><b>Contributing</b></a>
</p>

<p align="center">
  <img src="./public/screenshots/editor.png" alt="BlogIDE editor with the file tree, outline, a pinned PDF, a link preview and the footnotes rail beside the draft" width="900">
</p>

Footnotes, a source library, citations, and quick notes live beside the
draft. Plain Markdown, local-first autosave, optional AI. Open source (MIT)
and self-hostable.

## What's in it

**Writing.** A rich-text editor over plain Markdown, with a source toggle
that round-trips byte for byte. Footnotes are first-class: sidenotes or
anchored notes, drag-to-pin cards, and a deleted-note archive. Also math,
tables, poetry blocks, find and replace (regex, in-selection, and a choice of
text, headings, footnotes, link URLs and code), a writing check, and focus
mode.

**Research.** A Library panel for saved links, PDFs and BibTeX, with Zotero
search, citations, and a list of every source the essay still cites. Link hover previews can be pinned open next to the draft. Notes
channels hold quick captures, optionally fed from Pushbullet or ntfy.

**Copyedit.** A formatting check (quotes, dashes, spacing, repeated words)
with one-click fixes, a dash converter for house style, AI proofread and
consistency passes you review fix by fix, and repairs for messy pastes,
including an AI cleanup you review as a diff.

**Publishing.** Copy as rich text, Markdown or HTML. The Publish panel walks
through Substack (native footnotes via a helper, title and subtitle), formats
footnotes for editors that can't take them natively, and checks links and
images before you publish. Export to `.md`, `.html`, zip or PDF (print); Word and Pandoc PDF
when [Pandoc](#word-and-pdf-export-pandoc) is available.

**Sharing, comments and suggestions.** Share a draft with a reader by email
and let them view, comment or suggest. Comments are anchored to the text they
quote and appear in a rail beside your draft, where you reply or resolve.
People who can suggest type straight into their copy; you see the change
struck through and underlined in your draft, and accept or reject it.
Suggestions change words within a paragraph, not formatting or structure.

**Your files.** Ctrl+P (⌘P) jumps to an essay by name or searches the text of
all of them. Every edit saves to the browser first (IndexedDB) and syncs
to Supabase, with conflict copies and per-document version history.
GitHub backup maps folders or essays to paths in a repo you choose and
pushes them as plain Markdown, by hand or automatically while BlogIDE is
open, and an optional vault folder encrypts essays
in the browser before they're stored.

**Optional AI.** Bring your own Anthropic or OpenAI key (kept on the
device) for a chat sidebar that can critique, tighten, or rewrite a
selection and apply the change as a diff. Save prompts you reuse as your own
quick actions, and type @ to bring a Notes channel's newest notes or a
Library PDF into the chat.

It also installs as an app (PWA): long-press the icon for Notes, AI or
Library, or share a link to BlogIDE from another app to save it to the
Library.

Built with Next.js, TypeScript, TipTap and Supabase.

## Self-hosting

You need a Supabase project (hosted, or self-hosted with Docker as in
[3c](#3c-run-everything-yourself-no-supabase-account)) and either Docker or
Node.js 22.

### 1. Set up Supabase

1. In the Supabase **SQL Editor**, run [`supabase/schema.sql`](./supabase/schema.sql).
   It is additive, so re-run it after pulling schema changes.
2. Under **Authentication → URL Configuration**, set the Site URL to where
   BlogIDE will run (for example `http://localhost:3000`) and add
   `/auth/confirm` and `/reset/confirm` as redirect URLs (or `https://your-host/**`).
3. Under **Project Settings → API**, copy the project URL, the publishable
   (anon) key and the secret (service role) key.

### 2. Configure

```bash
cp .env.example .env
```

Fill in the three Supabase values. Keep the secret key out of client code
and out of git (`.env*` is gitignored).

### 3a. Run with Docker

```bash
docker compose up -d --build
```

BlogIDE is then at http://localhost:3000 (change the port with
`BLOGIDE_PORT`). The image includes Pandoc and Typst, so Word import/export
and Pandoc PDF export work with no extra setup.

The Supabase URL and keys are read when the container starts, so after
changing them `docker compose up -d` is enough. The other `NEXT_PUBLIC_*`
values (site URL, hosted and signup-code flags, Stripe key) are compiled
into the browser bundle, so rebuild (`docker compose up -d --build`) after
changing any of those.

Because the image carries no Supabase project, one build can serve any
instance. To run the published image instead of building, set
`BLOGIDE_IMAGE=ghcr.io/andresjmorales/blog-ide:latest` in `.env`, then
`docker compose pull && docker compose up -d`. Tags:

- `latest` and a version such as `1.2.3` or `1.2`: releases, for amd64 and arm64
- `edge`: the newest commit on `main` (amd64 only)

The published image is a self-host build: the hosted-only `NEXT_PUBLIC_*`
flags are left empty. To set any of them, build your own image as above.

### 3b. Run with Node

```bash
npm install
npm run dev          # or: npm run build && npm start
```

Without Supabase credentials the app runs in an unauthenticated preview
mode: the editor works, with no sign-in or cloud sync.

### 3c. Run everything yourself (no Supabase account)

Supabase is open source, so the database, sign-in and file storage can run
in Docker next to BlogIDE. [`compose.supabase.yaml`](./compose.supabase.yaml)
adds Postgres, Auth, the Data API, Storage and a small gateway, and applies
[`supabase/migrations/`](./supabase/migrations/) on every start (each file
once). Skip step 1 above.

```bash
cp .env.example .env
sh docker/supabase/generate-secrets.sh   # paste the output into .env
```

In `.env`, uncomment `COMPOSE_FILE` (on Windows, separate the two files with
`;`) and the `APP_URL` / `SUPABASE_PUBLIC_URL` lines, then:

```bash
docker compose up -d --build
```

BlogIDE is at http://localhost:3000, and the gateway the browser talks to is
at http://supabase.localhost:8000. With `COMPOSE_FILE` set, plain commands
cover the whole stack: `docker compose ps`, `docker compose logs auth`,
`docker compose down`. Data lives in Docker volumes, so `down` keeps it and
`down -v` deletes it.

Password-reset emails need SMTP (`AUTH_SMTP_*` in `.env`, Resend works). To
see them locally without one, run `docker compose --profile mail up -d`,
set `AUTH_SMTP_HOST=mail` and `AUTH_SMTP_ADMIN_EMAIL=noreply@blogide.localhost`,
and open http://localhost:8025. The reset link goes straight to
`/auth/confirm` (see [docs/HOSTED_OPERATOR.md](./docs/HOSTED_OPERATOR.md)),
with no extra setup. Public signup on Auth is closed; accounts are created
through BlogIDE's own signup page.

**On a server**, put a reverse proxy with HTTPS in front of the app and the
gateway, and keep both ports private. With [Caddy](https://caddyserver.com),
for example:

```
blogide.example {
  reverse_proxy 127.0.0.1:3000
}
api.blogide.example {
  reverse_proxy 127.0.0.1:8000
}
```

```bash
# .env
BLOGIDE_PORT=127.0.0.1:3000
SUPABASE_GATEWAY_BIND=127.0.0.1:8000
APP_URL=https://blogide.example
NEXT_PUBLIC_SITE_URL=https://blogide.example
SUPABASE_PUBLIC_URL=https://api.blogide.example
```

**Supabase Studio** (table editor, SQL editor, users, storage):
`docker compose --profile studio up -d`, then open http://localhost:3001.
Studio has no login of its own, so it only listens on the machine itself.
On a server, reach it through an SSH tunnel
(`ssh -L 3001:localhost:3001 you@your-server`, then the same address) and
never give it a public domain. The log explorer is not included.

**Backups:** `docker compose --profile backup up -d` dumps the database, the
uploaded files and `.env` into `./backups` every night (keeping 14 days).
Copy that folder off the machine as well.

#### Moving from Supabase Cloud

`import` copies accounts, every BlogIDE table and all uploaded files from a
Cloud project into a fresh stack. The Cloud project is only read from.

1. Start the new stack once (`docker compose up -d`) so the migrations run,
   then `docker compose stop blogide`.
2. In `.env`, set the Cloud project's values:
   - `SOURCE_DB_URL`: **Connect → Session pooler** connection string, with
     your database password filled in
   - `SOURCE_SUPABASE_URL`: `https://<project-ref>.supabase.co`
   - `SOURCE_SERVICE_ROLE_KEY`: the secret (service role) key
3. `docker compose --profile import run --rm import`
4. `docker compose up -d`, then sign in with your usual password.

Everyone signs in once more after the move, because sessions are not copied.
Images in essays point at the old project until they are opened: the editor
re-signs each one against the new stack the first time it loads. Keep the
Cloud project until you have checked your essays, then delete it.

### Word and PDF export (Pandoc)

Export → PDF (print) works everywhere through the browser. Word
(`.docx`) export and import, and PDF generated on the server, need
[Pandoc](https://pandoc.org/). The Docker image already has it. On a Node
host, install Pandoc and a PDF engine (Typst, xelatex or WeasyPrint), then
set:

```bash
PANDOC_PATH=/usr/bin/pandoc
PANDOC_PDF_ENGINE=typst
```

Vercel doesn't provide Pandoc, so on a Vercel deploy those features stay
off. See [docs/PUBLISH_EXPORT.md](./docs/PUBLISH_EXPORT.md).

### Applying migrations from CI (optional)

On pushes to `main`, CI can run `supabase db push` to apply new files in
[`supabase/migrations/`](./supabase/migrations/). Add these repository
secrets to turn it on (without them the step is skipped):
`SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_ID` (the project reference ID)
and `SUPABASE_DB_PASSWORD`.

### Running a shared instance

Self-host installs have open signup and no billing. For a shared,
multi-user deploy like blogide.com (storage tiers, optional signup codes),
see
[docs/HOSTED_OPERATOR.md](./docs/HOSTED_OPERATOR.md).

## Docs

- [ARCHITECTURE.md](./ARCHITECTURE.md): system boundaries, sync, quota, repo map
- [docs/MARKDOWN_SPEC.md](./docs/MARKDOWN_SPEC.md): how BlogIDE's Markdown differs from GFM
- [docs/PUBLISH_EXPORT.md](./docs/PUBLISH_EXPORT.md): copy formats, footnotes on other platforms, Pandoc
- [CONTRIBUTING.md](./CONTRIBUTING.md): setup, tests, pull requests
- [SECURITY.md](./SECURITY.md): reporting vulnerabilities
- [PRIVACY.md](./PRIVACY.md)

## Support

If BlogIDE is useful to you, you can support development through
[Buy Me a Coffee](https://buymeacoffee.com/andresjmorales).

## License

MIT. See [LICENSE](./LICENSE).
