# Revolution Game — Rules Specification

This is the authoritative rules reference for the Revolution Game rebuild (25th Anniversary Edition). It is written for developers and AI assistants working on the codebase. When implementing or changing any feature, follow these rules exactly. If a rule here is ambiguous or missing, flag it rather than guessing.

---

## 1. Overview

- Turn-based, multiplayer strategy game played asynchronously in the browser.
- Players fight for control of a map made of countries grouped into continents.
- **Win condition:** a player wins when every other player (not on their team) has been eliminated. A player is eliminated when they own zero countries.
- A country must always contain at least 1 troop. A country can never have zero troops.

---

## 2. Players (accounts)

Accounts have **no password**. Players log in with a one-time code sent to their email.

Each player account has:

| Field | Notes |
|---|---|
| Name | Chosen at sign-up and shown to all players (unless the game is anonymous). **Players cannot change it** (§2.4) |
| Email | Required and unique: one account per email. Used for login codes and turn alerts. Players can change it (§2.3) |
| ntfy topic | Optional. Alerts are pushed to this ntfy topic (§13), on ntfy.sh or the player's own ntfy server |
| ntfy server and token | Optional: the player's own ntfy server, and an access token for it, stored encrypted (§13) |
| Alert settings | On/off for each alert type and method: email, ntfy or browser (§13). All on by default |
| Map colours | A colour palette, and patterns and shapes on or off (§13.3). Default palette, no patterns, to start |
| Admin | Yes/no. Admins can rename and ban accounts (§2.4) |
| Banned | Date and reason, if banned |
| Deleted | Date, if the player deleted their account (§2.6) |
| Last login date | Updated on each login |
| Number of logins | Incremented on each login |
| Stats | Games played, wins, losses (see §13) |

### 2.1 Names
- 3–20 characters: letters A–Z, digits, spaces, `-` and `_`.
- No leading or trailing spaces, and no two spaces in a row.
- Unique **ignoring upper/lower case** ("Kaye" and "kaye" can't both exist). The capitalisation the player typed is kept for display.
- Names of the form "Player" followed by a number (e.g. "Player 3", "player3") are not allowed, because anonymous games use them (§4.3).
- Names starting "Deleted player" are not allowed, because deleted accounts use them (§2.6).

### 2.2 Sign-up and login
- **Sign-up is open to anyone 13 or older.** The form says that signing up confirms this and agrees to the **Terms** (`/terms.html`) and **Privacy policy** (`/privacy.html`). Both are linked from the footer of every page.
- **Person check:** the sign-up form has Cloudflare **Turnstile** (an "are you a person?" check, usually invisible or one click). It is checked before anything else. Logging in never needs it. It needs both of its secrets (site key and secret); if either is missing, the check is skipped and the admin page says which.
- **New accounts per network:** at most **3 new accounts a day from one IP address**. Checked when sign-up is requested and again when the code is entered; more get "Too many new accounts have been made from your network today".
- **Sign-up:** the player enters a name and an email. A code is emailed to them. **The account is only created when they enter the code**, so nobody can claim a name with an email they don't control. If the name was taken by someone else in the meantime, sign-up fails at that point.
- If the email already belongs to an account, sign-up sends a **login code** for that account instead. The screen shows the same "check your email" message either way, so sign-up can't be used to find out which emails are registered.
- **Login:** the player enters their email and receives a code. Unknown emails get the same response, with no email sent. The page says so plainly ("If there's an account for *email*, we've sent it a code"), shows the address used, and offers Sign up for new players.
- **Codes:** 6 digits, valid for **10 minutes**, single use. A code is cancelled after **5 wrong tries**. Requesting a new code cancels any earlier unused one. Code requests are rate-limited per email address and per IP address.
- **Daily email limit:** the site can send a limited number of emails a day (Cloudflare's quota, set on the admin page). If it's used up, asking for a code says so and to try again after midnight UTC. The last tenth of each day's emails is kept for codes (§13).
- **Sessions:** after entering a code, the browser stays logged in for **30 days since the player's last visit**. Logging out ends that browser's session.

### 2.3 Changing email
- A logged-in player can change their email. A code is sent to the **new** address, and the change only happens when they enter it.
- The new address must not belong to another account.

### 2.4 Admins
- Admins are the project leads. The admin flag is set directly in the database; there is no UI to grant it.
- Admins can **rename** an account (for offensive or impersonating names). The new name follows §2.1, and shows in every game the player has played, including finished ones.
- Admins can **ban** an account, with a reason. A banned player can't log in and all their sessions end. Admins can unban.
- **In games a banned player is part of:**
  - Started games: they become **passive at once** (§11.3), like resigning. Their countries stay, get troops automatically, and must still be conquered. If it was their turn (or pick), play moves on. It counts as a loss (result "removed").
  - Lobbies they joined: they are taken out, and their seat reopens.
  - Lobbies they created: cancelled.
  - Unbanning doesn't undo any of this.
- Admins can set the **daily email limit** and who is **emailed when a new player signs up** (admin page → Email).
- Admins can **delete any game** (lobby, running or finished) from the list of games on the admin page, after confirming. It can't be undone, and everything from the game goes with it: its board, log and timers; its game chat, any direct chats started from it while it was anonymous, and the System messages about it; its dice rolls from the dice stats; and, if it had finished, the games played, won and lost it added to each player's stats. Anyone with the game open is sent back to the games menu.

### 2.5 Active players and the players page
- A player is **active** if, in the last **15 minutes**, they **loaded a page** (opening or reloading one, following a link, or going Back or Forward), **made a move** or **sent a message**. Clicking, typing, scrolling or switching back to a tab that was already open doesn't count, and neither does a tab left open on its own (background board checks and the chat connection aren't actions). The Players page badge and "don't alert me while I'm active" (§13) both use this. Admins can change the 15 minutes on the admin page (1–1440). This is separate from the game's 15-minute idle lock (§11.2), which stays 15 minutes.
- **Players page** (`/players.html`, "Players" in the top bar): every player except banned and deleted ones, with a green **Active** badge, or when they were last active; games played, won, lost and win %. Active players are listed first; any column can be sorted. Clicking a name starts a direct chat (§13.1). You always show as active on this page, since opening it is an action.


### 2.6 Deleting your account
- A player can delete their account under **Preferences → Delete your account**. A code is emailed to the account's address, and the account is only deleted when they enter it. It can't be undone.
- **What happens:**
  - Games in progress: they **resign** (passive at once, §11.3), as if they had pressed Resign. In tournaments they withdraw (§17); tournaments still in sign-up drop them.
  - Lobbies they joined: they are taken out and their seat reopens. Lobbies they created: cancelled.
  - Their messages are removed, as if they had deleted each one (§13.1), and their System messages, blocks and read marks go.
  - Their email, alert settings, ntfy topic, server and token, and login times are erased; all their sessions end and any unused codes are cancelled.
  - The account becomes **"Deleted player *N*"** (*N* is its number) everywhere: finished games, game logs, results, ratings and tournament records keep it under that name, so other players' games still make sense. It no longer appears on the Players page, Leaderboard or player search, and can't log in.
  - Their old name is **free** for anyone to sign up with.
- Admins can't rename a deleted account.

---

## 3. Game configuration

Games are created with a fixed configuration. **Once created, a game cannot be edited.** This prevents exploits where a creator changes settings right before the game starts. A player joining a game can rely on the config they see being the config they play.

| Setting | Values | Default |
|---|---|---|
| Game name | Required. 3–40 characters; extra spaces are trimmed. Doesn't have to be unique | — |
| Style | Single. Team is shown but greyed out (pending feature, §14) | Single |
| Turn mode | Sequential / Non-sequential | Sequential |
| Skip timer (sequential only) | Days, fractions allowed (0.5 = 12 h), min 1 hour, max 30 | 7 |
| Turn timer (non-sequential only) | Days, fractions allowed, min 1 hour, max 14 | 7 |
| Max consecutive skips | 0–10 (0 = never remove) | 3 |
| Map | One specific map, or Random | Random |
| Dice | 1D6 / 1D12 / 1D100 / Random | 1D6 |
| Country assignment | Random deal / Players pick (snake draft) | Random deal |
| Min players | 2–10 | 4 |
| Max players | 2–10, must be ≥ min and ≤ the selected map's max players | 4 |
| Attacks per turn | 1–100 | 10 |
| Fortifications per turn | 1–100 | 3 |
| Adjacent fortifications only | Checkbox | Unchecked |
| Min reinforcements | 1–100 | 3 |
| Starting troops (per country) | 1–25 | 3 |
| Armies per set (first set's value) | 1–25 | Per map (see below) |
| Card increment | 0–25 | 2 |
| Max card increases (0 = no cap) | 0–25 | Per map (see below) |
| Card country bonus (troops per matching card) | 0–10 | 2 |
| Starting cards | 0–5 | 0 |
| Cash any set after a knockout | Checkbox (§9) | Unchecked |
| Fog of war | Off / Troops hidden / Full fog | Off |
| Anonymous | Checkbox | Unchecked |
| Do not allow spectators until finished | Checkbox | Unchecked |

Notes:
- **Random map** is resolved when the game starts. It picks only from maps whose max players is at least the number of players in the game.
- **Random dice** is resolved once when the game starts and stays fixed for the whole game.
- **Card defaults follow the map**, from the 2001 site's config. Picking a map in the create form fills them in; the creator can still change them.

  | Map | Armies per set | Increment | Max increases | Country bonus |
  |---|---|---|---|---|
  | Global Conquest | 5 | 2 | 5 | 2 |
  | Canadian Separation | 5 | 2 | 5 | 2 |
  | Henon Harga | 3 | 2 | 4 | 2 |
  | Shapes | 5 | 2 | 5 | 2 |
  | United States of Advertising | 7 | 2 | 4 | 2 |
  | Random | 5 | 2 | 5 | 2 |

---

## 4. Lobby and game start

1. The creator creates a game and **automatically joins it** (slot 1).
2. The game sits in the lobby until it starts.
3. Other players may join any open slot. Players **other than the creator** may leave the lobby before the game starts, which reopens their slot.
4. The **creator cannot leave** their own lobby. They can only cancel the game.
5. The game **starts automatically** when all max-player slots are filled.
6. Once at least min players have joined, the **creator may start the game early**.
7. A lobby that has not started within **30 days** of creation expires and is deleted.
8. Cancelling a lobby deletes it.
9. A player can have at most **10 open lobbies they created** at once.
10. Seats are numbered by join order. When someone leaves, the next player to join takes the lowest free seat.

### 4.1 When the game starts
1. Resolve Random map and Random dice, if chosen.
2. **Turn order is randomised** once and stays fixed for the whole game.
3. Assign countries (see §4.2).
4. Every country receives **starting troops** (the config value) once it is assigned.
5. Shuffle the deck and deal **starting cards** randomly to each player.
6. The first player in turn order begins a normal turn (all four phases).

### 4.2 Country assignment
- **Random deal (default):** countries are shuffled and dealt round-robin in turn order. Some players may receive one more country than others.
- **Players pick (snake draft):** players pick unclaimed countries one at a time in snake order based on turn order (1, 2, 3 … N, N … 3, 2, 1, 1, 2 …), until every country is claimed.
  - Each pick has a timer equal to the game's skip timer (sequential) or turn timer (non-sequential).
  - If the timer expires, an unclaimed country is picked at random for that player.
  - The game page explains the snake order (with the players' names), says when you pick twice in a row, and shows the next 8 picks.

### 4.3 Anonymous games
- All player names are replaced with "Player 1", "Player 2", etc. The number is the order in which players **joined** the game, not turn order.
- This applies everywhere in the game, including chat and the game log.
- When the game ends, real names are revealed in brackets beside the anonymous names, e.g. "Player 2 (Kaye)".

---

## 5. Turn structure

Each turn has four phases, in this order:

1. **Cash cards**: optional, unless the player holds 10 cards (§8.4). **Every turn starts here**, even with fewer than 3 cards or no set to cash; the game never skips it by itself. With no set to cash, the turn box says so and shows only the Next Phase button.
2. **Reinforce**: mandatory. All reinforcements must be placed before moving on.
3. **Attack**: optional, can be skipped entirely.
4. **Fortify**: optional, can be skipped entirely.

**The game never moves to the next phase by itself; the player does**, with one button that's always in the **bottom right of the turn box**: **Next Phase: Reinforce** (cards), **Next Phase: Attack** (reinforce; greyed out until every troop is placed), **Next Phase: Fortify** (attack; greyed out while a cash, placement or move-in is pending), and **End turn** (fortify, the last phase). Timers (§11) still end a turn wherever it is.

---

## 6. Reinforcements

Reinforcements are calculated at the start of the reinforce phase:

```
reinforcements = minReinforcements
               + floor(countriesOwned / 3)
               + sum(continent bonuses for every continent fully owned)
               + armies from cards cashed this turn
```

- Min reinforcements is **always added**. It is not a floor.
- Card country bonuses (§8.3) are placed separately on their specific countries and are not part of this pool.
- Reinforcements can be **split across any countries** the player owns, in any amounts.

---

## 7. Attack

### 7.1 Procedure
1. Select a **source** country you own, with at least 2 troops.
2. Select a **destination** country that is **adjacent** to the source and owned by another player.
3. Choose the number of attacking troops: **1–3, default 3**. The **number of attacker dice equals the troops chosen**. The source must have at least *chosen + 1* troops, because 1 troop always stays behind.
4. The defender rolls **2 dice if the defending country has 2 or more troops**, otherwise 1.
5. Sort both sides' dice from highest to lowest and compare in pairs: highest vs highest, then second-highest vs second-highest. The number of comparisons is min(attacker dice, defender dice).
6. For each pair, the higher die wins. **The defender wins ties.** Each lost comparison removes 1 troop from the losing side.
7. The UI lets the player repeat the same roll with one click, as long as they still have enough troops.

### 7.2 Dice types
1D6, 1D12 and 1D100 all use exactly the same rules. Only the die size differs.

### 7.3 Attack limit
- Each game has a limit on **attacks per turn**.
- **One attack** = an unbroken series of rolls on the same source → destination pair.
- The attack ends when the attacker stops, switches to a different source or destination, conquers the country, or can no longer roll.
- Coming back later in the same turn to attack the same pair again **counts as a new attack**.

### 7.4 Conquest
- When the defending country reaches 0 troops, the attacker takes ownership.
- The attacker must move troops in: **at least the number of dice used in the final roll**, and at most *source troops − 1*.
  - The minimum is moved in straight away, so a country is never empty. The player then chooses how many more (0 up to the maximum) to move, before doing anything else.
- A player who loses their last country is **eliminated** (§9).

### 7.5 Card award
At the end of the attack phase, a player who conquered **at least one country** this turn draws **exactly 1 card**, no matter how many countries they took.

---

## 8. Cards

### 8.1 Deck
- Each map defines **3 card types**, each with a name and a picture.
- The deck is **finite: one card per country**. Each card shows a country and one of the 3 types.
- **Which country gets which type is shuffled at the start of each game**, split as evenly as possible (each type gets a third of the countries, ±1).
- Cashed cards go back into the draw pile, which is then reshuffled.
- If the draw pile is empty when a card is due, no card is awarded.

### 8.2 Sets
A set is 3 cards that are either:
- **three of the same type**, or
- **one of each type**.

There are no wildcards.

### 8.3 Cashing a set
- The armies a set is worth depend on how many sets have been cashed **in the whole game so far, by any player** (global escalation):
  ```
  increases = setsCashedSoFarInGame, capped at maxCardIncreases (no cap if 0)
  setValue  = armiesPerSet + cardIncrement × increases
  ```
  Example with Global Conquest defaults (5, +2, max 5 increases): 5, 7, 9, 11, 13, 15, 15, 15, …
- **Country bonus:** for **each** card in the set whose country the player owns, add *card country bonus* troops (default 2) **to that specific country**.
- Cash value goes into the reinforcement pool (§6).
- **On the game page**, picking cards to cash highlights each picked card's country on the map in yellow, so the player can see which ones they own (and get the country bonus for) before cashing.

### 8.4 Hand limit
- A player holds 0–10 cards.
- A player may wait to cash a set, as long as they hold **fewer than 10 cards**.
- With **10 cards** at the start of the turn, the player **must cash** before reinforcing, and keep cashing until they hold fewer than 10.
- Reaching 10 with the card earned at the end of the attack phase (§7.5) is allowed. The forced cash happens at the start of the player's next turn. Only an elimination (§9) forces a cash in the middle of a turn.
- A hand can hold more than 10 cards for a moment after taking an eliminated player's cards (§9), until the forced cashes bring it under 10. With 10 or more cards of only 3 types, there's always a valid set.

### 8.5 Starting cards
Each player is dealt *starting cards* at random from the deck when the game starts.

---

## 9. Elimination

- A player is eliminated when they own no countries.
- The eliminating player **takes all of the eliminated player's cards**.
- If this brings their hand to **10 or more**, they **must cash immediately**, in the middle of the attack phase, until they hold fewer than 10. The resulting armies (and any country bonuses) are placed **immediately** on their own countries, then the attack phase continues.
- **Cash any set after a knockout** (game setting, off by default): after taking the knocked-out player's cards, the eliminator may also cash **any** sets in their hand, even with fewer than 10 cards, whether or not the set uses a taken card. The chance comes **straight after the knockout** (once any move-in, §7.4, is chosen) and ends with their **next attack** or the end of the attack phase; another knockout in the same turn opens it again. The troops (and any country bonuses) are placed straight away, then the attack phase goes on. The card earned for conquering (§7.5) still arrives at the end of the attack phase, so it can't be cashed this turn. With the setting off, a set waits for the next turn unless the hand has 10 or more cards (above).
- Immediate cashes count toward global set escalation.
- Eliminated players lose the game and keep read access to it (as spectators).

---

## 10. Fortification

- Select a source country, a destination country you own, and a number of troops. You may move up to *source troops − 1*.
- **Each move counts as 1 fortification** toward the per-turn limit.
- Troops moved earlier in the turn **may be moved again**. Only the limit restricts this.
- **Adjacent fortifications only = checked:** the destination must be directly adjacent to the source.
- **Adjacent fortifications only = unchecked:** the destination must be connected to the source by a continuous path of countries the player owns. Movement can never jump to a country that isn't connected through adjacency.

---

## 11. Turn modes and timers

### 11.1 Sequential (default)
- Players take turns one at a time in turn order.
- Each turn has a **skip timer** (days, max 30). If it runs out before the player finishes:
  - The player's turn is **auto-reinforced**. Reinforcements are placed randomly on their countries. Forced cashes at 10 cards are done automatically.
  - Attack and fortify are skipped, and play passes to the next player.
- **Consecutive skips:** if a player is skipped *max consecutive skips* times in a row (config 0–10, default 3, 0 = never), they are **removed** and become a passive player (§11.3).
- **What counts as a skip:** a turn that runs out of time **only counts as a skip if the player did nothing** in it. If they had already cashed, placed, attacked or moved, the timer still ends the turn (leftover troops are placed randomly, a pending move-in keeps the minimum, and a card earned in the attack phase is still awarded), but it is not a skip. Any turn the player plays resets their skip count to 0.

### 11.2 Non-sequential
- Play happens in **rounds**. In each round, every active player gets **exactly one turn**, in any order.
- **Only one player can play at a time.** Starting a turn **locks the board** until that turn ends.
- **Idle lock timeout: 15 minutes.** If the active player does nothing for 15 minutes, their turn ends and the lock is released. Anything already done stays done. Unplaced reinforcements are placed randomly.
- The round ends when every player has played, or when the **turn timer** (days, max 14) expires.
- Players who did not play before the turn timer expired are **auto-reinforced**, as in sequential mode, and this counts as a skip.
- An idle timeout (or the round timer running out mid-turn) ends the turn and **counts as having played** this round. As in §11.1, it's a skip only if the player had done nothing.
- If the last player the round is waiting for resigns, the round ends straight away.
- The skip limit applies in the same way.

### 11.3 Resigned or removed (passive) players
- A player may **resign** at any time.
- Resigned players and players removed for skipping become **passive**. They keep their countries and cards.
- Passive players are **auto-reinforced every turn** (sequential: when their turn comes round, immediately; non-sequential: at the end of each round). Forced cashes at 10 cards are done automatically. They never attack or fortify.
- Passive players must still be **conquered** before another player can win.
- A resigned or removed player counts as a loss in stats.
- **No active players left:** if every remaining player is passive, the game **ends with no winner**, and everyone gets a loss.
- During a draft, a passive player's picks are made at random, straight away.

---

## 12. Visibility

### 12.1 Fog of war (config)
| Mode | What a player sees |
|---|---|
| Off (default) | Owner and troop count of every country |
| Troops hidden | Owner of every country. Troop counts only on countries they own and countries adjacent to them |
| Full fog | Owner and troop count only on countries they own and countries adjacent to them. All other countries show neither. The turn order box shows each player's **visible countries** (how many of their countries you can see) and no card counts |

- Game log entries (§13) are filtered to what the viewer is allowed to see. Entries about the viewer (their own moves, and attacks on or conquests of their countries) are always shown in full. When another player cashes a set, they see the value but not which cards. When the game ends, the fog lifts for everyone.
  - **Troops hidden:** a player also sees other entries about a country they can currently see.
  - **Full fog:** other players' turns show only the outline: the turn starting (and so the previous one ending), new rounds, knockouts, the winner, resigns, skips, removals and timeouts, and cards earned and cashed (value only). Their placements, attacks, conquests, move-ins and fortifications are left out, even next to the viewer's countries. Draft picks follow the Troops hidden rule.
  - Replays (§13) follow the same rules, so in full fog another player's turn often has nothing to replay; a turn gets a **Replay** button only if something in it happened on the map.

### 12.2 Cards
Players can see how many cards each opponent holds, but **not the card types or countries**. In **full fog** games they can't see opponents' card counts either, until the game ends.

### 12.3 Spectators
- Any logged-in player can spectate any game, unless *Do not allow spectators until finished* is checked. Then spectating is only possible once the game has finished.
- In fog games, spectators see the board **fogged as if they were a player owning no countries**, until the game ends.

---

## 13. Communication, log, alerts and stats

- **Messages and chat** — one message system, split into **channels** (§13.1).
- **Game log**, per game: dice results, conquests, eliminations, card cashes, reinforcements, fortifications, skips and resignations.
  - Grouped by turn: each "Mark's turn" (with its round and number of events) opens and closes to show what happened in it, oldest first. The latest turn with something in it starts open. Lines that aren't part of a turn (the game starting, a new round, picks in a draft, the winner) stand on their own. Turns are listed newest first.
  - Pointing at a line (or tapping it, on a phone) highlights its countries on the map in yellow; pointing at a turn's heading highlights all the countries in it.
- **Continent legend** (under the map on the game page): every continent of the map with its bonus (§6), biggest bonus first, and who holds it when one player owns all of it (and the fog lets you see that). Pointing at a continent (or focusing it with the keyboard) highlights its countries on the map in yellow; clicking it (or Enter) keeps it highlighted until clicked again.
- **Replays** (in the game log): each turn's heading has a **Replay** button that plays that turn back, and the top of the log has **Replay since my last turn**, which plays back what other players did since your last turn (players only, once the game is under way; it fetches turns older than the log keeps). A replay goes step by step on the map: each step highlights its countries in yellow, with an arrow for attacks and moves and a line saying what happened. Repeated rolls on one attack (and the conquest) are one step. It takes at most about 20 seconds, never plays by itself, and has Pause, Previous, Next and Close. It follows fog of war like the log, and plays the step's sounds (§13.2). The map shows the board as it is now; the replay doesn't rewind it.
- **Celebration** (when a game is won): fireworks over the map, with a banner saying who won ("Mark wins!", or "You win!" for the winner), and the sound pack's **victory** sound (§13.2). Everyone who opens the game sees it: the winner, the other players and spectators. It plays by itself **once per account**: straight away for anyone watching when the game ends, otherwise the first time they open the finished game (games won before 0.25.0 don't start it by themselves). Clicking, Close or Escape ends it early; with reduced motion turned on in the device's settings, the banner shows without fireworks. Finished games have a **Celebrate again** button. A game that ends with no winner has no celebration.
- **Alerts** are sent when it's your turn (or a new round starts in non-sequential, or it's your pick in a draft), when a game you joined starts, when a game you're in ends, and, to its creator, when someone joins a game you created ("Mark joined Weekend Game (2 of 4 seats filled)"; in anonymous games "A player joined…").
  - Alerts that happen together for one player (e.g. "game started" + "your turn") are merged into one message.
  - Each email links to the game. Banned players get no alerts.
  - **Email limit:** once the day's emails reach 90% of the site's daily limit (§2.2), alert emails stop until midnight UTC, to keep the rest for login codes. The alerts still appear in Messages, and ntfy and browser alerts still go out.
  - **ntfy failures are never silent.** Only a 2xx answer counts as delivered. Too many requests (429), a server error (5xx) or no answer is retried once after a short wait (the server's Retry-After, at most 10 seconds); other refusals (e.g. 401/403 for a missing or wrong token) aren't. If it still fails, it's logged, and the preferences page shows "Your last ntfy alert didn't arrive", when and why, until an alert or a test gets through or the ntfy settings change. For 429 it explains that ntfy.sh limits messages from servers shared by many sites (Cloudflare's), that a free ntfy.sh account doesn't change that (ntfy.sh only gives an account its own allowance on a paid tier), and that a paid ntfy Pro access token, the player's own ntfy server, or email alerts avoid it. "Send a test" goes the same way as real alerts and reports the same reason.
  - **Quiet while active** (preference, off by default): no email or ntfy for these alerts or for direct messages while the player is active on the site (§2.5). They still appear in Messages.
- **In-game inactivity alert** (on/off per method in the alerts grid; how early is a setting, 1–60 minutes, default 5): when you're about to time out in your turn, you get an email, an ntfy push and/or a browser notification (whichever are on), and a System message. It's sent once per timeout, even while you're active, and covers:
  - the turn, round or draft-pick timer, for any player the game is waiting on;
  - in non-sequential games, the 15-minute idle lock for the player holding it (at most 14 minutes before, since every move restarts it).
- **Countdown:** for the last **5 minutes** before your turn times out (either timer above), the game page shows a bold red countdown in the top bar, and the tab title flashes with the time left.
- **Live updates:** the game page keeps a WebSocket open, so other players' moves and chat messages show up straight away. If the connection drops it reconnects by itself, and the board is also checked now and then as a safety net (every few seconds while there's no connection).
- **Version and Changes page:** every page ends with "Revolution Game" and the version (semantic versioning; 1.0.0 was the release that opened sign-up to everyone), linking to the **Changes** page (`/changes.html`, also in the top bar). It lists each version, newest first, with what's new, improved or fixed, written for players. How versions are chosen is in AGENTS.md → Versions.
- **Whose turn:** the games menu shows "Your turn" and a **Play turn** button on games waiting for you (others show whose turn it is and a **View** button). Games waiting on you are listed first. The game page shows the same at the top. **Filters** (above the list, remembered in that browser): **Your Games** or **All Games** (every game on the site, with View buttons; spectating rules still apply), then **Current Games** (lobbies and games being played, the default), **Finished Games** or **All Games**, then, when there are any, a **Tournament** (one open or running tournament's games, or All). Under "No open games right now" there's a **Create a game** button. The games menu keeps itself up to date: it refreshes as soon as a notice about one of your games arrives (like the Messages count), as soon as you come back to the tab, and every 30 seconds while you're looking.
  - When it isn't your turn, the game page says whether the game is **waiting for them to start** ("Waiting for Mark to start their turn") or their turn is **in progress** ("Mark is playing their turn (attacking)"). In sequential games a turn has started once the player has done anything in it; in non-sequential games, once they've taken the board. Non-sequential games also list who still has to play this round.
- **Dice stats** (public page, `/stats.html`): every die rolled in every game is added to site-wide totals, by dice type. The page shows the exact per-roll odds of each matchup (attacker 1–3 dice vs defender 1–2, for 1D6, 1D12 and 1D100) next to the actual results, how often each face comes up, and how often dice in one roll match. Rolls are added once each attack phase ends; rolls from games played before the stats existed are counted once, the first time each game is opened.
- **Alerts on the preferences page** (one **Alerts** section, saved with one button):
  - Shows the email address alerts go to, and an optional **ntfy topic** (on ntfy.sh). An empty topic means no ntfy alerts. Topics are 1–64 letters, digits, `-` and `_`. Anyone who knows a topic can read it, so there's a "make a random topic" button and a "send a test" button (at most one test per 30 seconds).
  - **Own ntfy server** (under "Use your own ntfy server"): its address, which must be `https://` and reachable from the internet (no local names or private addresses; empty or ntfy.sh means ntfy.sh). Optionally an **access token**, for servers that need a login to post; it's sent as `Authorization: Bearer …`. The token is stored encrypted, never shown or sent back to the browser, and only sent to the server it was saved with: changing the address forgets it, and ntfy messages don't follow redirects. A checkbox removes it.
  - A **grid** of every alert type (my turn, game started, game ended, someone joined my game, direct message, about to time out) against every method (email, ntfy, browser), with a checkbox in each cell. All on by default. Each method only carries the alerts turned on for it.
  - **Browser** alerts are notifications shown by the site itself, so they pop up while any Revolution Game page is open in a tab (even in the background), but not when the site is closed. Each browser has to allow them once (a button under the grid). With several tabs open, each alert shows once; nothing pops up in the tab you're looking at. They're not affected by "don't alert me while I'm active".
  - Below the grid, settings for all alerts: "don't alert me while I'm active" (email and ntfy only) and how many minutes before a timeout the inactivity alert comes.
- **Preferences page:** name (read-only), change email (§2.3), alerts (above), blocked players, map colours (§13.3), sound pack (§13.2).
- **Player stats:** games played, wins, losses, a **rating** and a **Leaderboard** (§13.4), and a trophy 🏆 for each tournament won (§17).

### 13.1 Messages and chat

One message system for the whole site. Every message belongs to a **channel**:

| Channel | Who's in it | What's in it |
|---|---|---|
| **Game** (one per game) | Everyone seated in the game, plus anyone who has posted in it | Chat about the game. Anyone who can open the game page can read and post: players and spectators, and anyone looking at an open lobby. In "no spectators until finished" games, only players while it's on. |
| **System** (one per player) | Just that player | Notices: your turn, your draft pick, game started, game over, a new round started (non-sequential games only), someone joined your game, **admin announcements** and **new versions** (sent to every player), and a **welcome** message when you sign up. Read-only. |
| **Direct** (one per pair of players) | The two players | Made the first time either one messages the other. Anyone can message anyone. |

- **Messages drawer**, on every logged-in page: a **Messages** button, an envelope icon at the far right of the top bar (on phones, beside the title), with the unread count as a badge on it, opens it. Hovering it (and screen readers) says "Messages".
  - It shows **all messages from all your channels in one list**, oldest at the top, each with its **channel and time** in front of it. Clicking a message's channel shows only that chat.
  - A **filter** drop-down lists all your channels (with unread counts) to focus on one. To reply, pick a chat in the filter; the System channel can't be replied to.
  - **New chat** finds a player by name and opens your direct chat with them. Clicking someone's name on a message does the same.
  - Opening a chat marks it read. Alert emails link straight to the chat (`/menu.html?chat=<id>`).
  - **Playing reads your turn notices:** when you make a move in a game, that game's unread "your turn" System notices ("It's your turn…", "Round N … has started", "It's your pick…", and the about-to-time-out ones) are marked read, and the unread count on every open page updates. Other System messages stay unread. A notice your move causes (such as a new round starting) stays unread.
- **Game chat beside the board:** the game page shows that game's chat next to the board (in a lobby, beside the settings). Game events are **not** posted in chat; they stay in the game log.
- **Anonymous games (§4.3):** players show as "Player N" in the game chat until the game ends. A direct chat started from an anonymous game (by clicking "Player 3") is a **separate** chat, shown as "Player 3 (Game name)" on both sides and in its alerts, so it never reveals who they are. When the game ends it shows the real name: "Mark (Game name)".
- **Editing and deleting:** you can edit your own messages (they show "(edited)") and delete them ("Message deleted."). Admins can delete any message ("Message removed by an admin."). A deleted message's text is gone for good.
- **Blocking:** from a direct chat, **Block** the other player. They can't send you direct messages, and you don't see their messages anywhere, including game chats. You can't message someone you've blocked until you unblock them. The preferences page lists who you've blocked (anonymous players by the "Player N (Game)" name you knew them by), with an Unblock button.
- **Direct message alerts:** a new direct message sends an email and/or an ntfy push, as set in the alerts grid. There's **at most one alert per chat until you've read it**. Game chat and System messages don't send alerts (System notices have their own email alerts, above).
- **Limits:** messages are 1–1000 characters; at most 20 messages a minute per player.
- **Admin announcement:** on the admin page. Goes to every player's System channel, shown as "Announcement: …".
- **New versions:** every new version (§13, Version and Changes page) is announced to every player who isn't banned, in their System channel, within an hour of going live: "Revolution Game 0.22.0 is out.", up to 3 highlights from the Changes page (new things first, then improvements, then fixes), "…and N more" if there are more, and a link to the Changes page. Versions released in the same hour share one message. It's an unread message only: no email, ntfy or browser alert. (The first time this ran, only the version then current was announced.)
- **Welcome:** a new player's first System message welcomes them and links to the **Getting Started** page (`/getting-started.html`), which explains how to play for someone who has never played a game like this. Getting Started is public, and also linked from the homepage and the games menu.

### 13.2 Sounds

- The site plays short sounds for: **each attack roll** (one sound per result), **your turn** (or your draft pick, or a new non-sequential round), **a new message**, **a new card**, a quiet **click when you select a country**, and a **victory** sound with the celebration of a won game (§13).
- Roll results are named from the attacker's side as *troops the defender lost – troops you lost*: **2–0, 1–0, 1–1, 0–1, 0–2**. Better results sound more positive. Only the player who rolled hears it.
- Players choose a **sound pack** on the preferences page, or **Off**. Packs: **Bells** (default; short, quiet chimes) and **War** (gunfire, shells, bugles). Every pack has the same ten sounds (`public/sounds/<pack>/`), built by `design/sounds/build_sounds.py`; all are synthesised, so there are no samples to license.
- The choice is saved **in the browser**, not the account, so a player can have sound on one device and off on another.
- **Mute:** a speaker button at the top right of every logged-in page, just left of Messages, mutes and unmutes all sounds. It doesn't change the sound pack, so unmuting brings the same sounds back. Muting stops any sound playing, and lasts (in that browser, for every tab) until unmuted. The preferences page's listen buttons still play while muted. With the pack set to **Off**, the speaker shows as muted and links to the preferences page.
- Your-turn sounds come from the System notice (any logged-in page) and from the board (game page). Each event plays **once**, even with several tabs open. Notices that arrive together (game started + your turn) make one sound.
- The click plays only when the country is a valid choice for the phase you're in: a country to place troops on (reinforce, or card bonuses after cashing), an attack source or target, or a fortify source or destination. Clicking a country that can't be used, or clicking your attack or fortify source again to let go of it, makes no sound.
- **Replays** (§13) play sounds too, in the player's pack, as each step shows: the **last roll** of each attack, a **click** for placing or moving troops, and a **card** sound for an earned card or a knocked-out player's hand. Rolls are heard from the attacker's side, except attacks on you, which are heard from yours (so 0–2 for you sounds bad). No turn or message sounds in a replay.
- No message sound for a chat you're looking at (the open drawer chat, or the game chat beside the board), or for your own messages.
- Browsers may block sound until the player has clicked somewhere on the page; until then sounds are skipped.

### 13.3 Map colours

- Each player is shown in one of ten colours, by turn order. Players choose the **palette** those colours come from on the preferences page, for **all their games**. It's saved with their account, and **only changes what they see**: everyone else sees their own choice.
- Palettes: **Default** (every player starts with it), **Protanopia** and **Deuteranopia** (the two red-green types), **Tritanopia** (blue-yellow), and **No colour** (ten greys). The colour-blind palettes were picked by simulating each type so that all ten colours stay as far apart as possible, for normal vision too, and stand out from every map's sea (`public/js/board.js` has the colours and how they were chosen).
- **Patterns and shapes** (on/off, off to start; always on with No colour): each player's countries get a pattern over their colour (plain, stripes both ways, horizontal or vertical stripes, dots, grid, crosshatch, checks, zigzag), and their troop badges a shape (circle, square, diamond, triangle, hexagon, pentagon, upside-down triangle, plus, pill, star), in the same order as the colours. The player list on the game page shows each player's colour, pattern and shape.
- **Every country a player owns is exactly their colour** in every palette except Default. Default blends in a touch of each country's own map colour, so neighbouring countries of one player stand apart; with the other palettes that blending could make one player's countries look like two players, so it's off. Fogged countries are one flat grey too.
- Troop numbers are black or white, whichever reads better on the badge's colour.
- The preferences page shows each palette as a strip of all ten players (country tile and troop badge), with patterns and shapes when they're on, and saves as soon as a choice changes.

### 13.4 Ratings and the Leaderboard

- Every player has a **rating**, starting at **1500**, worked out with **pairwise Elo**. Each finished game counts as head-to-head results between every pair of its players: the winner beat everyone, and a player who went out later beat everyone who went out earlier. Going out means being knocked out, resigning, or being removed for skipping (or banned), whichever came first, so resigning counts as being knocked out at that moment.
- For each pair, the expected score is 1 / (1 + 10^((their rating − yours) / 400)). A player's change is K / (players − 1) × the sum of (actual − expected) over their opponents, so a 10-player game doesn't count nine times over. **K is 40** for a player's first 10 rated games, then **20**.
- **Every finished game is rated, tournament or not, except games that end with no winner.** A game is rated as it ends. Each player's game-end message says how their rating changed ("Your rating: 1500 → 1520 (+20)."), and so does the game-over panel.
- **Leaderboard** (`/leaderboard.html`, in the top bar): players with at least **5 rated games** and one in the last **60 days**, highest rating first, with games, wins, win % and a line of their last 10 ratings. A player who stops playing drops off, keeping their rating, and comes back with their next rated game. Below 5 rated games, a rating shows with a "?" (provisional).
- Ratings also show on the Players page (a sortable column) and beside names in lobbies and games. Anonymous games hide them until the game ends, since a rating could give a player away.
- **Admins:** **Recalculate ratings** (admin page) works out every rating again by replaying every rated game in the order they finished; it also finds the places of games that finished before ratings existed, from each game's log. Deleting a finished game recalculates all ratings without it.

---

## 14. Team mode (placeholder)

Team mode is a **pending feature**. It is shown in game config but cannot be selected yet. The win condition already reads "eliminate all players not on your team". Everything else is still to be designed: team formation, shared victory, fortifying into a teammate's country, card handling and turn order.

---

## 15. Maps

There are five maps:
1. Global Conquest
2. Canadian Separation
3. Henon Harga
4. Shapes
5. United States of Advertising

Map data (countries, shapes, adjacency, continents and bonuses) is in `maps/*.json`; see MAPS.md. Each map has 3 card types, from the 2001 site's config:

| Map | Card types (picture file) |
|---|---|
| Global Conquest | Gun (gun.gif), Knife (knife.gif), Grenade (grenade.gif) |
| Canadian Separation | Beaver (beaver.gif), Canoe (canoe.gif), Hockey (hockey.gif) |
| Henon Harga | DNA (dna.jpg), Life (life.jpg), Logic (logic.jpg) |
| Shapes | Euler (eulercard.jpg), Gauss (gausscard.jpg), Newton (newtoncard.jpg) |
| United States of Advertising | Fast Food (fastfood.gif), Obesity (fatman.gif), Prison (prison.gif) |

Card names, pictures and default card values are in `src/maps.ts`. The pictures are the 2001 originals (`design/cards/original/`), restyled to the site's palette by `design/cards/build_cards.py` into `public/img/cards/*.webp`. The table above lists the original file names. Which country has which card type is not fixed; it's shuffled each game (§8.1).

---

## 16. Technology

- Open-source project under **AGPL-3.0**, with joint BDFLs **Kaye Pasenau** and **Mark Baumback**.
- Domain: **revolutiongame.com**.
- Recommended stack:
  - **TypeScript** on **Cloudflare Workers**.
  - **D1** (SQLite) for accounts, lobbies, stats and finished games.
  - **Durable Objects** with SQLite storage, one per active game. These hold the authoritative game state, the non-sequential turn lock, and timers via alarms (skip, turn, idle and draft timers). They also hold the game page's WebSocket connections, for live board updates and that game's chat.
  - A **ChatHub** Durable Object per player holds the WebSockets of that player's open tabs, so their messages arrive instantly on every page. Messages themselves are stored in D1.
- All game rules are enforced **server-side**. The client only sends intents, for example "attack X from Y with 3".
- All randomness (dice, shuffles, random picks) happens **on the server** using a cryptographically secure RNG.

---

## 17. Tournaments

Admin-organised tournaments (FR-3). The player-facing version of these rules is the **Tournament rules** page (`/tournament-rules.html`).

### 17.1 Creating and signing up
- An admin creates a tournament (Admin → Tournaments → Create a tournament) with a name, a description, a **format** (§17.3), a game or group size, a number of **places** that fits the format, a **sign-up deadline**, and **one set of game settings** used for every game. Tournament games are **never anonymous**. Creating it announces it to every player in their System messages.
- Any player can sign up while sign-up is open, and leave again until it closes. Sign-ups are kept **in order**: the first *places* are in, the rest are the **waiting list**, which everyone can see. Leaving moves the waiting list up.
- Admins can **extend sign-up**, **start early** (once enough have signed up for the smallest tournament that fits), or **cancel** a tournament that hasn't started.

### 17.2 Starting
- Sign-up closes at its deadline (checked every 5 minutes) or when an admin starts early.
- If fewer players signed up than there are places, the tournament plays with **the most players that fit its format**, taken in sign-up order; the rest don't play (they're told). Elimination may use smaller games, down to the game settings' minimum players ("smallest game"), as long as every game in a round is the same size; a tie goes to bigger games. If not even the smallest tournament fits, it's **cancelled**.
- Everyone who signed up gets a message saying whether they're in.

### 17.3 Formats, seeding and moving on
- **Seeding:** players are ranked by rating (§13.4) at the start, then sign-up order, and spread across first-round games or groups by snaking (1, 2, 3, 3, 2, 1, …), so the strongest start apart.
- **Elimination:** games of the same size (*size*, *size*², … players). **Each game's winner goes through**; everyone else is out. A next-round game starts as soon as the games that feed it have finished. The final's winner wins the tournament.
- **Round robin, everyone plays everyone:** every pair plays one 2-player game, all started together (at most 16 places). Most wins takes it.
- **Round robin, groups then a final:** groups of the same size (2 to 10 groups) play everyone in their group in 2-player games; each group's best goes through to a **final game** with all the group winners.
- **Ties** (round robin and groups, for first place): the games the tied players played against each other decide it; if they're still tied, they play a **playoff game** together, with the tournament's game settings.
- A tournament game that ends with no winner counts as won by its best seed still in. If everyone else who'd play a next-round game has withdrawn, the player left goes through **without playing**.

### 17.4 Tournament games, leaving
- Tournament games are ordinary games (alerts, timers, skips and every rule), named "*Tournament* · Round 1, game 2" (or "Final", "Group A, game 3", "Playoff"), except that **as soon as only one active player is left, that player wins** (passive players don't have to be conquered). They're rated like any game (§13.4).
- **Withdrawing** from a running tournament resigns all your unfinished games in it; you can't come back.

### 17.5 Pages
- **Tournaments** (`/tournaments.html`, in the top bar): open for sign-up, in progress, and finished (with winners), each with your status.
- Each tournament's page (`/tournament.html?id=…`): format, dates, description, sign-up / leave / withdraw (and the admin buttons), the **standings** (a bracket for Elimination; a wins table per group for round robin, with each game), the players (sign-up order and waiting list before the start; seeds after), the **tournament log** (newest first, with links to games) and the game settings.
- Tournament games are marked "🏆 Tournament game: *name* · *round*" in the games menu and on the game page, linking to the tournament.
- Players get System messages when a tournament they signed up for starts, when they're knocked out, and when it's won. Every tournament System message (and the announcement) ends with a link, **Open the tournament**, to its page. The winner gets a trophy 🏆 beside their name on the Leaderboard and Players page.
