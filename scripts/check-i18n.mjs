import { checkBuild, languages } from './i18n.mjs';

checkBuild();
if (!process.env.npm_config_json) {
  console.log('Checked UI, metadata and client.js for ' + languages.join(', '));
}
