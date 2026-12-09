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

**Next number:** FR-26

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

### FR-15: A brand-new random map for each game
- **Asked by:** Zenonyx
- **Status:** Needs design
- **Why:** Every game on a never-before-seen map means nobody knows the best moves in advance, so each game feels
  fresh.
- **Details:**
  - When creating a game, you can choose to have a completely random map made just for that game. (This is
    different from the current **Random** option, which picks one of the existing maps.)
  - The map is generated when the game is created and belongs to that game only.
  - It plays roughly like the **Global Conquest** map: a similar number of countries (about 42) grouped into a
    similar number of continents (about 6) with continent bonuses, and a similar amount of borders and sea links
    between them.
- **To work out:** how country shapes are made and drawn so the map looks good and is easy to read; how continent
  bonuses are set so they're fair; how to make sure every map is playable (for example every country can be
  reached and no continent is too easy to hold); names for the countries and continents.

### FR-17: Click your attacking country again to let go of it
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** If you click the wrong country to attack from, it isn't obvious how to undo it.
- **Details:**
  - Today you can already switch by clicking a different one of your countries (it becomes the new attacking
    country), and once you've picked a target there's a **Change** button. But clicking the selected country again
    does nothing.
  - Clicking the selected attacking country again lets go of it: the highlighting goes away and you can pick any
    country to attack from. This is how fortifying already works.

### FR-19: Option to cash cards mid-turn after knocking a player out
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** Taking a knocked-out player's cards often gives you a set. Being able to cash it straight away and keep
  attacking makes eliminations more rewarding.
- **Details:**
  - How it works today: when you knock a player out you **do** take all their cards. But you can only cash in the
    middle of a turn if that leaves you with 10 or more cards, and then only until you're under 10. With fewer than
    10, any new set waits until your next turn.
  - New game setting, **"Cash any set after a knockout"** (checkbox, off by default so games play as they do now).
    When it's on, after taking a knocked-out player's cards you may cash any sets you hold, place those troops
    straight away, and carry on attacking.
  - Shown on the create-game page and in the game's settings box.

### FR-20: Show error messages in red
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** Messages saying you can't do something are easy to miss when they look like ordinary text.
- **Details:** Every message that says something can't be done or went wrong is shown in red, for example
  "No attacks left this turn.", which is currently small grey text.

### FR-21: A celebration when a game is won
- **Asked by:** Kaye
- **Status:** Requested
- **Why:** Winning a game can take days or weeks. The ending should feel like a big moment, not just a line of text.
- **Details:**
  - When a game is won, an animation plays over the map, such as fireworks.
  - A victory sound plays, in each sound pack (Bells and War), with the mute button respected as for other sounds.
  - Players who weren't watching when it happened see it the first time they open the finished game.

### FR-25: Spies to gather intel in fog-of-war games
- **Asked by:** Richard
- **Status:** Needs design
- **Why:** Adds some intelligence-gathering flavour to fog of war, without being anything too complicated. Players
  can learn about enemy territory over time instead of only seeing what's next to them.
- **Details:**
  - Each turn you can assign a spy to a country (region).
  - The longer the spy stays, the more intel it gathers, for example:
    - **After 1 turn:** shows the troop count in the country the spy is in.
    - **After 3 turns:** also shows the troop counts in the countries next to it.
    - And so on, building up the longer it stays.
  - Only matters in games with fog of war (Troops hidden or Full fog), since otherwise everyone already sees
    every troop count.
- **To work out:** how many spies each player gets; whether a spy can be in any country or only enemy ones;
  what happens to a spy when its country changes owner, or when the spy is moved (does its intel start again?);
  whether other players can find out about, or catch, a spy; what more a spy reveals after longer stays; and in
  Full fog, whether a spy also shows who owns the countries.

## Planned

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
