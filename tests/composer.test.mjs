import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const bundle = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const question = { question: '如何交付？', options: ['网页', '图片'] };
const clear = { ok: true, kind: 'clear', text: '生成网页' };

function composer(draft = '听写定稿') {
  const input = { draft, phase: 'plain', draftRev: 7, occurrences: [], attachmentIds: ['b', 'a'] };
  const calls = [], writes = [], copies = [], effects = [], cleanups = [];
  const passive = [], disposers = [];
  let render, definition;
  const host = {
    input, calls, writes, copies,
    reply: n => n === 1 ? { ok: true, kind: 'questions', questions: [question] } : clear,
  };
  const sandbox = {
    window: { __ModuleLoader__: { load: mod => { definition = mod; } } },
    console, AbortController, setTimeout, clearTimeout,
    navigator: { clipboard: { writeText: value => copies.push(value) } },
    async fetch(url, init) {
      calls.push({ url, body: JSON.parse(init.body), signal: init.signal });
      return { json: () => host.reply(calls.length) };
    },
  };
  vm.runInNewContext(bundle, sandbox);
  const React = {
    createElement: (type, props, ...children) => typeof type === 'function'
      ? type(props) : { type, props, children: children.flat(Infinity) },
    useRef: current => ({ current: host.refIndex++ === 0 ? host.root ?? current : current }), useState: value => [value, () => {}],
    useCallback: fn => fn, useSyncExternalStore: (_, get) => get(),
    useLayoutEffect: fn => effects.push(fn),
    useEffect(fn) { if (sandbox.document) passive.push(fn); },
  };
  const plugin = definition.factory(() => React);
  plugin.apply({
    effect: fn => fn(),
    slots: { inject: (_, fn) => fn(), register: (_, component) => { render = component; } },
  });
  const actions = {
    captureInsertion: () => ({ draftRev: input.draftRev }),
    insertText(text, span) {
      writes.push({ text, ...span });
      if (span.draftRev !== input.draftRev) return false;
      const delta = input.occurrences.reduce((sum, ref) => sum + ref.length - 1, 0);
      input.draft = input.draft.slice(0, span.start + delta) + text + input.draft.slice(span.end + delta);
      input.draftRev++;
      return true;
    },
    submit() { assert.fail('unexpected send'); },
    setDraft() { assert.fail('unsafe replacement'); },
  };
  function find(node, name) {
    if (node?.props?.className?.split(' ').includes('dsh-clarify-' + name)) return node;
    for (const child of node?.children ?? []) {
      const match = find(child, name);
      if (match) return match;
    }
  }
  function get(name, sessionId = 'A') {
    host.refIndex = 0;
    const tree = render({ sessionId, useInput: select => select(input), inputActions: actions });
    for (const effect of effects.splice(0)) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    // Replace document listeners on each simulated render, including close and reopen.
    for (const dispose of disposers.splice(0)) dispose();
    for (const effect of passive.splice(0)) {
      const dispose = effect();
      if (dispose) disposers.push(dispose);
    }
    return find(tree, name);
  }
  async function answer() {
    get('btn').props.onClick();
    await tick();
    get('choice').props.onChange();
    get('primary').props.onClick();
    await tick();
  }
  return Object.assign(host, { get, actions, answer, sandbox, api: plugin.__test,
    leave() { for (const cleanup of [...disposers.splice(0), ...cleanups.splice(0)]) cleanup(); } });
}

test('native quote previews are opaque even when absent from InputState.occurrences', () => {
  const { api, input } = composer('> 私密选段 @file  做首页');
  input.occurrences = [{ occurrenceId: 'f', offset: 7, length: 5 }];
  const atom = attr => ({ matches: selector => selector.includes(attr) });
  const children = [atom('data-composer-quote'), atom('data-composer-chip'), { nodeType: 3, nodeValue: '  做首页' }];
  const editor = {
    isContentEditable: true, matches: () => false,
    children: [{ matches: () => false, childNodes: children }],
    querySelectorAll: selector => children.filter(node => node.matches?.(selector)),
  };
  const range = api.readDraft(input, editor);
  assert.equal(range.draft, '做首页');
  assert.equal(range.start, 4);
  assert.equal(range.end, 7);
  children.pop();
  assert.equal(api.readDraft(input, editor), null);
  editor.isContentEditable = false;
  assert.equal(api.readDraft(input, editor), null);
});

test('revision-guarded update and one restore preserve native references, separators and ordered attachments', async () => {
  const c = composer('@file  听写定稿');
  const ref = { occurrenceId: 'f', offset: 0, length: 5, source: 'file', ref: 'a.pdf' };
  c.input.occurrences.push(ref);
  await c.answer();
  assert.deepEqual(c.calls.map(call => call.body.draft), ['听写定稿', '听写定稿']);
  assert.deepEqual(c.writes, [{ text: '生成网页', start: 3, end: 7, draftRev: 7 }]);
  assert.equal(c.input.draft, '@file  生成网页');
  const restore = c.get('link').props.onClick;
  restore();
  restore();
  assert.equal(c.input.draft, '@file  听写定稿');
  assert.equal(c.writes.length, 2);
  assert.equal(c.input.occurrences[0], ref);
  assert.deepEqual(c.input.attachmentIds, ['b', 'a']);
  assert.equal(c.get('link'), undefined);
});

test('split request copies only the suggestion, without replacing intervening references', async () => {
  const c = composer('设计@file首页');
  c.input.occurrences.push({ occurrenceId: 'file', offset: 2, length: 5 });
  await c.answer();
  assert.equal(c.calls[0].body.draft, '设计\n首页');
  assert.equal(c.get('popover').props['data-phase'], 'copy');
  await c.get('primary').props.onClick();
  assert.deepEqual(c.copies, ['生成网页']);
  assert.equal(c.input.draft, '设计@file首页');
  assert.deepEqual(c.writes, []);
});

test('missing, throwing or refusing insertion never claims success, clipboard denial permits manual copy', async () => {
  for (const action of [undefined, () => false, () => { throw Error(); }]) {
    const c = composer();
    c.actions.insertText = action;
    c.sandbox.navigator.clipboard = null;
    await c.answer();
    assert.equal(c.get('link'), undefined);
    assert.equal(c.get('popover').props['data-phase'], 'copy');
    if (action) assert.match(c.get('qhead').children[0], /Could not update/);
    await c.get('primary').props.onClick();
    assert.equal(c.get('pop-body').children[1].props.value, clear.text);
    assert.equal(c.input.draft, '听写定稿');
  }
});

test('same-text revision, reordered attachments and sending discard late updates and copy offers', async () => {
  for (const change of [i => i.draftRev += 2, i => i.attachmentIds.reverse(), i => i.phase = 'sending']) {
    const c = composer();
    const reply = c.reply;
    let resolve;
    c.reply = n => n === 1 ? reply(n) : new Promise(done => { resolve = done; });
    await c.answer();
    change(c.input);
    c.get('btn');
    assert.equal(c.calls[1].signal.aborted, true);
    resolve(clear);
    await tick();
    assert.deepEqual(c.writes, []);
    assert.equal(c.get('popover'), undefined);
    assert.equal(c.get('link'), undefined);
  }
});

test('editing back to identical text, session teardown or a new round retires restore', async () => {
  for (const reason of ['edit', 'leave', 'restart']) {
    const c = composer();
    await c.answer();
    const restore = c.get('link').props.onClick;
    if (reason === 'edit') c.input.draftRev += 2;
    if (reason === 'leave') { c.leave(); c.get('btn', 'B'); }
    if (reason === 'restart') c.get('btn').props.onClick();
    assert.equal(c.get('link'), undefined);
    restore();
    assert.equal(c.writes.length, 1);
  }
});

test('commands, long requests, attachments alone and references alone never reach the model', () => {
  for (const text of ['  /help', '😀'.repeat(8001), ' ', '@file']) {
    const c = composer(text);
    if (text === '@file') c.input.occurrences.push({ offset: 0, length: 5 });
    const button = c.get('btn');
    if (text === ' ' || text === '@file') assert.equal(button.props.disabled, true);
    button.props.onClick();
    assert.equal(c.calls.length, 0);
  }
});

test('IME owns Enter and Escape, ordinary Enter stays inside the answer field', async () => {
  const c = composer();
  c.get('btn').props.onClick();
  await tick();
  const keydown = c.get('input').props.onKeyDown;
  let prevented = 0, stopped = 0;
  for (const [key, isComposing] of [['Enter', true], ['Escape', true], ['Enter', false]]) {
    keydown({ key, nativeEvent: { isComposing }, preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  }
  assert.equal(prevented, 1);
  assert.equal(stopped, 3);
  assert.equal(c.calls.length, 1);
});

function keyboardComposer() {
  const c = composer();
  const doc = new EventTarget();
  const editor = {
    isContentEditable: true, matches: () => false, querySelectorAll: () => [],
    children: [{ nodeType: 3, nodeValue: c.input.draft }],
    getClientRects: () => [1], focus() { doc.activeElement = editor; },
  };
  const card = { querySelector: s => s === '[data-composer-input]' ? editor : null };
  c.root = { closest: s => s === '[data-composer-card]' ? card : null, contains: el => el === c.root };
  delete c.sandbox.window; // Keep inline rendering while exercising the document listener.
  c.sandbox.MutationObserver = class { observe() {} disconnect() {} };
  c.sandbox.document = Object.assign(doc, {
    activeElement: c.root, hasFocus: () => true, querySelector: () => null,
    querySelectorAll: s => c.menu && s.includes('[role="menu"]') ? [{ getClientRects: () => [1] }] : [],
  });
  c.escape = ({ handled, ...props } = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', repeat: false }, props);
    if (handled) event.preventDefault();
    doc.dispatchEvent(event);
    return event.defaultPrevented;
  };
  c.release = () => doc.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Escape' }));
  c.reply = () => ({ ok: true, kind: 'questions', questions: [question] });
  return Object.assign(c, { doc, editor });
}

test('held Escape leaves the answered question open after the host menu closes', async () => {
  const c = keyboardComposer();
  c.get('btn').props.onClick();
  await tick();
  c.get('input').props.onChange({ target: { value: '网页' } });
  const menuButton = {};
  c.doc.activeElement = menuButton;
  c.menu = true;
  assert.equal(c.escape(), false);
  c.menu = false;
  assert.equal(c.get('input').props.value, '网页');
  assert.equal(c.escape({ repeat: true }), true);
  assert.equal(c.get('input')?.props.value, '网页');
  assert.equal(c.doc.activeElement, menuButton);
  c.release();
  assert.equal(c.escape(), true);
  assert.equal(c.get('popover'), undefined);
  assert.equal(c.doc.activeElement, menuButton);
  assert.equal(c.calls.length, 1);
  assert.deepEqual(c.writes, []);
});

for (const phase of ['during analysis', 'after answering']) {
  test('held Escape preserves a reopened round ' + phase, async () => {
    const c = keyboardComposer();
    c.get('btn').props.onClick();
    await tick();
    assert.ok(c.get('choice'));
    assert.equal(c.escape(), true);
    assert.equal(c.get('popover'), undefined);
    assert.equal(c.doc.activeElement, c.editor);
    c.doc.activeElement = c.root;
    const pending = phase === 'during analysis' ? Promise.withResolvers() : null;
    if (pending) c.reply = () => pending.promise;
    c.get('btn').props.onClick();
    await tick();
    if (pending) {
      assert.equal(c.get('popover').props['data-phase'], 'analyzing');
    } else {
      c.get('choice').props.onChange();
      assert.equal(c.get('choice').props.checked, true);
    }
    assert.equal(c.escape({ repeat: true }), true);
    assert.equal(c.calls[1].signal.aborted, false);
    assert.equal(c.doc.activeElement, c.root);
    if (pending) assert.equal(c.get('popover')?.props['data-phase'], 'analyzing');
    else assert.equal(c.get('choice')?.props.checked, true);
    c.release();
    assert.equal(c.escape(), true);
    assert.equal(c.get('popover'), undefined);
    if (pending) {
      assert.equal(c.calls[1].signal.aborted, true);
      pending.resolve({ ok: true, kind: 'questions', questions: [question] });
      await tick();
      assert.equal(c.get('popover'), undefined);
    }
    assert.equal(c.doc.activeElement, c.editor);
    assert.equal(c.calls.length, 2);
    assert.deepEqual(c.writes, []);
  });
}

test('the document Escape listener defers to IME and previously handled keys', async () => {
  const c = keyboardComposer();
  c.get('btn').props.onClick();
  await tick();
  assert.ok(c.get('choice'));
  for (const props of [{ isComposing: true }, { keyCode: 229 }, { handled: true }]) {
    assert.equal(c.escape(props), !!props.handled);
    c.release();
    assert.ok(c.get('choice'));
    assert.equal(c.doc.activeElement, c.root);
  }
  assert.equal(c.escape(), true);
  assert.equal(c.get('popover'), undefined);
  assert.deepEqual(c.writes, []);
});

test('visible composer receives focus only while clarification still owns it', () => {
  const c = composer();
  let focused = 0;
  const editor = { isContentEditable: true, getClientRects: () => [1], focus() { focused++; } };
  const root = { closest: s => s === '[hidden]' ? null : { querySelector: sel => sel === '[data-composer-input]' ? editor : null }, contains: active => active === root };
  const view = { root: { current: root }, panel: { current: null } };
  const doc = c.sandbox.document = { activeElement: root, hasFocus: () => true, querySelector: () => null };
  c.api.returnFocus(view);
  doc.activeElement = {};
  c.api.returnFocus(view);
  doc.activeElement = root;
  editor.getClientRects = () => [];
  c.api.returnFocus(view);
  assert.equal(focused, 1);
});

function wideActivity(c) {
  let busy = false, notify;
  const slot = '[data-slot="conversation.input.activity"]';
  const target = { closest: selector => selector === slot ? {} : null };
  const card = { querySelector: selector => selector === slot + ' [aria-busy="true"]' && busy ? target : null };
  c.root = { closest: selector => selector === '[data-composer-card]' ? card : null };
  c.sandbox.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe(node, options) {
      assert.equal(node, card);
      assert.ok(options.attributeFilter.includes('aria-busy'));
      assert.equal(options.childList, true);
    }
    disconnect() {}
  };
  return (next, publish = true) => {
    const oldValue = String(busy);
    busy = next;
    if (publish) notify([{ target, attributeName: 'aria-busy', oldValue }]);
  };
}

test('wide activity blocks stale clicks, aborts analysis and never queues a restart', async () => {
  const c = composer();
  const change = wideActivity(c);
  const click = c.get('btn').props.onClick;
  change(true, false);
  click();
  assert.equal(c.calls.length, 0);
  assert.equal(c.get('btn').props.disabled, true);
  change(false);
  assert.equal(c.get('btn').props.disabled, false);
  assert.equal(c.calls.length, 0);
  c.get('btn').props.onClick();
  change(true);
  assert.equal(c.calls[0].signal.aborted, true);
  change(false);
  await tick();
  assert.equal(c.calls.length, 1);
  assert.equal(c.get('popover'), undefined);
});

test('wide activity retires answers, a pending write or an existing restore without changing draft text', async () => {
  for (const phase of ['open', 'generating', 'done']) {
    const c = composer();
    const change = wideActivity(c);
    const reply = c.reply;
    let finish;
    if (phase === 'generating') c.reply = n => n === 1 ? reply(n) : new Promise(done => { finish = done; });
    if (phase === 'open') {
      c.get('btn').props.onClick();
      await tick();
      c.get('choice').props.onChange();
    } else await c.answer();
    const before = c.input.draft;
    change(true);
    if (finish) {
      assert.equal(c.calls[1].signal.aborted, true);
      finish(clear);
    }
    change(false);
    await tick();
    assert.equal(c.input.draft, before);
    assert.equal(c.get('link'), undefined);
    assert.equal(c.get('popover'), undefined);
    assert.equal(c.get('btn').props.disabled, false);
  }
});

test('busy activity before observer delivery vetoes write, restore and clipboard access', async () => {
  for (const phase of ['generating', 'done', 'copy']) {
    const c = composer();
    const change = wideActivity(c);
    if (phase === 'copy') delete c.actions.insertText;
    const reply = c.reply;
    let resolve;
    if (phase === 'generating') c.reply = n => n === 1 ? reply(n) : new Promise(done => { resolve = done; });
    await c.answer();
    const click = c.get(phase === 'done' ? 'link' : 'primary')?.props.onClick;
    const before = c.input.draft;
    change(true, false);
    if (resolve) resolve(clear);
    else await click();
    await tick();
    assert.equal(c.input.draft, before);
    assert.deepEqual(c.copies, []);
    assert.equal(c.get('link'), undefined);
    assert.equal(c.get('popover'), undefined);
  }
});
