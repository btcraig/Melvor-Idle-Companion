// Seedable PRNG (xoshiro128** seeded by splitmix32) with the samplers the simulators need.
export class Rng {
  constructor(seed = 0) {
    let s = (Number(seed) >>> 0) || 0;
    const sm = () => {   // splitmix32
      s = (s + 0x9e3779b9) | 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.s = [sm(), sm(), sm(), sm()];
    this._spare = null;
  }

  /** xoshiro128** -> uint32 */
  nextU32() {
    const s = this.s;
    const r = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return r;
  }

  /** uniform [0, 1) with 53 bits */
  random() { return ((this.nextU32() >>> 5) * 67108864 + (this.nextU32() >>> 6)) / 9007199254740992; }

  normal() {
    if (this._spare !== null) { const v = this._spare; this._spare = null; return v; }
    let u = 0, v = 0, r = 0;
    do { u = this.random() * 2 - 1; v = this.random() * 2 - 1; r = u * u + v * v; } while (r >= 1 || r === 0);
    const m = Math.sqrt(-2 * Math.log(r) / r);
    this._spare = v * m;
    return u * m;
  }

  /** trials until the first success (>= 1) */
  geometric(p) {
    if (p >= 1) return 1;
    if (p <= 0) return Infinity;
    return Math.max(1, Math.ceil(Math.log(1 - this.random()) / Math.log(1 - p)));
  }

  binomial(n, p) {
    n = Math.round(n);
    if (n <= 0 || p <= 0) return 0;
    if (p >= 1) return n;
    if (p > 0.5) return n - this.binomial(n, 1 - p);
    if (n < 40) {
      let k = 0;
      for (let i = 0; i < n; i++) if (this.random() < p) k++;
      return k;
    }
    if (n * p < 30) {           // waiting-time method: O(np)
      let k = 0, pos = 0;
      for (;;) {
        pos += this.geometric(p);
        if (pos > n) return k;
        k++;
      }
    }
    const k = Math.round(n * p + Math.sqrt(n * p * (1 - p)) * this.normal());
    return Math.max(0, Math.min(n, k));
  }

  /** floor(x) plus one with probability frac(x): unbiased integer rounding */
  round(x) {
    const f = Math.floor(x);
    return f + (this.random() < x - f ? 1 : 0);
  }
}

function rotl(x, k) { return (x << k) | (x >>> (32 - k)); }

