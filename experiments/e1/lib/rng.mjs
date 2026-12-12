// Deterministic PRNG utilities for reproducible synthetic evaluation.
// All randomness in this experiment flows through these functions so that a
// fixed seed always reproduces identical fixtures and results.

// mulberry32: small, fast, deterministic 32-bit PRNG.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hash a string to a 32-bit unsigned integer (FNV-1a), used to derive stable
// seeds and IDs from scenario names without depending on array order.
export function stringSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Return an integer in [0, n) from a random function.
export function int(rng, n) {
  return Math.floor(rng() * n);
}

// Fisher–Yates shuffle using the provided random function; returns a new array.
export function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = int(rng, i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

// Deterministic pick of k elements without replacement.
export function sample(rng, arr, k) {
  return shuffle(rng, arr).slice(0, k);
}
