import { registerRoot } from 'remotion';
import { createTheme, FontManifestSchema, Production, resolveBrandSystem } from '@motion-lab/core';
import config from '../../../BRAND/BRAND_CONFIG.json';
import fontManifest from '../../../ASSETS/fonts/fonts.json';
import spec from '../project.json';
import { Opening } from './scenes/Opening';

const theme = createTheme(resolveBrandSystem(config));
const fonts = FontManifestSchema.parse(fontManifest);

registerRoot(() => <Production spec={spec} theme={theme} fonts={fonts} scenes={{ opening: Opening }} />);
