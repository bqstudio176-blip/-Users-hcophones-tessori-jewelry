let canvas: HTMLCanvasElement | null = null;

export const measure = (text: string, font: { family: string; weight: number; style?: string; letterSpacing?: number }, size: number) => {
  canvas ??= document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = `${font.style ?? 'normal'} ${font.weight} ${size}px ${font.family}`;
  return ctx.measureText(text).width + (font.letterSpacing ?? 0) * Array.from(text).length;
};

/** Largest size up to `max` at which every line fits `width`. */
export const fitText = (text: string, width: number, max: number, font: { family: string; weight: number; style?: string }) => {
  const widest = Math.max(...text.split('\n').map((l) => measure(l, font, 100)));
  return Math.min(max, Math.floor((width / widest) * 100));
};
