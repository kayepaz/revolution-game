# Infrastructure

Everything runs on one Cloudflare account. Code deploys automatically from this repo.

## What's where

| Piece | Cloudflare product | Name / ID |
|---|---|---|
| Domain and DNS | Cloudflare zone (Free plan) | `revolutiongame.com` |
| Website and API | Worker, with static assets from `public/` | `revolution-game` |
| Accounts, lobbies, stats | D1 database, bound as `DB` | `revolution-game` (`f4a21484-babe-4140-b610-a2b80c51fdbe`), WNAM |
| Preview database | D1 database, bound as `DB` in Previews only | `revolution-game-preview` (`7b3cddba-6880-449d-9447-9de64fde6dda`), WNAM |
| Live games | Durable Object class `GameRoom` (SQLite), bound as `GAME` | one object per started game, holding its state and game log; only reached through the Worker. Turn, round, idle and draft timers run on the object's **alarm**. It also holds the game page's WebSockets (live board and game chat) |
| Chat | D1 tables `chat_*` (migration 0006), and Durable Object class `ChatHub` (SQLite), bound as `HUB` | messages are stored in D1. One ChatHub per player holds the WebSockets of their open tabs (hibernation API, so idle sockets cost nothing) and pushes new messages to them |
| Dice stats | D1 tables `dice_faces` and `dice_rolls` (running totals) | each game adds its rolls after every attack phase; public at `/api/stats/dice` |
| Daily clean-up | Cron Trigger, 11:17 UTC | deletes lobbies older than 30 days |
| Login codes and alerts by email | Email Service (Email Sending), bound as `EMAIL` | sends from `noreply@revolutiongame.com` |
| Map viewer (dev preview) | GitHub Pages | https://kayepaz.github.io/revolution-game/viewer/ |

All configuration is in `wrangler.jsonc`.

## Plan

The account is on the **Workers Free** plan, which covers Workers, D1 and SQLite Durable Objects.

Logins use codes sent by email, so email is needed from day one. On Free, Cloudflare Email Sending
can only deliver to **verified destination addresses** in this Cloudflare account, which is fine for
testing with a handful of known people. **Upgrade to Workers Paid (US$5/month, 3,000 emails/month
included) before opening sign-up to the public.** No code changes are needed when upgrading.

## Email setup

One-time, in the Cloudflare dashboard:

1. **Email Service → Email Sending:** onboard `revolutiongame.com` as a sending domain and add the DNS records it asks for.
2. **While on Workers Free:** add each tester's address under **Email Routing → Destination addresses**.
   Cloudflare emails them a link; the address can only receive codes once they click it.
   Sending to any other address fails, and the site says that address can't receive email yet.

The Worker sends with the `EMAIL` binding in `wrangler.jsonc` (code in `src/email.ts`).

## Beta password

While the game is in limited beta, sign-up asks for a shared password (RULES.md §2.2). It's a **secret**
called `BETA_PASSWORD`, so it isn't in this public repo. If it isn't set, sign-up is closed.

- **Live site:** Workers & Pages → `revolution-game` → Settings → Variables and Secrets → Add →
  Type **Secret**, name `BETA_PASSWORD`, value the password → Deploy. Change it the same way.
- **Previews** don't inherit production secrets. Set it once for all new Previews with
  `npx wrangler preview base-config secret put BETA_PASSWORD`, or for one Preview with
  `npx wrangler preview secret put BETA_PASSWORD --name <branch-name>`.
- **Local dev:** add `BETA_PASSWORD=...` to `.dev.vars`.
- **Opening sign-up to everyone** later is a small code change (remove the check), not just deleting the secret,
  because an unset secret closes sign-up.

## Admins

Admins use **revolutiongame.com/admin.html** to find, rename, ban and unban players.
There is no UI to make someone an admin. In D1 → `revolution-game` → Console, after the person has signed up:

```sql
UPDATE players SET is_admin = 1 WHERE name = 'Kaye';
```

## Deploys

Cloudflare **Workers Builds** is connected to this repo:

- Every push to `main` runs `npm install` and `npx wrangler deploy`.
- Pushes to other branches run `npx wrangler preview`, which creates a Preview deployment and doesn't touch the live site.
  Previews use the `previews` block in `wrangler.jsonc`: their own database (`revolution-game-preview`),
  their own GameRoom storage per Preview, and the same email sending.
- Each Preview is served at **`<branch-name>.preview.revolutiongame.com`** (for example
  `feature-passwordless-accounts.preview.revolutiongame.com`). This comes from the Preview-only
  custom domain in `routes`, which only takes effect on a production deploy (`wrangler deploy` from `main`),
  or can be added by hand: Workers & Pages → `revolution-game` → Domains → + Add Domain →
  `preview.revolutiongame.com`, Enable for **Preview**. Cloudflare creates the `*.preview` DNS record and
  certificate itself; the certificate can take a while after the first Preview.
- Preview links work for anyone who has them. Previews have their own database and login cookies,
  so they can't see or affect real accounts.
- `revolutiongame.com` and `www.revolutiongame.com` are listed as Custom Domains in `routes` in `wrangler.jsonc`.
  On the first deploy they were **not** attached automatically and were added by hand
  (Workers & Pages → `revolution-game` → Settings → Domains & Routes). Production only; previews use their
  `*.workers.dev` address because a hostname can only point to one Worker.

Check after a deploy: https://revolutiongame.com/api/health should return `"status": "ok"`.

## Tests

`npm test` runs the whole suite (about 30 seconds; see `test/README.md`). GitHub Actions runs the
type check and the tests on every pull request and on `main` (`.github/workflows/test.yml`).
To stop merges when they fail: GitHub → Settings → Branches → add a rule for `main` →
"Require status checks to pass" → pick **test**.

## Database migrations

Migrations live in `migrations/` as numbered `.sql` files. Wrangler records each applied migration in a `d1_migrations` table.

**Migrations are not run by the automatic deploy, for production or Previews.** The token Cloudflare generates for Workers Builds has no D1 permission.
Apply new migrations **before** merging code that depends on them, using either:

- `npm run db:migrate` (live) and `npm run db:migrate:preview` (previews) locally, after `npx wrangler login`, or
- the Cloudflare dashboard: D1 → `revolution-game` (or `revolution-game-preview`) → Console. Then record the migration with
  `INSERT INTO d1_migrations (name) VALUES ('000N_name.sql');`

## Local development

```sh
npm install
npm run db:migrate:local   # create local D1 tables
npm run dev                # http://localhost:8787
```

To log in locally without sending real email, create a `.dev.vars` file (it's git-ignored) containing
`DEV_LOG_EMAIL=1`. Login codes are then printed in the `npm run dev` terminal instead of emailed.

## Access

Both project leads should be **members of the Cloudflare account** (Manage Account → Members), with two-factor authentication turned on.
