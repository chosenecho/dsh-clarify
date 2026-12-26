import { writeFileSync } from 'node:fs';
import { buildClient } from './i18n.mjs';

writeFileSync(new URL('../client.js', import.meta.url), buildClient());
console.log('Built client.js');
