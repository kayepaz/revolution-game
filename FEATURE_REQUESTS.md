# Feature requests

Ideas for what Revolution Game should do next. Anyone can add to this list.

## How to suggest a feature

- **On GitHub:** open this file on GitHub, click the pencil (✏️) to edit it, add your idea under
  [Requested](#requested) using the template below, and choose **Propose changes**. GitHub turns that into
  a pull request for the project leads to review. You don't need to know how to code.
- **Or send it to an admin:** tell one of the project leads, **Kaye Pasenau** or **Mark Baumback**, for
  example in a direct message on [revolutiongame.com](https://revolutiongame.com), and they'll add it here.

Bugs (something that doesn't work the way it should) are welcome too: describe what you did, what you
expected, and what happened.

### Numbers

Every request has a number, like **FR-7**, so it's easy to refer to. A number stays with its request for good
and is never reused, even after the request is released or rejected. A new request takes the next number;
if you're not sure what it is, write `FR-?` and a project lead will fill it in.

**Next number:** FR-14

### Template

```markdown
### FR-?: Short name of the idea
- **Asked by:** your name (or player name)
- **Why:** what it would make better or more fun
- **Details:** how you picture it working
```

### What happens next

Each idea has a **status**:

| Status | Meaning |
|---|---|
| Requested | Suggested, not looked at yet |
| Planned | The project leads want it; it's in the queue |
| Needs design | Wanted, but the details have to be worked out first |
| In progress | Being built |
| Rejected | Not going to be built; kept in [Rejected](#rejected) with the reason |

When a feature is released it's removed from this list and appears on the
[Changes page](https://revolutiongame.com/changes.html) with the version it came in.

---

## Requested

### FR-1: Turn-by-turn game log, with countries highlighted on the map
- **Asked by:** Mark
- **Status:** Requested
- **Why:** The game log is one long list. Grouping it by turn makes it much easier to follow what each player did.
- **Details:**
  - All lines from one turn are grouped under a heading like "Mark's turn", with a list you can open and close
    showing everything that happened in that turn.
  - System lines and other messages that aren't part of a turn are shown as they are, not in a group.
  - Pointing at a log line that involves countries (an attack, a conquest, a fortify move) highlights those
    countries on the map in yellow, so they're easy to find.

### FR-2: "Previously on…": a replay of what happened since your last turn
- **Asked by:** Mark
- **Status:** Requested
- **Why:** In a slow game a lot can change between your turns. A short animation catches you up at a glance.
- **Details:** When you start a turn, a short animation plays on the map showing what happened in all the
  turns since you last played this game: attacks, conquests, troops moving.

### FR-3: Quick tournaments with weekly winners and prizes
- **Asked by:** Mark
- **Status:** Needs design
- **Why:** New players arrive excited. A tournament they can join straight away, and see themselves move up
  in every day, keeps that excitement going, where a long tournament made of whole games would take too long.
- **Details (ideas so far):**
  - Available right away, so new players can take part from day one.
  - Quick to finish rather than a long commitment. A series of regular games is probably too slow.
  - Progress you can see in the rankings every day: perhaps a score earned from individual turns in your games.
  - Rotates weekly or every two weeks, with a winner each time.
  - Some kind of in-game currency or prize for winners.
  - Weekly awards, for example: luckiest dice, unluckiest dice, most countries taken per turn on average.
- **To work out:** exactly how turns are scored; which games count (all games, or tournament games only);
  how to stop it being gamed (for example by players feeding each other easy wins); what the currency or prize
  is and what it can be used for.

### FR-4: Clearer "whose turn" when it isn't yours
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** When you open a game and it isn't your turn, it should be obvious who the game is waiting for and
  whether they've started.
- **Details:** The game page says whose turn it is and whether the game is **waiting for them to start** their
  turn or their turn is **in progress** (for example "Waiting for Mark to start his turn" or "Mark is playing
  his turn"). In non-sequential games, it says who hasn't played yet this round, and who (if anyone) is playing now.

### FR-5: Alert when someone joins a game you created
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** When you create a game you're waiting for players to join. An alert tells you as soon as someone does,
  without having to keep checking.
- **Details:**
  - When a player joins a game you created, you get an alert (for example "Mark joined Weekend Game").
  - It's a new row, "someone joined my game", in the alerts grid on the preferences page, so it can be turned on
    and off for each method (email, ntfy, browser) like the other alerts.
  - In anonymous games the alert doesn't say who joined (for example "A player joined Weekend Game").

### FR-6: Default timers of 7 days for new games
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** A longer default gives players more time for each turn before they're skipped.
- **Details:** When you create a game, the timer starts at **7 days** instead of 1 day: the skip timer in
  sequential games, and the turn timer in non-sequential games. You can still change them (from 1 hour up to
  30 days for the skip timer, 14 days for the turn timer). Games that already exist keep their timers.

### FR-11: Mail icon for Messages, on the far right of the top bar
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** An icon takes less room than the word and is quick to spot, and the far right is where people expect to
  find their inbox.
- **Details:**
  - On every page with the top bar (the main menu and all other pages you see when logged in), the **Messages**
    button shows a mail (✉️ envelope) icon instead of the word "Messages", and moves to the far right of the screen.
  - The unread count stays, as a small badge on the icon.
  - Hovering over the icon (and screen readers) still says "Messages".

### FR-12: Animist, an AI strategy advisor (bring your own API key)
- **Asked by:** Kaye
- **Status:** Needs design
- **Why:** A strategy advisor you can talk to helps players learn the game and think through their moves, while
  every move is still the player's own.
- **Details:**
  - On the preferences page, a player can enter their own API key for a compatible AI lab.
  - With a key entered, the player gets **Animist**, an NPC strategy advisor, in each of their games.
  - Animist recommends high-level strategy and specific country-to-country moves (for example which country to
    attack from and to, or where to fortify).
  - Animist **never plays**: it can't place troops, attack, fortify or take any other action in the game. The
    player always makes every move.
  - The player can chat with Animist about strategy and decisions, in a private chat for each game.
  - Anyone who has entered an API key shows a **"Uses AI"** bubble beside their username, so other players know.
  - Every time game data is sent to a third party, a line appears in the chat: "Sent following data to:
    *name of provider*". It's a link that opens the exact data that was sent.
- **To work out:** which AI labs count as compatible; how API keys are stored safely (never shown again or sent
  to anyone but that AI lab); whether the "Uses AI" bubble shows in anonymous games, where players' names are hidden.

### FR-13: "Next Phase" button in the bottom right of the turn box
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** The button that moves you on to the next phase changes wording and position from phase to phase. One
  button, always in the same place and always worded the same way, is quicker to find and makes it clear where
  you're going next.
- **Details:**
  - The button that moves on to the next phase is always in the **bottom right corner** of the turn box.
  - It always says **"Next Phase: *phase name*"**:
    - Cards: **"Next Phase: Reinforce"** (replacing "Skip, go to reinforce" / "Done, go to reinforce").
    - Reinforce: **"Next Phase: Attack"**. The game no longer moves to Attack by itself once all troops are
      placed; you click this button when you're ready. It can't be clicked until all reinforcements are placed.
    - Attack: **"Next Phase: Fortify"** (replacing "Go to fortify").
  - Fortify is the last phase, so its button stays **"End turn"**, also in the bottom right corner.

## Planned

### FR-7: Leaderboard with ratings
- **Status:** Needs design
- **Why:** Wins and losses alone don't show who's strongest. A rating rewards beating strong players.
- **Details:** An Elo-style rating for every player, updated when a game ends, on a leaderboard page and in the
  Players list. To work out: how ratings change in games of 3–10 players (one idea: treat each finished game as
  head-to-head results between every pair of players, where the winner beats everyone and players knocked out
  later beat those knocked out earlier).

### FR-8: Open sign-up to everyone
- **Status:** Planned
- **Why:** The game is in a limited beta. Opening it up lets anyone play.
- **Details:** Remove the beta password from sign-up, allow login emails to any address (this needs Cloudflare's
  paid plan), add privacy policy and terms pages, and let players delete their account.

### FR-9: Team games
- **Status:** Needs design
- **Why:** Playing with friends against other teams. The Team option already shows (greyed out) when creating a game.
- **Details:** To work out: how teams are formed, shared victory, fortifying into a teammate's country, how cards
  work between teammates, and turn order.

## Rejected

Ideas the project leads decided not to build, kept here for history.

### FR-10: Alerts in the browser when the site is closed
- **Status:** Rejected
- **Why:** Browser alerts only show while a Revolution Game page is open. Real push notifications would arrive
  like a phone app's, with the site closed.
- **Details:** Uses the browser's push notifications. On iPhone this only works once the site is added to the
  home screen.
- **Reason:** Want to avoid the complexities of app installations on mobile devices. You can use a feature such
  as [ntfy](https://ntfy.sh) to handle smartphone alerts if desired.
