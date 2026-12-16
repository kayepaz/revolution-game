# Notes for coding agents

Instructions for AI coding agents (and a quick orientation for people) working on this repo.
For what the game is, see [README.md](README.md); for the rules, [RULES.md](RULES.md); for
where everything runs, [INFRASTRUCTURE.md](INFRASTRUCTURE.md).

## Layout

- `src/`: the Cloudflare Worker (TypeScript): API, accounts, lobby, chat, and the `GameRoom` and
  `ChatHub` Durable Objects. The rules engine is in `src/engine/`.
- `public/`: the website, served as static assets. Plain HTML, CSS and JavaScript, with **no build
  step, framework or bundler**: what's in the folder is what the browser gets.
- `migrations/`: numbered D1 `.sql` files. `test/`: the test suite (`npm test`).
- `maps/`, `viewer/`, `tools/`, `design/`: map data, the map viewer and the scripts that made them.

## Browser support

**Baseline target: Baseline Widely available.** Web platform features that are Baseline Widely
available can be used without fallbacks. A feature that is only Newly available, or not yet
Baseline, needs a fallback or feature detection so the page still works without it.

Players use ordinary up-to-date browsers on phones and desktops. No older browsers, embedded
webviews or Electron to support.

## Front-end work

Use [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance) for any change to
HTML, CSS or client-side JavaScript in `public/`: read the guides that match the task before writing
code, and prefer native platform features (for example `<dialog>`, popover, container queries,
`:has()`) over hand-rolled scripts or new libraries. Don't add npm packages or CDN scripts to
`public/` without asking the project leads.

## Versions

Revolution Game uses **[semantic versioning](https://semver.org)** (MAJOR.MINOR.PATCH), and players can
see the version: it's at the bottom of every page and links to the **Changes** page (`/changes.html`).

- **The change log is `public/changes.json`**, newest first. Its first entry is the site's version: the
  footer, the Changes page and `/api/health` all read it. Keep `package.json` `"version"` the same.
- **Every pull request that changes what players get** (anything in `src/`, `public/` or `maps/`) adds a
  new entry at the top with the next version:
  - **MINOR** (1.4.0 → 1.5.0): a new feature, or a change to how the game plays or its rules.
  - **PATCH** (1.4.0 → 1.4.1): a bug fix or a small improvement to something that already exists.
  - **MAJOR** is **1** since 1.0.0 (sign-up opened to everyone). Only the project leads decide on a new major
    version. Don't change it yourself.
- **Write for players, not developers.** Say what changed for them in plain words: what's new, what's
  different in a game, what's easier. Leave out technical details (files, APIs, databases, refactors,
  tests). Each change is `new`, `improved` or `fixed`. A bug fix is one sentence: when it happened, and
  that it's fixed, e.g. "Pressing Enter while typing Japanese in chat sent the message too early; fixed."
- **Date** the entry with the day the pull request is opened. If another pull request takes your version
  first, rebase and take the next one.
- **Nothing for players to notice** (tests, docs, CI, dependency updates, refactors with no visible
  effect): no new version. If such a pull request still touches `src/` or `public/`, put a line
  `Changelog: none` in its description.
- **CI enforces it:** `test/changelog.test.mjs` checks the file, and `tools/check-changelog.mjs` fails a
  pull request that changes `src/`, `public/` or `maps/` without a higher version (unless it says
  `Changelog: none`).

## Feature requests

`FEATURE_REQUESTS.md` is the backlog: ideas from players and the project leads, with a status. When you
build one, mark it **In progress** in your pull request; when it ships, remove it from that file and add it
to `public/changes.json` (see Versions). When a lead asks you to note an idea for later, add it there.

## Before you change things

- **Docs travel with code.** If a change affects the rules, update `RULES.md`; if it affects
  infrastructure, secrets or deploys, update `INFRASTRUCTURE.md`.
- **Database changes** go in a new numbered file in `migrations/`. Deploys don't run migrations:
  apply them to the preview and live databases before merging code that needs them
  (see INFRASTRUCTURE.md).
- **No secrets in the repo**, in pull request descriptions or in commit messages. This repo is
  public. Secrets live in Cloudflare (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`, `NTFY_KEY`, `CF_API_TOKEN`, `CF_ACCOUNT_ID`) and in
  `.dev.vars` locally, which is git-ignored.
- **Run `npm run typecheck` and `npm test`** before opening a pull request. GitHub Actions runs both.
- Work on a branch and open a pull request. Pushes to `main` deploy to the live site.
