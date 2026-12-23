/**
 * Deterministic seeded pseudo-random number generator (Mulberry32 with FNV-1a string hashing)
 * for reproducible Chaos Engineering simulations across local runs and CI/CD pipelines.
 * Browser-safe: zero Node.js built-ins.
 */

export function hashSeed(seed: number | string): number {
  if (typeof seed === "number") {
    return (seed | 0) >>> 0;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class SeededRandom {
  private _seed: number | string | null;
  private _state: number;

  constructor(seed: number | string | null = null) {
    this._seed = seed;
    this._state = seed !== null ? hashSeed(seed) : 0;
  }

  getSeed(): number | string | null {
    return this._seed;
  }

  setSeed(seed: number | string | null): void {
    this._seed = seed;
    this._state = seed !== null ? hashSeed(seed) : 0;
  }

  reset(): void {
    if (this._seed !== null) {
      this._state = hashSeed(this._seed);
    }
  }

  /**
   * Returns a deterministic float in [0, 1) when seeded, or Math.random() when unseeded.
   */
  next(): number {
    if (this._seed === null) {
      return Math.random();
    }
    this._state = (this._state + 0x6d2b79f5) >>> 0;
    let t = this._state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Returns a value within [min, max].
   */
  nextRange(min: number, max: number): number {
    if (max <= min) return min;
    return min + this.next() * (max - min);
  }

  /**
   * Returns true with the given probability in [0, 1].
   */
  chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  /**
   * Selects a deterministic element from a non-empty array.
   */
  pick<T>(items: readonly T[]): T {
    const idx = Math.floor(this.next() * items.length);
    return items[idx];
  }
}
