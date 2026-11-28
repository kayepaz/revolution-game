// Map and card data (RULES.md §15, MAPS.md). The map JSON files in maps/ are
// bundled into the Worker: the server uses them for rules, and serves them to
// the browser for drawing.

import globalConquest from "../maps/global-conquest.json";
import canadianSeparation from "../maps/canadian-separation.json";
import henonHarga from "../maps/henon-harga.json";
import shapes from "../maps/shapes.json";
import unitedStates from "../maps/united-states-of-advertising.json";

export interface MapJson {
  id: number;
  slug: string;
  name: string;
  minPlayers: number;
  maxPlayers: number;
  continents: { id: number; name: string; bonus: number; countries: number[] }[];
  countries: { id: number; name: string; continent: number }[];
  adjacency: number[][];
}

export interface CardType {
  name: string;
  /** File in public/img/cards/: the 2001 card art, restyled (design/cards/build_cards.py). */
  image: string;
}

/** Card defaults from the 2001 site's config (startarmies / incarmies / repeat / countrybonus). */
export interface CardDefaults {
  armiesPerSet: number;
  cardIncrement: number;
  maxCardIncreases: number;
  cardCountryBonus: number;
}

export interface MapRules {
  id: number;
  slug: string;
  name: string;
  minPlayers: number;
  maxPlayers: number;
  countryIds: number[];
  countryNames: Record<number, string>;
  continents: { id: number; name: string; bonus: number; countries: number[] }[];
  /** Undirected adjacency, as a neighbour list per country. */
  neighbours: Record<number, number[]>;
  cardTypes: [CardType, CardType, CardType];
  cardDefaults: CardDefaults;
}

// From the 2001 config: <map>card<n>name / <map>card<n>pic, and the card values.
const CARDS: Record<number, { types: [CardType, CardType, CardType]; defaults: CardDefaults }> = {
  0: {
    types: [{ name: "Gun", image: "gun.webp" }, { name: "Knife", image: "knife.webp" }, { name: "Grenade", image: "grenade.webp" }],
    defaults: { armiesPerSet: 5, cardIncrement: 2, maxCardIncreases: 5, cardCountryBonus: 2 },
  },
  1: {
    types: [{ name: "Beaver", image: "beaver.webp" }, { name: "Canoe", image: "canoe.webp" }, { name: "Hockey", image: "hockey.webp" }],
    defaults: { armiesPerSet: 5, cardIncrement: 2, maxCardIncreases: 5, cardCountryBonus: 2 },
  },
  2: {
    types: [{ name: "DNA", image: "dna.webp" }, { name: "Life", image: "life.webp" }, { name: "Logic", image: "logic.webp" }],
    defaults: { armiesPerSet: 3, cardIncrement: 2, maxCardIncreases: 4, cardCountryBonus: 2 },
  },
  3: {
    types: [{ name: "Euler", image: "eulercard.webp" }, { name: "Gauss", image: "gausscard.webp" }, { name: "Newton", image: "newtoncard.webp" }],
    defaults: { armiesPerSet: 5, cardIncrement: 2, maxCardIncreases: 5, cardCountryBonus: 2 },
  },
  4: {
    types: [{ name: "Fast Food", image: "fastfood.webp" }, { name: "Obesity", image: "fatman.webp" }, { name: "Prison", image: "prison.webp" }],
    defaults: { armiesPerSet: 7, cardIncrement: 2, maxCardIncreases: 4, cardCountryBonus: 2 },
  },
};

/** Card defaults used when the map is Random (the most common values from 2001). */
export const RANDOM_MAP_CARD_DEFAULTS: CardDefaults = { armiesPerSet: 5, cardIncrement: 2, maxCardIncreases: 5, cardCountryBonus: 2 };

const SOURCES = [globalConquest, canadianSeparation, henonHarga, shapes, unitedStates] as unknown as MapJson[];

function toRules(m: MapJson): MapRules {
  const neighbours: Record<number, number[]> = {};
  for (const c of m.countries) neighbours[c.id] = [];
  for (const [a, b] of m.adjacency) {
    if (!neighbours[a].includes(b)) neighbours[a].push(b);
    if (!neighbours[b].includes(a)) neighbours[b].push(a);
  }
  const card = CARDS[m.id];
  return {
    id: m.id,
    slug: m.slug,
    name: m.name,
    minPlayers: m.minPlayers,
    maxPlayers: m.maxPlayers,
    countryIds: m.countries.map((c) => c.id),
    countryNames: Object.fromEntries(m.countries.map((c) => [c.id, c.name])),
    continents: m.continents.map(({ id, name, bonus, countries }) => ({ id, name, bonus, countries })),
    neighbours,
    cardTypes: card.types,
    cardDefaults: card.defaults,
  };
}

export const MAPS: MapRules[] = SOURCES.map(toRules).sort((a, b) => a.id - b.id);
export const mapById = (id: number) => MAPS.find((m) => m.id === id);
export const MAX_PLAYERS_ANY_MAP = Math.max(...MAPS.map((m) => m.maxPlayers));

/** Full map JSON (paths etc.) for drawing in the browser. */
export const mapJsonBySlug = (slug: string) => SOURCES.find((m) => m.slug === slug);

/** Summary for the create-game form and lobby lists. */
export const mapSummaries = () =>
  MAPS.map((m) => ({
    id: m.id,
    slug: m.slug,
    name: m.name,
    minPlayers: m.minPlayers,
    maxPlayers: m.maxPlayers,
    countries: m.countryIds.length,
    continents: m.continents.length,
    cardTypes: m.cardTypes,
    cardDefaults: m.cardDefaults,
  }));
