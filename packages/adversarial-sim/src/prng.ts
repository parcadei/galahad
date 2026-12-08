/**
 * Deterministic seeded PRNG (`xoshiro128**` seeded via `splitmix32`).
 * Zero `Math.random()` anywhere in the simulator.
 * All stochasticity is strictly reproducible across runs and platforms.
 */

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

export class SeededRng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  private spareNormal: number | null = null;

  constructor(seed: number) {
    if (!Number.isFinite(seed)) {
      throw new RangeError("Seed must be finite");
    }
    const next = splitmix32(Math.trunc(seed) >>> 0);
    this.s0 = next();
    this.s1 = next();
    this.s2 = next();
    this.s3 = next();
    // Ensure non-zero state vector for xoshiro128**
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) {
      this.s0 = 0x9e3779b9;
    }
  }

  /** Unsigned 32-bit uniform integer in [0, 2^32 - 1]. */
  nextUint32(): number {
    const result = Math.imul(rotl32(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s1 << 9) >>> 0;

    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;

    this.s2 ^= t;
    this.s3 = rotl32(this.s3, 11);

    return result >>> 0;
  }

  /** Uniform floating-point number in [0, 1). */
  next(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Uniform floating-point number in [min, max). */
  uniform(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Integer in [minInclusive, maxInclusive]. */
  int(minInclusive: number, maxInclusive: number): number {
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(this.next() * span);
  }

  /** Bernoulli draw returning true with probability p. */
  bernoulli(p: number): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.next() < p;
  }

  /** Standard or scaled normal via Box-Muller transform. */
  normal(mean = 0, std = 1): number {
    if (this.spareNormal !== null) {
      const z = this.spareNormal;
      this.spareNormal = null;
      return mean + std * z;
    }
    let u1 = this.next();
    while (u1 <= 1e-12) u1 = this.next();
    const u2 = this.next();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = 2.0 * Math.PI * u2;
    this.spareNormal = mag * Math.sin(angle);
    return mean + std * mag * Math.cos(angle);
  }

  /** Exponential(rate) wait time (mean = 1 / rate). */
  exponential(rate: number): number {
    if (!(rate > 0)) throw new RangeError("Exponential rate must be positive");
    let u = this.next();
    while (u <= 1e-12) u = this.next();
    return -Math.log(u) / rate;
  }

  /** Exact Knuth Poisson sampler for lambda < 30; Gaussian approximation for larger lambda. */
  poisson(lambda: number): number {
    if (lambda <= 0) return 0;
    if (lambda < 30) {
      const limit = Math.exp(-lambda);
      let k = 0;
      let p = 1;
      do {
        k++;
        p *= this.next();
      } while (p > limit);
      return k - 1;
    }
    return Math.max(0, Math.round(this.normal(lambda, Math.sqrt(lambda))));
  }

  /** Create an independent deterministic sub-stream from an arena or episode tag. */
  fork(tag: number): SeededRng {
    const mixed = (this.nextUint32() ^ Math.imul(tag >>> 0, 0x9e3779b1)) >>> 0;
    return new SeededRng(mixed);
  }
}
