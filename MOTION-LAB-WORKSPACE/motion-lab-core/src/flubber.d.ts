declare module 'flubber' {
  export function interpolate(a: string, b: string, o?: { maxSegmentLength?: number }): (t: number) => string;
}
