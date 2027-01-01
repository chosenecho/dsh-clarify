import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const bundle = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const question = { question: '如何交付？', options: ['网页', '图片'] };
const clear = { ok: true, kind: 'clear', text: '生成网页' };
const nodeText = node => typeof node === 'string' ? node : (node?.children ?? []).map(nodeText).join('');

function composer(draft = '听写定稿', overrides = {}) {
  const input = { draft, phase: 'plain', draftRev: 7, occurrences: [], attachmentIds: ['b', 'a'], ...overrides };
  const calls = [], writes = [], copies = [], sends = [], effects = [], cleanups = [];
  const passive = [], disposers = [];
  let render, definition;
  const host = {
    input, calls, writes, copies, sends,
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
      const refs = [...input.occurrences].sort((a, b) => a.offset - b.offset);
      const toRaw = (index) => {
        let rawCursor = 0;
        let docCursor = 0;
        for (const ref of refs) {
          const gap = ref.offset - rawCursor;
          if (index <= docCursor + gap) return rawCursor + (index - docCursor);
          docCursor += gap;
          if (index <= docCursor + 1) return ref.offset + (index === docCursor + 1 ? ref.length : 0);
          docCursor += 1;
          rawCursor = ref.offset + ref.length;
        }
        return rawCursor + (index - docCursor);
      };
      const start = toRaw(span.start);
      const end = toRaw(span.end);
      input.draft = input.draft.slice(0, start) + text + input.draft.slice(end);
      input.draftRev++;
      return true;
    },
    submit(...args) { sends.push(args); assert.fail('unexpected send'); },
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

test('DOM reading rejects stale text, mismatched chips, blocked nodes and non-plain phases', () => {
  const { api } = composer();
  const atom = attr => ({ matches: selector => selector.includes(attr) });
  const plainEditor = text => ({
    isContentEditable: true, matches: () => false,
    children: [{ nodeType: 3, nodeValue: text }],
    querySelectorAll: () => [],
  });
  const baseInput = { draft: '草稿', phase: 'plain', draftRev: 7, occurrences: [], attachmentIds: ['b', 'a'] };
  const readable = api.readDraft(baseInput, plainEditor('草稿'));
  assert.equal(readable.draft, '草稿');
  assert.equal(readable.start, 0);
  assert.equal(readable.end, 2);
  assert.equal(readable.draftRev, 7);
  assert.equal(readable.structure, JSON.stringify([['b', 'a'], []]));
  assert.equal(api.readDraft(baseInput, plainEditor('旧草稿')), null);
  assert.equal(api.readDraft({ ...baseInput, phase: 'sending' }, plainEditor('草稿')), null);
  assert.equal(api.readDraft({ ...baseInput, phase: 'claimed' }, plainEditor('草稿')), null);
  const chip = atom('data-composer-chip');
  const mismatchedChip = {
    isContentEditable: true, matches: () => false, children: [chip],
    querySelectorAll: selector => (selector.includes('data-composer-chip') ? [chip] : []),
  };
  assert.equal(api.readDraft({ ...baseInput, draft: '@file' }, mismatchedChip), null);
  const staleDom = {
    isContentEditable: true, matches: () => false,
    children: [chip, { nodeType: 3, nodeValue: '  草稿' }],
    querySelectorAll: selector => (selector.includes('data-composer-chip') ? [chip] : []),
  };
  assert.equal(api.readDraft({ ...baseInput, draft: '@file 别的', occurrences: [{ occurrenceId: 'f', offset: 0, length: 5 }] }, staleDom), null);
  const blocked = {
    isContentEditable: true, matches: () => false,
    children: [{ matches: selector => selector.includes('data-composer-command') }],
    querySelectorAll: () => [],
  };
  assert.equal(api.readDraft(baseInput, blocked), null);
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
  assert.deepEqual(c.writes[1], { text: '听写定稿', start: 3, end: 7, draftRev: 8 });
  assert.equal(c.input.occurrences[0], ref);
  assert.deepEqual(c.input.attachmentIds, ['b', 'a']);
  assert.equal(c.get('link'), undefined);
  assert.deepEqual(c.sends, []);
});

test('single request after a trailing reference is updated in place without disturbing the reference', async () => {
  const c = composer('听写定稿@file');
  const ref = { occurrenceId: 'f', offset: 4, length: 5, source: 'file', ref: 'a.pdf' };
  c.input.occurrences.push(ref);
  await c.answer();
  assert.deepEqual(c.calls.map(call => call.body.draft), ['听写定稿', '听写定稿']);
  assert.deepEqual(c.writes, [{ text: '生成网页', start: 0, end: 4, draftRev: 7 }]);
  assert.equal(c.input.draft, '生成网页@file');
  assert.equal(c.input.occurrences[0], ref);
  c.get('link').props.onClick();
  assert.equal(c.input.draft, '听写定稿@file');
  assert.deepEqual(c.writes[1], { text: '听写定稿', start: 0, end: 4, draftRev: 8 });
  assert.equal(c.input.occurrences[0], ref);
  assert.equal(c.get('link'), undefined);
  assert.deepEqual(c.sends, []);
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
  assert.deepEqual(c.sends, []);
});

test('missing, throwing or refusing insertion never claims success, clipboard denial permits manual copy', async () => {
  for (const action of [undefined, () => false, () => { throw Error(); }]) {
    const c = composer();
    c.actions.insertText = action;
    c.sandbox.navigator.clipboard = null;
    await c.answer();
    assert.equal(c.get('link'), undefined);
    const popover = c.get('popover');
    assert.equal(popover.props['data-phase'], 'copy');
    assert.equal(popover.props['aria-label'], 'Copy suggestion');
    assert.equal(nodeText(c.get('primary')), 'Copy suggestion');
    assert.equal(c.get('qhead').children[0], action ? 'Could not update the draft. Original unchanged.' : 'Original draft unchanged');
    await c.get('primary').props.onClick();
    assert.equal(c.get('pop-body').children[1].props.value, clear.text);
    assert.equal(c.input.draft, '听写定稿');
    assert.deepEqual(c.copies, []);
    assert.deepEqual(c.sends, []);
  }
});

test('copied suggestion closes the offer, reports success and never changes the draft', async () => {
  for (const action of [undefined, () => false, () => { throw Error(); }]) {
    const c = composer();
    c.actions.insertText = action;
    await c.answer();
    assert.equal(c.get('popover').props['data-phase'], 'copy');
    await c.get('primary').props.onClick();
    assert.deepEqual(c.copies, [clear.text]);
    assert.equal(c.input.draft, '听写定稿');
    assert.deepEqual(c.writes, []);
    assert.equal(c.get('link'), undefined);
    assert.equal(c.get('popover'), undefined);
    const toast = c.get('toast');
    assert.equal(nodeText(toast), 'Suggestion copied');
    assert.equal(toast.props.role, 'status');
    assert.equal(toast.props['data-tone'], 'info');
    assert.deepEqual(c.sends, []);
  }
});

test('refused restore keeps the updated draft and revert offer, reports failure and can be retried', async () => {
  const c = composer();
  await c.answer();
  assert.equal(c.input.draft, '生成网页');
  const restore = c.get('link').props.onClick;
  const workingInsert = c.actions.insertText;
  c.actions.insertText = (text, span) => {
    c.writes.push({ text, ...span, refused: true });
    return false;
  };
  restore();
  assert.equal(c.input.draft, '生成网页');
  assert.equal(c.writes.length, 2);
  assert.ok(c.get('link'));
  const toast = c.get('toast');
  assert.equal(nodeText(toast), 'Could not restore the draft');
  assert.equal(toast.props['data-tone'], 'error');
  assert.equal(c.calls.length, 2);
  c.actions.insertText = workingInsert;
  restore();
  assert.equal(c.input.draft, '听写定稿');
  assert.equal(c.writes.length, 3);
  assert.equal(c.get('link'), undefined);
  assert.equal(c.get('popover'), undefined);
  assert.deepEqual(c.sends, []);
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
    assert.deepEqual(c.sends, []);
  }
});

test('editing back to identical text, sending, attachment or reference changes, session teardown and a new round retire restore', async () => {
  for (const reason of ['edit', 'send', 'attachment', 'reference', 'leave', 'restart']) {
    const c = composer();
    await c.answer();
    const restore = c.get('link').props.onClick;
    if (reason === 'edit') c.input.draftRev += 2;
    if (reason === 'send') c.input.phase = 'sending';
    if (reason === 'attachment') c.input.attachmentIds.reverse();
    if (reason === 'reference') c.input.occurrences.push({ occurrenceId: 'late', offset: 0, length: 1 });
    if (reason === 'leave') { c.leave(); c.get('btn', 'B'); }
    if (reason === 'restart') c.get('btn').props.onClick();
    assert.equal(c.get('link'), undefined, reason);
    restore();
    assert.equal(c.writes.length, 1, reason);
    assert.equal(c.input.draft, '生成网页', reason);
    assert.deepEqual(c.sends, [], reason);
  }
});

test('replacing a reference identity with identical text and range discards pending updates and retires restore', async () => {
  const makeReference = () => ({ occurrenceId: 'f', offset: 0, length: 5, source: 'file', ref: 'a.pdf' });
  const variants = [
    ref => ({ ...ref, occurrenceId: 'f2' }),
    ref => ({ ...ref, source: 'memo' }),
    ref => ({ ...ref, ref: 'b.pdf' }),
  ];
  for (const replace of variants) {
    const pending = composer('@file  听写定稿');
    const pendingRef = makeReference();
    pending.input.occurrences.push(pendingRef);
    const reply = pending.reply;
    let resolve;
    pending.reply = n => n === 1 ? reply(n) : new Promise(done => { resolve = done; });
    await pending.answer();
    assert.equal(pending.calls.length, 2);
    assert.equal(pending.calls[1].body.draft, '听写定稿');
    const beforePending = pending.api.readDraft(pending.input);
    assert.equal(beforePending.draft, '听写定稿');
    pending.input.occurrences[0] = replace(pendingRef);
    assert.equal(pending.input.occurrences.length, 1);
    assert.equal(pending.input.occurrences[0].offset, pendingRef.offset);
    assert.equal(pending.input.occurrences[0].length, pendingRef.length);
    const afterPending = pending.api.readDraft(pending.input);
    assert.equal(afterPending.draft, beforePending.draft);
    assert.equal(afterPending.start, beforePending.start);
    assert.equal(afterPending.end, beforePending.end);
    assert.equal(afterPending.draftRev, beforePending.draftRev);
    assert.notEqual(afterPending.structure, beforePending.structure);
    pending.get('btn');
    assert.equal(pending.calls[1].signal.aborted, true);
    resolve(clear);
    await tick();
    assert.deepEqual(pending.writes, []);
    assert.equal(pending.input.draft, '@file  听写定稿');
    assert.equal(pending.get('popover'), undefined);
    assert.equal(pending.get('link'), undefined);
    assert.deepEqual(pending.sends, []);

    const done = composer('@file  听写定稿');
    const doneRef = makeReference();
    done.input.occurrences.push(doneRef);
    await done.answer();
    assert.equal(done.input.draft, '@file  生成网页');
    const restore = done.get('link').props.onClick;
    const beforeRestore = done.api.readDraft(done.input);
    assert.equal(beforeRestore.draft, '生成网页');
    done.input.occurrences[0] = replace(doneRef);
    assert.equal(done.input.occurrences.length, 1);
    assert.equal(done.input.occurrences[0].offset, doneRef.offset);
    assert.equal(done.input.occurrences[0].length, doneRef.length);
    const afterRestore = done.api.readDraft(done.input);
    assert.equal(afterRestore.draft, beforeRestore.draft);
    assert.equal(afterRestore.start, beforeRestore.start);
    assert.equal(afterRestore.end, beforeRestore.end);
    assert.equal(afterRestore.draftRev, beforeRestore.draftRev);
    assert.notEqual(afterRestore.structure, beforeRestore.structure);
    assert.equal(done.input.draft, '@file  生成网页');
    assert.equal(done.get('link'), undefined);
    restore();
    assert.equal(done.writes.length, 1);
    assert.equal(done.input.draft, '@file  生成网页');
    assert.deepEqual(done.sends, []);
  }
});

test('blank, attachment-only, reference-only and non-editable drafts stay disabled without a request', () => {
  const cases = [
    { draft: '' },
    { draft: '   ' },
    { draft: '', attachmentIds: ['a'] },
    { draft: '@file', occurrences: [{ occurrenceId: 'f', offset: 0, length: 5 }], attachmentIds: ['a'] },
    { draft: '听写定稿', phase: 'sending' },
    { draft: '听写定稿', phase: 'claimed' },
  ];
  for (const overrides of cases) {
    const c = composer(overrides.draft ?? '', overrides);
    const button = c.get('btn');
    assert.equal(button.props.disabled, true, JSON.stringify(overrides));
    button.props.onClick();
    assert.equal(c.calls.length, 0, JSON.stringify(overrides));
    assert.equal(c.get('popover'), undefined, JSON.stringify(overrides));
    assert.equal(c.input.draft, overrides.draft ?? '', JSON.stringify(overrides));
  }
});

test('slash drafts enter analysis and rewrite only on request and restore without sending', async () => {
  for (const draft of ['/', '/tmp/notes', '/help', '  /help']) {
    const c = composer(draft);
    assert.equal(c.get('btn').props.disabled, false);
    await tick();
    assert.equal(c.calls.length, 0);
    await c.answer();
    assert.deepEqual(c.calls.map(call => call.body.draft), [draft, draft]);
    assert.equal(c.input.draft, '生成网页');
    c.get('link').props.onClick();
    assert.equal(c.input.draft, draft);
    assert.deepEqual(c.sends, []);
  }
});

test('overlong drafts are rejected before calling the model', async () => {
  const cases = [
    { draft: '/' + '字'.repeat(8000), message: 'The draft is too long (8000 characters max). Split it and try again.' },
    { draft: '😀'.repeat(8001), message: 'The draft is too long (8000 characters max). Split it and try again.' },
  ];
  for (const { draft, message } of cases) {
    const c = composer(draft);
    const button = c.get('btn');
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    await tick();
    assert.equal(c.calls.length, 0);
    assert.equal(c.get('popover'), undefined);
    assert.equal(c.input.draft, draft);
    const toast = c.get('toast');
    assert.equal(toast.props.role, 'alert');
    assert.equal(toast.props['data-tone'], 'error');
    assert.equal(nodeText(toast), message);
  }
});

test('character limit boundary accepts 8000 characters and ignores slashes inside a request', async () => {
  const maxDraft = '😀'.repeat(8000);
  const c = composer(maxDraft);
  assert.equal(c.get('btn').props.disabled, false);
  c.get('btn').props.onClick();
  await tick();
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].body.draft, maxDraft);
  assert.equal(c.get('popover').props['data-phase'], 'open');
  const withSlash = composer('保留 a/b 与 /api 路径');
  withSlash.get('btn').props.onClick();
  await tick();
  assert.equal(withSlash.calls.length, 1);
  assert.equal(withSlash.calls[0].body.draft, '保留 a/b 与 /api 路径');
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
  assert.deepEqual(c.sends, []);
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
  c.sandbox.MutationObserver = class { observe() {} takeRecords() { return []; } disconnect() {} };
  c.sandbox.document = Object.assign(doc, {
    activeElement: c.root, hasFocus: () => true, querySelector: () => null,
    querySelectorAll: s => (c.modal && s.includes('[aria-modal="true"]')) || (c.menu && s.includes('[role="menu"]'))
      ? [{ getClientRects: () => [1] }] : [],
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
  assert.deepEqual(c.sends, []);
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
    assert.deepEqual(c.sends, []);
  });
}

test('the document Escape listener defers to IME, visible upper layers and previously handled keys', async () => {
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
  c.modal = true;
  assert.equal(c.escape(), false);
  assert.ok(c.get('choice'));
  assert.equal(c.doc.activeElement, c.root);
  c.modal = false;
  c.release();
  assert.equal(c.escape(), true);
  assert.equal(c.get('popover'), undefined);
  assert.deepEqual(c.writes, []);
  assert.deepEqual(c.sends, []);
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
  editor.getClientRects = () => [1];
  doc.activeElement = root;
  doc.hasFocus = () => false;
  c.api.returnFocus(view);
  assert.equal(focused, 1);
  doc.hasFocus = () => true;
  doc.querySelector = selector => selector === '[aria-modal="true"]' ? {} : null;
  c.api.returnFocus(view);
  assert.equal(focused, 1);
});

test('live revision mismatch blocks submitting answers before any merge call or write', async () => {
  const c = composer();
  c.get('btn').props.onClick();
  await tick();
  c.get('choice').props.onChange();
  c.actions.captureInsertion = () => ({ draftRev: c.input.draftRev - 1 });
  c.get('primary').props.onClick();
  await tick();
  assert.equal(c.calls.length, 1);
  assert.deepEqual(c.writes, []);
  assert.equal(c.input.draft, '听写定稿');
  assert.equal(c.get('popover'), undefined);
  assert.equal(c.get('link'), undefined);
  assert.equal(nodeText(c.get('toast')), 'The draft changed. Clarification closed without overwriting it.');
  assert.deepEqual(c.sends, []);
});

function wideActivity(c) {
  let busy = false, notify;
  const slot = '[data-slot="conversation.input.activity"]';
  const target = { closest: selector => selector === slot ? {} : null };
  const card = {
    querySelector: selector => selector === slot + ' [aria-busy="true"]' && busy ? target : null,
    querySelectorAll: () => busy ? [target] : [],
  };
  c.root = { closest: selector => selector === '[data-composer-card]' ? card : null };
  c.sandbox.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe(node, options) {
      assert.equal(node, card);
      assert.ok(options.attributeFilter.includes('aria-busy'));
      assert.ok(options.attributeFilter.includes('data-slot'));
      assert.equal(options.attributeOldValue, true);
      assert.equal(options.subtree, true);
      assert.equal(options.childList, true);
    }
    takeRecords() { return []; }
    disconnect() {}
  };
  return (next, publish = true) => {
    const oldValue = String(busy);
    busy = next;
    if (publish) notify([{ target, attributeName: 'aria-busy', oldValue }]);
  };
}

// Deliver both mutations together, or leave them queued until an action drains
// them. A removed element no longer knows its former parent at delivery time.
function activityPulse(c) {
  const slot = '[data-slot="conversation.input.activity"]';
  const busy = '[aria-busy="true"]';
  let notify, records = [];
  function element(selectors = [], children = []) {
    const result = {
      matches: selector => selectors.includes(selector),
      closest(selector) { return this.matches(selector) ? this : null; },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      querySelectorAll(selector) {
        return children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
      },
      contains(node) { return node === this || children.some(child => child.contains(node)); },
    };
    for (const child of children) child.parentElement = result;
    return result;
  }
  const card = element(), activity = element([slot]);
  activity.parentElement = card;
  c.root = { closest: selector => selector === '[data-composer-card]' ? card : null };
  c.sandbox.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe(node) { assert.equal(node, card); }
    takeRecords() { return records.splice(0); }
    disconnect() {}
  };
  return (shape = 'leaf', deliver = true) => {
    const leaf = element(['idle', 'reset', 'renamed', 'idle-entry'].includes(shape) ? [] : [busy]);
    const target = ['outside', 'slot', 'wrapper'].includes(shape) ? card : activity;
    let node = leaf;
    if (shape === 'subtree' || shape === 'reset') node = element([], [leaf]);
    if (shape === 'slot' || shape === 'wrapper') node = element([slot], [leaf]);
    if (shape === 'wrapper') node = element([], [node]);
    if (shape === 'renamed' || shape === 'idle-entry') {
      const host = element([], [leaf]);
      host.parentElement = card;
      if (shape === 'idle-entry') records.push({ type: 'attributes', target: leaf, attributeName: 'aria-busy', oldValue: 'true' });
      records.push({ type: 'attributes', target: host, attributeName: 'data-slot', oldValue: 'buttons' });
      records.push({ type: 'attributes', target: host, attributeName: 'data-slot', oldValue: 'conversation.input.activity' });
      if (shape === 'renamed') records.push({ type: 'attributes', target: leaf, attributeName: 'aria-busy', oldValue: 'true' });
      if (deliver) notify(records.splice(0));
      return;
    }
    if (shape === 'nested' || shape === 'parent-first') {
      const box = element();
      const add = (parent, child) => ({ type: 'childList', target: parent, addedNodes: [child], removedNodes: [] });
      const remove = (parent, child) => ({ type: 'childList', target: parent, addedNodes: [], removedNodes: [child] });
      const teardown = [remove(box, leaf), remove(activity, box)];
      records.push(add(activity, box), add(box, leaf), ...(shape === 'nested' ? teardown : teardown.reverse()));
      if (deliver) notify(records.splice(0));
      return;
    }
    records.push({ type: 'childList', target, addedNodes: [node], removedNodes: [] });
    if (shape === 'reset') records.push({ type: 'attributes', target: leaf, attributeName: 'aria-busy', oldValue: 'true' });
    records.push({ type: 'childList', target, addedNodes: [], removedNodes: [node] });
    if (shape === 'moved') {
      leaf.parentElement = card;
      records.push({ type: 'childList', target: card, addedNodes: [leaf], removedNodes: [] });
      records.push({ type: 'attributes', target: leaf, attributeName: 'aria-busy', oldValue: 'false' });
    }
    if (deliver) notify(records.splice(0));
  };
}

test('short busy activity retires a pending rewrite even after its nodes disappear', async () => {
  for (const shape of ['leaf', 'subtree', 'slot', 'wrapper', 'reset', 'nested', 'parent-first', 'renamed']) {
    for (const delivered of [true, false]) {
      const c = composer();
      const pulse = activityPulse(c);
      const original = c.reply;
      let resolve;
      c.reply = n => n === 1 ? original(n) : new Promise(done => { resolve = done; });
      await c.answer();
      pulse(shape, delivered);
      if (delivered) assert.equal(c.calls[1].signal.aborted, true, shape);
      resolve(clear);
      await tick();
      assert.equal(c.input.draft, '听写定稿', shape);
      assert.deepEqual(c.writes, []);
      assert.equal(c.get('popover'), undefined);
      assert.equal(c.get('link'), undefined);
      assert.equal(c.get('btn').props.disabled, false);
      assert.deepEqual(c.sends, []);
      c.leave();
    }
  }
});

test('short activity also cancels stale submit, restore and copy before observer delivery', async () => {
  for (const phase of ['open', 'done', 'copy']) {
    for (const delivered of [true, false]) {
      const c = composer();
      const pulse = activityPulse(c);
      if (phase === 'copy') delete c.actions.insertText;
      if (phase === 'open') {
        c.get('btn').props.onClick();
        await tick();
        c.get('choice').props.onChange();
      } else await c.answer();
      const click = c.get(phase === 'done' ? 'link' : 'primary').props.onClick;
      const before = [c.input.draft, c.input.draftRev, c.calls.length, c.writes.length];
      pulse('subtree', delivered);
      await click();
      await tick();
      assert.deepEqual([c.input.draft, c.input.draftRev, c.calls.length, c.writes.length], before);
      assert.deepEqual(c.copies, []);
      assert.deepEqual(c.sends, []);
      assert.equal(c.get('link'), undefined);
      assert.equal(c.get('popover'), undefined);
      c.leave();
    }
  }
});

test('idle activity updates and ordinary busy toolbar buttons preserve rewrite and restore', async () => {
  const c = composer();
  const pulse = activityPulse(c);
  const reply = c.reply;
  let resolve;
  c.reply = n => n === 1 ? reply(n) : new Promise(done => { resolve = done; });
  await c.answer();
  pulse('idle-entry');
  pulse('moved');
  pulse('idle');
  pulse('outside');
  assert.equal(c.calls[1].signal.aborted, false);
  resolve(clear);
  await tick();
  assert.equal(c.input.draft, '生成网页');
  const restore = c.get('link').props.onClick;
  pulse('idle-entry', false);
  pulse('moved', false);
  pulse('idle', false);
  pulse('outside', false);
  restore();
  assert.equal(c.input.draft, '听写定稿');
  assert.equal(c.writes.length, 2);
  assert.deepEqual(c.sends, []);
  c.leave();
});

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
  assert.deepEqual(c.sends, []);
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
    assert.deepEqual(c.sends, []);
  }
});

test('Clarify and restore work without a mode picker and never send the draft', async () => {
  const c = composer('检查草稿结构');
  c.input.phase = 'plain';
  assert.equal(c.get('btn').props.disabled, false);
  await c.answer();
  assert.equal(c.input.draft, '生成网页');
  assert.deepEqual(c.sends, []);
  assert.ok(c.get('link'));
  assert.deepEqual(c.writes, [{ text: '生成网页', start: 0, end: 6, draftRev: 7 }]);
  assert.equal(c.input.draftRev, 8);
  c.get('link').props.onClick();
  assert.equal(c.input.draft, '检查草稿结构');
  assert.equal(c.input.draftRev, 9);
  assert.deepEqual(c.sends, []);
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
    assert.deepEqual(c.sends, []);
  }
});
