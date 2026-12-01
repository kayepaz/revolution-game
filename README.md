# Revolution Game — 25th Anniversary Edition

**Conquer the map. Outlast your rivals. Take your time.**

Revolution Game is a free, turn-based strategy game for 2–10 players that you play in your browser. Build up your armies, take whole continents for bonus troops, cash in cards at the right moment, and wipe every rival off the map.

Games are asynchronous, so turns can last hours or days. Play a few moves over coffee, get a ping when it's your turn again, and keep a dozen games going at once.

> **💡 Have an idea for the game?** See **[FEATURE_REQUESTS.md](FEATURE_REQUESTS.md)**. To suggest a new feature,
> submit a pull request that adds it to that file (edit it right on GitHub; no coding needed), or send your
> suggestion to one of the admins, Kaye Pasenau or Mark Baumback.

## A bit of history

Revolution Game first launched at **revolutiongame.com in 2001**. It was hand-coded in classic ASP with no frameworks, ran on Windows Server, and stored everything in a Microsoft Access database. For its 25th anniversary, the game is being rebuilt from the ground up. The rules and maps are reconstructed from the original descriptions, database and artwork, and it runs on a modern platform.

## How a turn works

1. **Cash cards.** Trade in a set of three cards for bonus armies. The value goes up every time anyone in the game cashes a set.
2. **Reinforce.** Get new armies based on the countries and continents you hold, then place them wherever you like.
3. **Attack.** Roll dice against neighbouring countries. Take at least one country and you earn a card.
4. **Fortify.** Move troops between your connected countries to shore up your borders.

The last player standing wins.

## Make it your game

Every game is set up by its creator. Once a game is created its settings are locked, so what you see when you join is what you play. Settings include:

- **Five maps:** Global Conquest, Canadian Separation, Henon Harga, Shapes and United States of Advertising, or pick Random
- **Dice:** classic 1D6, or 1D12, 1D100, or random
- **Turn style:** sequential (one at a time) or non-sequential (everyone plays each round, in any order)
- **Timers** from a few hours to a month
- **Random deal or snake draft** to set up the starting map
- **Fog of war**, **anonymous games** and private games with no spectators until the end
- Limits on attacks and fortifications, card values, starting troops and more

## What's new

The version is at the bottom of every page. The [Changes page](https://revolutiongame.com/changes.html)
lists what's new in each version, from a player's point of view.

## Features

- In-game chat and a full game log
- Turn alerts by email or [ntfy](https://ntfy.sh), including your own ntfy server
- Sound packs for dice rolls, your turn, messages and cards: Bells or War (or off)
- Player stats and a leaderboard
- Watch other games as a spectator
- Team play (coming later)

## Get involved

Revolution Game is open source under the **GNU AGPL-3.0** licence. It's led jointly by **Kaye Pasenau** and **Mark Baumback**. Bug reports, ideas and pull requests are welcome.

- Full rules: [RULES.md](RULES.md)
- Feature requests and what's planned: [FEATURE_REQUESTS.md](FEATURE_REQUESTS.md)
- Maps: [maps/README.md](maps/README.md) · [interactive viewer](https://kayepaz.github.io/revolution-game/viewer/)
- Hosting, deploys and database: [INFRASTRUCTURE.md](INFRASTRUCTURE.md)
- Play: [revolutiongame.com](https://revolutiongame.com)

*Built with TypeScript on Cloudflare Workers.*
