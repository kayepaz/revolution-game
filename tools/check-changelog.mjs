// CI check for pull requests (AGENTS.md → Versions): a change to what players get
// (src/, public/, maps/) must add a new, higher version to public/changes.json.
// A PR with no player-visible effect can say so with a line "Changelog: none" in its description.
//
//   node tools/check-changelog.mjs <base ref>      e.g. origin/main
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const base = process.argv[2];
if (!base) { console.error("usage: node tools/check-changelog.mjs <base ref>"); process.exit(2); }
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
const playerFacing = changed.filter((f) => /^(src|public|maps)\//.test(f) && f !== "public/changes.json");
if (playerFacing.length === 0) { console.log("No player-facing files changed: no new version needed."); process.exit(0); }

if (/^\s*Changelog:\s*none\b/im.test(process.env.PR_BODY ?? "")) {
  console.log(`"Changelog: none" in the PR description: no new version, although these changed:\n  ${playerFacing.join("\n  ")}`);
  process.exit(0);
}

const latest = (text) => JSON.parse(text).versions[0].version;
let before;
try { before = latest(git("show", `${base}:public/changes.json`)); } catch { console.log("No change log on the base branch yet."); process.exit(0); }
const now = latest(readFileSync("public/changes.json", "utf8"));
const n = (v) => v.split(".").map(Number);
const [a, b] = [n(now), n(before)];
const higher = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
if (higher > 0) { console.log(`Version ${before} → ${now}.`); process.exit(0); }

console.error(`These player-facing files changed:\n  ${playerFacing.join("\n  ")}
but public/changes.json still has version ${now} (the base branch has ${before}).
Add a new entry at the top of public/changes.json with a higher version (and set package.json "version" to match):
  - a new feature or a change to how the game plays → next MINOR (e.g. ${b[0]}.${b[1] + 1}.0)
  - a bug fix or a small improvement → next PATCH (e.g. ${b[0]}.${b[1]}.${b[2] + 1})
If players won't notice anything, put a line "Changelog: none" in the pull request description instead.
See AGENTS.md → Versions.`);
process.exit(1);
