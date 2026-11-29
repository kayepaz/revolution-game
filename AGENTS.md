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

## Before you change things

- **Docs travel with code.** If a change affects the rules, update `RULES.md`; if it affects
  infrastructure, secrets or deploys, update `INFRASTRUCTURE.md`.
- **Database changes** go in a new numbered file in `migrations/`. Deploys don't run migrations:
  apply them to the preview and live databases before merging code that needs them
  (see INFRASTRUCTURE.md).
- **No secrets in the repo**, in pull request descriptions or in commit messages. This repo is
  public. Secrets live in Cloudflare (`BETA_PASSWORD`, `CF_API_TOKEN`, `CF_ACCOUNT_ID`) and in
  `.dev.vars` locally, which is git-ignored.
- **Run `npm run typecheck` and `npm test`** before opening a pull request. GitHub Actions runs both.
- Work on a branch and open a pull request. Pushes to `main` deploy to the live site.
