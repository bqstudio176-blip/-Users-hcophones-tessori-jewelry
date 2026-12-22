export const HEX = /^#[0-9a-f]{6}$/i;

export const hexToRgb = (hex: string): [number, number, number] => {
  if (!HEX.test(hex)) throw new Error(`Not a 6-digit hex colour: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
};

/** Same colour, partially transparent. Never shifts hue, so it is safe for brand colours. */
export const alpha = (hex: string, a: number) => `rgba(${hexToRgb(hex).join(', ')}, ${a})`;

const luminance = (hex: string) => {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio, 1 to 21. */
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
