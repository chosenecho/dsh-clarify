import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { languages, checkBuild, checkDictionary, loadResources } from '../scripts/i18n.mjs';

test('all eight UI and metadata catalogs are valid and shipped client.js is current', () => {
  assert.equal(languages.length, 8);
  checkBuild();
  const dictionaries = loadResources();
  for (const lang of languages) {
    assert.equal(dictionaries[lang].progress, '{n} / {total}');
    for (const key of ['annQuestion', 'otherAria', 'err_NETWORK', 'err_UNKNOWN', 'extraPlaceholder']) {
      assert.ok(dictionaries[lang][key], lang + '.' + key);
    }
  }
});

test('validation distinguishes reordered parameters from missing or broken tokens', () => {
  const schema = { title: '{n} / {total}' };
  checkDictionary('ja', { title: '全{total}問中の第{n}問' }, schema);
  for (const title of ['', '  ', '{n}', '{n} / {bad}', '{n} / {total} {n}', '{n} / {total}\u200B', '{n} / {total}\uFEFF', '{n} / {total} {']) {
    assert.throws(() => checkDictionary('bad', { title }, schema));
  }
  assert.throws(() => checkDictionary('missing', {}, schema));
  assert.throws(() => checkDictionary('extra', { ...schema, other: 'unexpected' }, schema));
});

test('bundle registers every catalog without fetching resources', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let definition, registered;
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load(value) { definition = value; } } } });
  definition.factory(() => ({})).apply({
    effect: fn => fn(),
    slots: { inject: (_, fn) => fn(), register() {} },
    locale: { register(ns, dicts) { assert.equal(ns, 'dsh-clarify-together'); registered = dicts; }, bind: () => () => '' },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(registered)), loadResources());
});
