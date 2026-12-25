// The home page's preview is the same for everyone, so it ships as a file.
//   node worker/art/make-home.mjs
import { writeFileSync } from 'node:fs';
import { homeGif } from '../src/preview.js';
writeFileSync(new URL('../../site/img/preview.gif', import.meta.url), homeGif());
