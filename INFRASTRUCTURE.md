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
| Activity and settings | `players.last_active_at`, D1 table `settings` (migration 0008) | players are active for `settings.active_minutes` (default 15, set on the admin page) after their last real action (`src/activity.ts`). The GameRoom alarm also fires for in-game inactivity alerts |
| Ratings | D1: `players.rating`, `rated_games`, `last_rated_at`, `game_players.place`, table `rating_changes` (migration 0016) | a game is rated as it ends (`src/ratings.ts`); Admin → **Recalculate ratings** replays them all |
| Tournaments | D1 tables `tournaments`, `tournament_entries`, `tournament_slots`, `tournament_log` (migration 0017) | `src/tournaments.ts`; a tournament's games are ordinary games, linked by `tournament_slots.game_id` |
| Dice stats | D1 tables `dice_faces` and `dice_rolls` (running totals) | each game adds its rolls after every attack phase; public at `/api/stats/dice` |
| Daily clean-up | Cron Trigger, 11:17 UTC | deletes lobbies older than 30 days, and usage-alert records older than 7 days |
| Tournaments | Cron Trigger, every 5 minutes | starts tournaments whose sign-up has closed, and nudges running ones along (`src/tournaments.ts`; games ending move them on straight away). Production only: on a Preview, use the tournament page's **Start now** |
| Usage check and new versions | Cron Trigger, hourly at :41 | reads Cloudflare usage and emails the admins at 80% and 95% of a free-plan limit (see [Daily limits](#daily-limits)); and announces a new version to every player (`src/announce.ts`, remembered in `settings.announced_version`). Production only: Cron Triggers don't run on Previews |
| Login codes and alerts by email | Email Service (Email Sending), bound as `EMAIL` | sends from `noreply@revolutiongame.com` |
| Sign-up person check | Turnstile widget `revolution-game` | secrets `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` (see [Turnstile](#turnstile)) |
| Privacy contact | Email Routing | `privacy@revolutiongame.com` forwards to K. Paz (see [Privacy email](#privacy-email)) |
| Map viewer (dev preview) | GitHub Pages | https://kayepaz.github.io/revolution-game/viewer/ |

All configuration is in `wrangler.jsonc`.

## Plan

The account is on **Workers Paid** (US$5/month), from December 2026, when sign-up opened to everyone (0.30.0).
Workers Paid covers Workers, D1 and SQLite Durable Objects, and lets Email Sending deliver to **any address**
(3,000 emails/month included). On Workers Free, email could only reach verified destination addresses, which was
fine for the closed beta but not for open sign-up.

To upgrade (or check the plan): dashboard → **Workers & Pages** → **Plans** (Compute (Workers) → Workers Paid).
No code changes are needed.

## Daily limits

*These applied on Workers Free. On Workers Paid there are no daily limits; the usage page and alerts below still
work, but the "limits" they compare against are the Free ones, so treat them as a rough gauge of usage.*

The Workers Free plan has daily limits that reset at **00:00 UTC** (4 or 5 pm in Vancouver):

| What | Free limit | What happens when it runs out |
|---|---|---|
| Worker requests (`/api/*` only; pages and images are free) | 100,000 / day | Cloudflare answers with its own Error 1027 page |
| D1 rows read / rows written | 5 million / 100,000 per day | D1 queries fail |
| Durable Object requests / running time | 100,000 / 13,000 GB-s per day | requests to games and chat fail |
| D1 storage, Durable Object storage | 5 GB each, in total | new data can't be written until old data is deleted |

When a daily limit runs out, the Worker answers `503 { dailyLimit: true, resetsAt }` (`src/limits.ts`) and every page shows a
banner saying the site will be back at the reset time, in the player's own time zone (`public/js/limits.js`). Cloudflare's
Error 1027 page is recognised and gets the same banner. Nothing is lost: game state lives in the GameRoom objects, and
dice stats and "whose turn" updates that couldn't reach D1 are retried later.

**Usage on the admin page.** `revolutiongame.com/admin.html` shows today's usage against each limit, read from
Cloudflare's GraphQL Analytics API (`src/usage.ts`). The figures run a few minutes behind and may be sampled. Every hour the
cron emails all admins when a limit passes **80%**, and again at **95%** (once per level per day, recorded in `usage_alerts`).
Cloudflare also emails the account owner when a D1 daily limit is reached.

This needs two **secrets** on the `revolution-game` Worker (Workers & Pages → `revolution-game` → Settings → Variables and Secrets → Add → Type **Secret**):

1. `CF_API_TOKEN`: My Profile → API Tokens → Create Token → **Create Custom Token**. Name it `revolution-game usage`,
   permission **Account → Account Analytics → Read**, Account Resources → Include → this account. Create, copy the token.
2. `CF_ACCOUNT_ID`: the Account ID shown on Workers & Pages → Overview (right-hand side), or in the dashboard URL.

Deploy after adding them. Previews don't need them; without them the admin page says usage can't be read yet.

Upgrading to Workers Paid (US$5/month) removes the daily limits; usage beyond the included amounts is then billed instead.

## Email setup

One-time, in the Cloudflare dashboard:

1. **Email Service → Email Sending:** onboard `revolutiongame.com` as a sending domain and add the DNS records it asks for.
2. **Workers Paid** (see [Plan](#plan)) lets the Worker email any address. (On Workers Free, each address had to be
   verified first under **Email Routing → Destination addresses**.)

The Worker sends with the `EMAIL` binding in `wrangler.jsonc` (code in `src/email.ts`).

## Turnstile

The sign-up form has Cloudflare **Turnstile**, an "are you a person?" check (RULES.md §2.2). It needs two
**secrets**; without `TURNSTILE_SECRET` the check is skipped (sign-up still works, just without it).

1. Dashboard → **Turnstile** → **Add widget**. Name `revolution-game`, hostname `revolutiongame.com`
   (add `preview.revolutiongame.com` too if you want real checks on Previews), widget mode **Managed** → Create.
   It shows a **Site Key** and a **Secret Key**.
2. Workers & Pages → `revolution-game` → Settings → Variables and Secrets → Add → Type **Secret**:
   `TURNSTILE_SITE_KEY` = the Site Key, and `TURNSTILE_SECRET` = the Secret Key → Deploy.
   (The site key isn't really secret, but as a Secret it survives deploys from `wrangler.jsonc`.)
3. **Previews:** under **Previews Base** (see [Secrets for Previews](#secrets-for-previews)), add Cloudflare's
   always-pass **test keys**: `TURNSTILE_SITE_KEY` = `1x00000000000000000000AA` and
   `TURNSTILE_SECRET` = `1x0000000000000000000000000000000AA`. These are public, from Cloudflare's docs.
4. **Local dev:** leave them out of `.dev.vars` (the check is skipped), or use the test keys.

The form loads `https://challenges.cloudflare.com/turnstile/v0/api.js`; the Worker checks the token with
Cloudflare's siteverify API (`src/auth.ts`). There's no limit on checks on the free Turnstile plan.

## Privacy email

The Privacy policy and Terms give `privacy@revolutiongame.com` as the contact. It's an **Email Routing** rule, so
there's no mailbox to run:

1. Dashboard → `revolutiongame.com` → **Email** → **Email Routing**. If it isn't on yet, **Enable** it and add the
   DNS records it suggests (it works alongside Email Sending).
2. **Destination addresses** → add K. Paz's own address and click the link Cloudflare emails to it.
3. **Routing rules** → **Create address** → custom address `privacy`, action **Send to an email**, destination that
   address → Save.

## Sign-up limits

Open sign-up allows **3 new accounts a day per IP address** (`MAX_ACCOUNTS_PER_IP_PER_DAY` in `src/auth.ts`),
counted from the last 24 hours of `login_codes`. Players sharing a network (a school, a café, some mobile carriers)
share the allowance; raise the number there if that becomes a problem.

## ntfy token key

Players can send their ntfy alerts to their own ntfy server, with an access token if it needs one (RULES.md §13).
Tokens are stored **encrypted** (AES-GCM, `src/ntfy.ts`) with a key made from a **secret** called `NTFY_KEY`:
any random text of **at least 32 characters** (a password manager's generator is fine). If it isn't set,
players can still use their own server without a token, but can't save tokens, and saved ones aren't used.

- **Live site:** Workers & Pages → `revolution-game` → Settings → Variables and Secrets → Add →
  Type **Secret**, name `NTFY_KEY`, value the random text → Deploy.
- **Don't change or delete it** once players have saved tokens: they could no longer be read, and those
  players would have to enter their tokens again.
- **Previews** don't inherit it: add it under **Previews Base** too (see [Secrets for Previews](#secrets-for-previews)),
  with a different value from the live one (Previews use their own database). Set on 2026-12-01, live and Previews.
- **Local dev:** add `NTFY_KEY=...` to `.dev.vars`.

## Secrets for Previews

Previews don't get the live site's secrets. Everything is done in the dashboard, no command line needed:

1. Workers & Pages → `revolution-game` → **Settings**.
2. In **Variables and secrets**, switch the toggle from **Production** to **Previews Base**.
3. **Add** → Type **Secret**, the name and value → Save.

Only Previews **created after** that get it; a Preview that already exists keeps what it had. To give an existing
branch the new secret, push to the branch again (or delete the Preview: Workers & Pages → `revolution-game` →
the Preview drop-down, then push). The dashboard offers to import the production settings; secrets have to be
typed in again anyway.

(For the command line, Wrangler has the same: `npx wrangler preview base-config secret put <NAME>`.)

## Security headers

`public/_headers` adds these headers to every page and file of the website (not to `/api/*`, which the Worker answers):

| Header | What it does |
|---|---|
| `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` | No other site can show our pages inside a frame, so it can't trick players into clicking buttons they can't see |
| `X-Content-Type-Options: nosniff` | Browsers use the file type we send instead of guessing |
| `Referrer-Policy: strict-origin-when-cross-origin` | Links to other sites only reveal `revolutiongame.com`, not the page or game id |
| `Permissions-Policy` | Turns off camera, microphone, location, payments and USB, which the site never uses |
| `X-Robots-Tag: noindex` (Previews only) | Keeps `*.preview.revolutiongame.com` out of search engines |

If the site ever needs to be embedded in another site's frame, change `frame-ancestors` and remove `X-Frame-Options`.
A full Content Security Policy (which scripts may run) isn't set yet, because most pages use inline scripts.

## GitHub security

Set up in the repo on GitHub (Settings → Advanced Security):

| Feature | Status | What it does |
|---|---|---|
| Secret Protection (secret scanning) | On | Scans every push for known kinds of keys and tokens (for example Cloudflare API tokens) and raises an alert |
| Push protection | On | Blocks a push that contains one of those tokens before it reaches GitHub |
| Dependabot alerts | On | Warns when a package we use has a known security problem |
| Dependabot security updates | On | Opens a pull request that fixes such a problem |

Scanning for generic secrets ("non-provider patterns", such as private keys) isn't available for a repo owned by a
personal account; GitHub only offers it to organizations on paid plans. Secret scanning only recognises real token formats. It won't catch a plain value like a password or `TURNSTILE_SECRET`,
so never paste secret values into code, commits or pull request descriptions.

**Dependabot version updates** are configured in `.github/dependabot.yml`: every Monday it opens pull requests
for new versions of the npm packages (minor and patch updates grouped into one) and of the GitHub Actions used
in `.github/workflows/`. They run the tests and get a Preview like any other pull request. Merge them when the
checks pass. A major version (for example Wrangler 5) comes as its own pull request and may need code changes.

There's no `package-lock.json` yet, so Dependabot alerts only cover the packages listed in `package.json`,
not the packages they pull in. Adding a lock file (run `npm install` once and commit `package-lock.json`)
fixes that and makes every deploy install exactly the same versions.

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
- Every page on a Preview shows a blue "Preview, test accounts only" strip at the top (`public/js/preview-banner.js`),
  since live accounts don't exist in the preview database.
- Preview links work for anyone who has them. Previews have their own database and login cookies,
  so they can't see or affect real accounts.
- `revolutiongame.com` and `www.revolutiongame.com` are listed as Custom Domains in `routes` in `wrangler.jsonc`.
  On the first deploy they were **not** attached automatically and were added by hand
  (Workers & Pages → `revolution-game` → Settings → Domains & Routes). Production only; previews use their
  `*.workers.dev` address because a hostname can only point to one Worker.

Check after a deploy: https://revolutiongame.com/api/health should return `"status": "ok"`.

### Previews: the 100 Durable Object namespace limit

Each Preview gets its own Durable Object namespaces, one for `GameRoom` and one for `ChatHub`, and they stay
until the Preview is deleted. The Workers Free plan allows **100 Durable Object namespaces per account**, so about
50 Previews fill it up. After that, new Previews fail to deploy with *"reached the Workers Free limit of 100
Durable Object namespaces"* (code 10067). The live site isn't affected.

The GitHub Action **Delete Previews** (`.github/workflows/previews.yml`) keeps this in check:

- When a pull request is **closed or merged**, it deletes that branch's Preview.
- **Run it by hand** to clean up: GitHub → Actions → Delete Previews → **Run workflow**. It deletes the Previews of
  every closed pull request and every branch without an open pull request, and keeps those of open pull requests.

It needs two **repository secrets** (GitHub → the repo → Settings → Secrets and variables → Actions →
New repository secret). Without them it does nothing and says so.

1. `CLOUDFLARE_API_TOKEN`: in Cloudflare, My Profile → API Tokens → Create Token → **Create Custom Token**.
   Name it `GitHub: delete Previews`, permission **Account → Workers Scripts → Edit**, Account Resources →
   Include → this account. Create, and copy the token into the GitHub secret.
2. `CLOUDFLARE_ACCOUNT_ID`: the same Account ID as `CF_ACCOUNT_ID` above (Workers & Pages → Overview, right-hand side).

A single Preview can also be deleted in the dashboard: Workers & Pages → `revolution-game` → the Preview
drop-down → pick it → delete. Upgrading to Workers Paid raises the limit to 500.

## Tests

`npm test` runs the whole suite (about 30 seconds; see `test/README.md`). GitHub Actions runs the
type check and the tests on every pull request and on `main` (`.github/workflows/test.yml`). On pull requests it
also checks the change log: player-facing changes need a new version in `public/changes.json` (AGENTS.md → Versions).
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
