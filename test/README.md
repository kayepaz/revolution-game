# Tests

```sh
npm test          # type-checks src for the tests, then runs everything (about a minute)
npm run test:long # same, with 240 random bot games instead of 60
```

They use only Node's built-in test runner and `node:sqlite` (Node 22.13 or newer): no extra packages.

| File | What it covers |
|---|---|
| `accounts.test.mjs` | Open sign-up (Turnstile, per-network cap), login codes, sessions, email change, admin rename/ban, preferences, ntfy |
| `lobby.test.mjs` | Game settings, game setup on every map, fog/anonymity views, and the lobby API |
| `engine.test.mjs` | The rules engine, rule by rule (RULES.md §4.2, §5–§11) |
| `bots.test.mjs` | Random bots play whole games while invariants are checked (`BOT_GAMES` sets how many) |
| `game-api.test.mjs` | Whole games through the real Worker and GameRoom: timers, alerts, results, stats, dice stats, whose turn |
| `usage.test.mjs` | Cloudflare daily limits: the 503 "back at…" answer, the admin usage API, and the hourly 80% / 95% admin email |

How it works: `tsconfig.test.json` compiles `src/` to `build/test-dist/`. `support/register.mjs` lets Node load
that build like the Worker runtime would (extensionless imports, JSON, `cloudflare:workers`).
`support/fakes.mjs` provides D1 and Durable Object storage on `node:sqlite`, captured email and ntfy, a
controllable clock, and logged-in players, so the tests run the real Worker and GameRoom code.

GitHub Actions runs `npm run typecheck` and `npm test` on every pull request (`.github/workflows/test.yml`).
