// All game randomness comes from here: a cryptographically secure RNG (RULES.md §16).

/** Uniform integer in [0, n). */
export function randomInt(n: number): number {
  if (!Number.isInteger(n) || n <= 0 || n > 0x1_0000_0000) throw new RangeError(`bad range ${n}`);
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % n;
}

/** Returns a new array in random order (Fisher–Yates). */
export function shuffle<T>(items: readonly T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const pick = <T>(items: readonly T[]): T => items[randomInt(items.length)];

/** Short random id for games, e.g. "k3m9x2p7qa". */
export function randomId(length = 10): string {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789"; // 32 chars, no look-alikes
  return Array.from({ length }, () => chars[randomInt(chars.length)]).join("");
}
