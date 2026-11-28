# Infrastructure

Everything runs on one Cloudflare account. Code deploys automatically from this repo.

## What's where

| Piece | Cloudflare product | Name / ID |
|---|---|---|
| Domain and DNS | Cloudflare zone (Free plan) | `revolutiongame.com` |
| Website and API | Worker, with static assets from `public/` | `revolution-game` |
| Accounts, lobbies, stats | D1 database, bound as `DB` | `revolution-game` (`f4a21484-babe-4140-b610-a2b80c51fdbe`), WNAM |
| Live games | Durable Object class `GameRoom` (SQLite), bound as `GAME` | one object per game |
| Map viewer (dev preview) | GitHub Pages | https://kayepaz.github.io/revolution-game/viewer/ |

All configuration is in `wrangler.jsonc`.

## Plan

The account is on the **Workers Free** plan, which covers Workers, D1 and SQLite Durable Objects.
Upgrade to **Workers Paid** (US$5/month minimum) when turn alerts by email are built,
because Cloudflare Email Sending requires it. ntfy alerts work on Free.

## Deploys

Cloudflare **Workers Builds** is connected to this repo:

- Every push to `main` runs `npm install` and `npx wrangler deploy`.
- Pushes to other branches create preview deployments and don't touch the live site.
- `revolutiongame.com` and `www.revolutiongame.com` are attached as Custom Domains through `routes` in `wrangler.jsonc`.

Check after a deploy: https://revolutiongame.com/api/health should return `"status": "ok"`.

## Database migrations

Migrations live in `migrations/` as numbered `.sql` files. Wrangler records each applied migration in a `d1_migrations` table.

**Migrations are not run by the automatic deploy.** The token Cloudflare generates for Workers Builds has no D1 permission.
Apply new migrations **before** merging code that depends on them, using either:

- `npm run db:migrate` locally, after `npx wrangler login`, or
- the Cloudflare dashboard: D1 → `revolution-game` → Console. Then record the migration with
  `INSERT INTO d1_migrations (name) VALUES ('000N_name.sql');`

## Local development

```sh
npm install
npm run db:migrate:local   # create local D1 tables
npm run dev                # http://localhost:8787
```

## Access

Both project leads should be **members of the Cloudflare account** (Manage Account → Members), with two-factor authentication turned on.
