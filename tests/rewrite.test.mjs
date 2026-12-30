import test from 'node:test';
import assert from 'node:assert/strict';
import { clarify } from '../index.js';

const primary = { provider: 'chat', model: 'A' };
const helper = { provider: 'other', model: 'B' };
const body = { sessionId: 's1', draft: '整理这份报告', answers: [
  { question: '语言？', selected: ['中文'], other: '', multiple: false },
] };

// The slot supplies an already selected route. Catalog policy belongs to DSH.
function fixture() {
  const task = { ns: 'auxiliary-model-together-clarify-rewrite', value: { model: 'auxiliary' } };
  const shared = { ns: 'auxiliary-model', value: { model: helper } };
  const selected = [], prepared = [], sent = [], direct = [];
  const selection = { route: helper, configure: controls => ({ ...controls, reasoningEffort: 'low' }) };
  const slot = { async resolve(route, signal) { selected.push({ route, signal }); return selection; } };
  const services = {
    agentDefaultModel: { currentSelection: () => ({ ...primary, reasoningEffort: 'high' }) },
    settings: { describe: opts => { assert.deepEqual(opts, { redactSecrets: true }); return [task, shared]; } },
    auxiliaryModel: {},
    llm: {
      async isModelInCatalog() { return true; },
      stream(request) { direct.push(request); throw Error('Unexpected direct request'); },
      async prepareCall(config, signal, configure) {
        prepared.push({ config, signal, configure });
        return { config: configure(config), stream(request) {
          sent.push(request);
          return (async function* () {
            yield { type: 'text-delta', text: '用中文整理这份报告' };
            if (f.finish) yield { type: 'finish', reason: { kind: f.finish } };
          })();
        } };
      },
    },
  };
  const ctx = { get: key => services[key] };
  const f = { task, shared, selection, services, slot, selected, prepared, sent, direct, finish: 'stop',
    run: (signal, input = body) => clarify(ctx, input, signal, slot) };
  return f;
}

test('rewrite resolves once, strips primary effort and sends the original data through the prepared handle', async () => {
  const f = fixture();
  assert.equal((await f.run()).text, '用中文整理这份报告');
  assert.deepEqual(f.selected.map(s => s.route), [primary]);
  assert.deepEqual(f.prepared.map(p => p.config), [{ ...helper, maxTokens: 3072, temperature: 0.2 }]);
  assert.equal(f.prepared[0].configure, f.selection.configure);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].signal, f.selected[0].signal);
  assert.equal(f.sent[0].reasoningEffort, 'low');
  assert.match(f.sent[0].messages[0].content[0].text, /整理这份报告[\s\S]*中文/);
  assert.deepEqual(f.direct, []);
});

test('active empty preference means primary, explicit and automatic selections apply on the next rewrite', async () => {
  const f = fixture();
  f.task.value = {};
  f.selection.route = primary;
  assert.ok((await f.run()).ok);
  f.task.value = { model: helper };
  f.selection.route = helper;
  assert.ok((await f.run()).ok);
  f.task.value = { model: 'auxiliary' };
  f.shared.value = { model: 'automatic' };
  f.selection.route = primary;
  assert.ok((await f.run()).ok);
  assert.deepEqual(f.sent.map(s => s.model), ['A', 'B', 'A']);
});

test('missing service, unreadable, absent, duplicated and malformed preferences fail closed', async () => {
  for (const mutate of [f => delete f.services.auxiliaryModel, f => delete f.services.settings,
    f => { f.services.settings.describe = () => []; }, f => { f.services.settings.describe = () => [f.task]; },
    f => { f.services.settings.describe = () => [f.task, f.task, f.shared]; },
    f => { f.task.value = null; }, f => { f.task.value.model = null; }, f => { f.task.value.model = 'invalid'; },
    f => { f.task.value.reasoningEffort = ''; }, f => { f.shared.value.model = { provider: 'p', model: '' }; }]) {
    const f = fixture();
    mutate(f);
    assert.equal((await f.run()).code, 'PREFERENCES_UNAVAILABLE');
    assert.deepEqual([...f.selected, ...f.prepared, ...f.sent, ...f.direct], []);
  }
});

test('wrong explicit route or effort, settings changed during selection or preparation never dispatch', async () => {
  for (const mutate of [f => { f.task.value.model = 'primary'; }, f => { f.task.value.model = primary; },
    f => { f.shared.value.model = primary; }, f => { f.task.value.reasoningEffort = 'high'; },
    f => { f.slot.resolve = async () => { f.shared.value.model = primary; return f.selection; }; },
    f => { f.selection.configure = config => { f.task.value.model = 'primary'; return config; }; },
    f => { f.selection.configure = config => ({ ...config, ...primary }); }]) {
    const f = fixture();
    mutate(f);
    assert.equal((await f.run()).code, 'TEMPORARILY_UNAVAILABLE');
    assert.deepEqual([...f.sent, ...f.direct], []);
  }
});

test('failed selection and unsupported effort do not retry or disclose provider errors', async () => {
  for (const stage of ['resolve', 'configure']) {
    const f = fixture();
    const fail = () => { throw Error('private details'); };
    if (stage === 'resolve') f.slot.resolve = fail;
    else {
      f.selection.requestedEffort = f.task.value.reasoningEffort = 'unsupported';
      f.selection.configure = fail;
    }
    const result = await f.run();
    assert.equal(result.code, 'UPSTREAM');
    assert.doesNotMatch(result.message, /private/);
    assert.deepEqual([...f.sent, ...f.direct], []);
  }
});

test('cancel during selection or preparation blocks a late dispatch', async () => {
  for (const stage of ['resolve', 'prepare']) {
    const f = fixture(), controller = new AbortController();
    if (stage === 'resolve') f.slot.resolve = async () => { controller.abort(); return f.selection; };
    else f.selection.configure = config => { controller.abort(); return config; };
    assert.equal((await f.run(controller.signal)).code, 'ABORTED');
    assert.deepEqual([...f.sent, ...f.direct], []);
  }
});

test('the rewrite deadline includes model selection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  f.slot.resolve = (_, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const pending = f.run();
  t.mock.timers.tick(60000);
  assert.equal((await pending).code, 'TIMEOUT');
  assert.deepEqual([...f.prepared, ...f.sent, ...f.direct], []);
});

test('missing finish, truncation and provider failures cannot return partial text or trigger a second call', async () => {
  for (const finish of [null, 'max-tokens', 'error', 'aborted', 'tool-use']) {
    const f = fixture();
    f.finish = finish;
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal('text' in result, false);
    assert.equal(f.sent.length, 1);
    assert.equal(f.direct.length, 0);
  }
});

test('provider and model IDs are never silently trimmed or substituted', async () => {
  for (const route of [{ ...helper, provider: 'other ' }, { ...helper, model: ' B' }]) {
    const f = fixture();
    f.task.value.model = route;
    assert.equal((await f.run()).code, 'TEMPORARILY_UNAVAILABLE');
    assert.deepEqual([...f.prepared, ...f.sent, ...f.direct], []);
    f.selection.route = route;
    assert.ok((await f.run()).ok);
    assert.deepEqual(f.sent.map(({ provider, model }) => ({ provider, model })), [route]);
  }
});

test('explicit task and shared models must still be listed before preparing a rewrite', async () => {
  for (const explicit of [true, false]) for (const scenario of ['absent', 'failed', 'changed']) {
    const f = fixture();
    if (explicit) f.task.value.model = helper;
    f.services.llm.isModelInCatalog = async (provider, model) => {
      assert.deepEqual({ provider, model }, helper);
      if (scenario === 'failed') throw Error('catalog');
      if (scenario === 'changed') f.task.value.model = 'primary';
      return scenario !== 'absent';
    };
    const result = await f.run();
    assert.equal(result.code, { absent: 'PREFERENCES_UNAVAILABLE', failed: 'UPSTREAM', changed: 'TEMPORARILY_UNAVAILABLE' }[scenario]);
    assert.deepEqual([...f.prepared, ...f.sent, ...f.direct], []);
  }
});

test('cancellation interrupts a stuck catalog lookup without sending draft text', async () => {
  const f = fixture(), controller = new AbortController();
  f.services.llm.isModelInCatalog = () => { controller.abort(); return new Promise(() => {}); };
  assert.equal((await f.run(controller.signal)).code, 'ABORTED');
  assert.deepEqual([...f.prepared, ...f.sent, ...f.direct], []);
});

test('invalid answers do not consult the slot', async () => {
  const f = fixture();
  const result = await f.run(undefined, { ...body, answers: [{ question: '语言？', selected: [], other: '' }] });
  assert.equal(result.code, 'NO_ANSWER');
  assert.deepEqual([...f.selected, ...f.prepared, ...f.sent, ...f.direct], []);
});

test('a selected rewrite route remains isolated and prepared for PTC or explicit legacy presets', async () => {
  for (const preset of ['ptc', 'standard', 'chat', 'minimal']) {
    const f = fixture();
    const views = [];
    const presets = { selected: () => preset };
    f.services.agentPresets = new Proxy(presets, {
      get(target, key) { views.push(key); return target[key]; },
      ownKeys(target) { views.push(...Reflect.ownKeys(target)); return Reflect.ownKeys(target); },
    });
    assert.equal((await f.run()).ok, true);
    assert.deepEqual(views, []);
    assert.deepEqual(f.selected.map(s => s.route), [primary]);
    assert.deepEqual(f.prepared.map(p => p.config), [{ ...helper, maxTokens: 3072, temperature: 0.2 }]);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].tools, undefined);
    assert.equal(f.direct.length, 0);
  }
  const f = fixture();
  f.services.agentPresets = {};
  assert.equal((await f.run()).ok, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.direct.length, 0);
});
