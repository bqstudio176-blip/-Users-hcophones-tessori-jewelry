import type { Bus } from '../mixing/wav.js';

/** Clipping is several consecutive samples stuck at the ceiling, not a single high peak. */
export const findClipping = (b: Bus, ceiling = 0.999, run = 3) => {
  let events = 0;
  for (const x of [b.l, b.r]) {
    let n = 0;
    for (let i = 0; i < x.length; i++) { n = Math.abs(x[i]!) >= ceiling ? n + 1 : 0; if (n === run) events++; }
  }
  return events;
};

export const findSilence = (b: Bus, rate: number, minSeconds = 1.5, floor = 0.0006) => {
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 0; i <= b.l.length; i++) {
    if (i < b.l.length && Math.abs(b.l[i]!) < floor && Math.abs(b.r[i]!) < floor) continue;
    if ((i - start) / rate > minSeconds) out.push([start / rate, i / rate]);
    start = i + 1;
  }
  return out;
};
