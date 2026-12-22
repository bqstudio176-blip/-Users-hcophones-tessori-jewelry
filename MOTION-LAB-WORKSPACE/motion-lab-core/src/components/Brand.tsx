import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { continueRender, cancelRender, delayRender, staticFile } from 'remotion';
import type { BrandSystem, FontManifest } from '../validation/schemas.js';

export interface Theme extends BrandSystem {
  /** Exact brand colour by its documented name. Unknown names throw. */
  color: (name: string) => string;
  /** CSS family for a documented typographic role. Unknown roles throw. */
  font: (role: string) => string;
}

export const createTheme = (system: BrandSystem): Theme => ({
  ...system,
  color: (name) => {
    const hex = system.palette[name];
    if (!hex) throw new Error(`"${name}" is not in ${system.name}'s palette (${Object.keys(system.palette).join(', ')})`);
    return hex;
  },
  font: (role) => {
    const f = system.fonts[role];
    if (!f) throw new Error(`"${role}" is not a type role of ${system.name} (${Object.keys(system.fonts).join(', ')})`);
    return `"${f.family}"`;
  },
});

const ThemeContext = createContext<Theme | null>(null);

export const useTheme = () => {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('useTheme() outside BrandProvider: the core has no default brand');
  return theme;
};

const loaded = new Map<string, Promise<unknown>>();
const loadFonts = (manifest: FontManifest) =>
  Promise.all(manifest.faces.map((f) => {
    const url = staticFile(`brand/${f.file.replace(/^ASSETS\//, '')}`);
    let p = loaded.get(url);
    if (!p) {
      const face = new FontFace(f.family, `url("${url}")`, { weight: String(f.weight), style: f.style });
      p = face.load().then((l) => document.fonts.add(l));
      loaded.set(url, p);
    }
    return p;
  }));

/** Children mount only once every brand font is ready, so text is never measured with a fallback. */
export const BrandProvider = ({ theme, fonts, children }: { theme: Theme; fonts: FontManifest; children: ReactNode }) => {
  const [ready, setReady] = useState(false);
  const [handle] = useState(() => delayRender('Loading brand fonts'));
  useEffect(() => {
    loadFonts(fonts).then(() => { setReady(true); continueRender(handle); }, cancelRender);
  }, [fonts, handle]);
  return ready ? <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider> : null;
};
