import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const CLIENT_SOURCE = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');

const audience = {
  question: '这个登录页主要给谁用？',
  multiple: false,
  options: ['公司内部员工', '面向外部用户', '只是练习或演示'],
};
const deliverable = {
  question: '这次想拿到什么？',
  multiple: false,
  options: ['可运行的页面代码', '可交互的原型', '只要实现方案'],
};
const constraints = {
  question: '技术上有什么约束？',
  multiple: true,
  options: ['沿用现有项目技术栈', '用 React', '没有特别要求，你来决定'],
};

function createReact() {
  const Fragment = Symbol('react.fragment');
  const pendingEffects = [];
  const cleanups = [];
  const React = {
    Fragment,
    createElement(type, props, ...children) {
      const next = Object.assign({}, props ?? {});
      if (children.length === 1) next.children = children[0];
      else if (children.length > 1) next.children = children;
      else if (!('children' in next)) next.children = null;
      return { type, props: next };
    },
    useCallback(fn) { return fn; },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value, () => {}];
    },
    useRef(initial) { return { current: initial }; },
    useEffect(fn) { pendingEffects.push(fn); },
    useLayoutEffect(fn) { pendingEffects.push(fn); },
    flushEffects() {
      for (const fn of pendingEffects.splice(0)) {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
    },
    unmountAll() {
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
  return React;
}

function expand(node, React) {
  if (node === null || node === undefined || node === false || node === true) return null;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.flatMap((child) => {
    const value = expand(child, React);
    return value === null ? [] : Array.isArray(value) ? value : [value];
  });
  if (typeof node.type === 'function') return expand(node.type(node.props), React);
  if (node.type === React.Fragment) return expand(node.props.children, React);
  return {
    type: node.type,
    props: node.props,
    children: (() => {
      const value = expand(node.props.children, React);
      return value === null ? [] : Array.isArray(value) ? value : [value];
    })(),
  };
}

function findAll(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found);
    return found;
  }
  if (node === null || typeof node === 'string') return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) findAll(child, predicate, found);
  return found;
}

function findOne(node, predicate) {
  const found = findAll(node, predicate);
  assert.equal(found.length, 1, 'expected exactly one matching element');
  return found[0];
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node.children.map(textOf).join('');
}

function hasClass(name) {
  return (node) => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(name);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, label = 'condition', timeoutMs = 2500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.fail('timed out waiting for ' + label);
}

/**
 * Load the browser bundle into a VM with a tiny synchronous React test
 * renderer, a fake slots/locale context, and a programmable fetch. There is no
 * `document` in the VM, so the real bundle renders its overlay inline instead
 * of portalling it; the browser-only placement path is covered separately by
 * the pure computeGeometry helper.
 */
function createClient(language = 'zh') {
  const React = createReact();
  let definition = null;
  let fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, code: 'UNKNOWN' }) });
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value; } } },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    DOMException,
    Promise,
    fetch: (...args) => fetchImpl(...args),
  };
  vm.runInNewContext(CLIENT_SOURCE, sandbox, { filename: 'client.js' });
  assert.ok(definition, 'bundle registered with the module loader');
  assert.equal(definition.id, 'dsh-clarify-together');
  const module = definition.factory((id) => {
    assert.equal(id, 'react');
    return React;
  });
  const slots = [];
  const localeRegistrations = [];
  const ctx = {
    effect(fn) { return fn(); },
    locale: {
      register(ns, dicts) {
        localeRegistrations.push({ ns, dicts });
        return () => {};
      },
      bind(ns) {
        return (key, params = {}) => {
          const entry = localeRegistrations.find((item) => item.ns === ns);
          const value = entry?.dicts?.[language]?.[key] ?? entry?.dicts?.en?.[key] ?? key;
          return value.replace(/\{(\w+)\}/g, (token, name) => params[name] ?? token);
        };
      },
    },
    slots: {
      inject(name, callback) {
        const disposer = callback();
        return typeof disposer === 'function' ? disposer : () => {};
      },
      register(options, render) {
        slots.push({ options, render });
        return () => {};
      },
    },
  };
  module.apply(ctx);
  const buttonSlot = slots.find((slot) => slot.options.id === 'dsh-clarify-together-button');
  assert.ok(buttonSlot, 'button slot registered');

  let draft = '';
  let draftRev = 0;
  const setDraftCalls = [];
  const inputActions = {
    captureInsertion: () => ({ draftRev }),
    insertText(text, span) {
      assert.equal(span.draftRev, draftRev);
      setDraftCalls.push(text);
      draft = draft.slice(0, span.start) + text + draft.slice(span.end);
      draftRev++;
      return true;
    },
  };
  function renderButton() {
    const injected = typeof buttonSlot.options.inject === 'function' ? buttonSlot.options.inject('s1') : {};
    const props = Object.assign({
      sessionId: 's1',
      useInput: (selector) => selector({ draft, draftRev, phase: 'plain', attachmentIds: [], occurrences: [] }),
      inputActions,
    }, injected);
    return expand(buttonSlot.render(props), React);
  }
  return {
    module,
    slots,
    localeRegistrations,
    get draft() { return draft; },
    setLanguage(id) { language = id; },
    setDraftDirectly(text) { draftRev++; draft = text; },
    setDraftCalls,
    setFetch(fn) { fetchImpl = fn; },
    renderButton,
    flushEffects() { React.flushEffects(); },
    unmountAll() { React.unmountAll(); },
  };
}

function respondWith(...replies) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body), signal: init.signal });
    const reply = replies[calls.length - 1];
    assert.ok(reply, 'test provided a reply for every request');
    if (reply.throw) throw reply.throw;
    return { ok: true, status: 200, json: async () => reply.json };
  };
  fn.calls = calls;
  return fn;
}

function treeOf(client) {
  return client.renderButton();
}

function buttonOf(client) {
  return findOne(treeOf(client), hasClass('dsh-clarify-btn'));
}

function hasPopover(client) {
  return findAll(treeOf(client), hasClass('dsh-clarify-popover')).length > 0;
}

function popoverOf(client) {
  return findOne(treeOf(client), hasClass('dsh-clarify-popover'));
}

function questionTextOf(client) {
  return textOf(findOne(popoverOf(client), hasClass('dsh-clarify-qtext')));
}

function optionInputs(client) {
  return findAll(popoverOf(client), hasClass('dsh-clarify-choice'));
}

function otherInputOf(client) {
  return findOne(popoverOf(client), hasClass('dsh-clarify-input'));
}

function primaryOf(client) {
  return findOne(popoverOf(client), hasClass('dsh-clarify-primary'));
}

function backButtonOf(client) {
  return findAll(popoverOf(client), hasClass('dsh-clarify-back'));
}

function cancelOf(client) {
  return findOne(popoverOf(client), hasClass('dsh-clarify-cancel'));
}

async function openQuestions(client, draft, questions) {
  client.setDraftDirectly(draft);
  const fetch = respondWith({ json: { ok: true, kind: 'questions', questions } });
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'open question popover');
  return fetch;
}

function goToQuestion(client, target) {
  let guard = 0;
  while (hasPopover(client) && questionTextOf(client) !== target) {
    const primary = primaryOf(client);
    assert.equal(primary.props.disabled, false);
    primary.props.onClick();
    guard += 1;
    assert.ok(guard < 8, 'could not reach the requested question');
  }
}

test('client registers one composer entry and localized wording', () => {
  const client = createClient();
  assert.equal(client.slots.length, 1);
  const button = client.slots[0];
  assert.equal(button.options.id, 'dsh-clarify-together-button');
  assert.equal(button.options.name, 'conversation.input.right');
  assert.equal(button.options.order, 41);
  assert.equal(button.options.locale, 'dsh-clarify-together');
  const injected = button.options.inject('s1');
  assert.equal(injected.sessionId, 's1');
  assert.deepEqual(Object.keys(injected), ['sessionId']);
  assert.equal(client.localeRegistrations.length, 1);
  assert.equal(client.localeRegistrations[0].ns, 'dsh-clarify-together');
  assert.equal(client.localeRegistrations[0].dicts.zh.button, '澄清');
  assert.equal(client.localeRegistrations[0].dicts.en.button, 'Clarify');
  assert.equal('popoverTitle' in client.localeRegistrations[0].dicts.zh, true);
});

test('floating geometry centers the window on the button, clamps to the viewport and points the arrow at the button center', () => {
  const client = createClient();
  const place = client.module.__test.computeGeometry;
  assert.equal(typeof place, 'function');
  const centered = place({ left: 600, right: 700, width: 100, top: 700 }, 1280, 800);
  assert.equal(centered.width, 280);
  assert.equal(centered.left, 510);
  assert.equal(centered.arrowLeft, 140);
  assert.equal(centered.bottom, 112);
  assert.equal(centered.maxHeight, 678);
  const rightEdge = place({ left: 1200, right: 1300, width: 100, top: 700 }, 1280, 800);
  assert.equal(rightEdge.left, 990);
  assert.equal(rightEdge.arrowLeft, 260);
  const leftEdge = place({ left: 4, right: 104, width: 100, top: 700 }, 1280, 800);
  assert.equal(leftEdge.left, 10);
  assert.equal(leftEdge.arrowLeft, 44); // 54 - 10, still at the button center
  // The old portal transparency bug was caused by relying on --dsw-specific-menu outside the composer.
  assert.doesNotMatch(CLIENT_SOURCE, /--dsw-specific-menu/);
  assert.match(CLIENT_SOURCE, /getComputedStyle/);
  assert.match(CLIENT_SOURCE, /var\(--dsw-alias-bg-layer-1,#232324\)/);
  assert.match(CLIENT_SOURCE, /--dsh-clarify-origin-x/);
  assert.match(CLIENT_SOURCE, /transform-origin:var\(--dsh-clarify-origin-x,50%\) 100%/);
  // The same width is used for loading and questions. Available space above
  // the button caps the natural height, including on short viewports.
  for (const viewport of [240, 280, 288, 320, 1280]) {
    const geometry = place({ left: viewport - 64, width: 48, top: 206 }, viewport, 320);
    assert.equal(geometry.width, Math.min(280, viewport - 20));
    assert.ok(geometry.left >= 0 && geometry.left + geometry.width <= viewport);
    assert.equal(geometry.maxHeight, 184);
    assert.equal(geometry.bottom + geometry.maxHeight, 310);
  }
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-popover\{height:auto;/);
  assert.match(CLIENT_SOURCE, /maxHeight: placement\.maxHeight/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-pop-body\{[^}]*min-height:0;overflow-y:auto/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-qtext\{[^}]*white-space:normal;overflow-wrap:anywhere;word-break:break-word/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-option-text\{[^}]*white-space:normal;overflow-wrap:anywhere;word-break:break-word/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-input\{[^}]*field-sizing:content;height:auto;min-height:21px[^}]*white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word/);
  assert.match(CLIENT_SOURCE, /field\.scrollHeight/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-error\{[^}]*max-height:112px;overflow-y:auto[^}]*white-space:normal;overflow-wrap:anywhere;word-break:break-word/);
  assert.match(CLIENT_SOURCE, /prefers-reduced-motion:reduce\)/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-option\{transition:none;\}/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-mini\{[^}]*padding:6px 12px[^}]*white-space:nowrap/);
  assert.match(CLIENT_SOURCE, /\.dsh-clarify-mini \.dsh-clarify-arrow\{left:50%;margin-left:0;transform:translateX\(-50%\) rotate\(45deg\);\}/);
  assert.match(CLIENT_SOURCE, /const MINI_NOTICE_MS = 2000;/);
  assert.match(CLIENT_SOURCE, /notice\.compact === true \? MINI_NOTICE_MS : notice\.tone === 'error' \? ERROR_NOTICE_MS : NOTICE_MS/);
  assert.doesNotMatch(CLIENT_SOURCE, /信息已经足够明确/);
});

test('language changes retranslate prompts and pending errors without editing answers or calling the model', async () => {
  const client = createClient('en');
  const original = 'Make a login screen.';
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [constraints] } },
    { json: { ok: false, code: 'INTERNAL', message: 'private diagnostic' } },
  );
  client.setDraftDirectly(original);
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => popoverOf(client).props['data-phase'] === 'open', 'questions');
  optionInputs(client)[0].props.onChange();
  otherInputOf(client).props.onChange({ target: { value: 'Keep the API' } });
  const { dicts } = client.localeRegistrations[0];
  for (const id of Object.keys(dicts)) {
    client.setLanguage(id);
    assert.equal(textOf(findOne(popoverOf(client), hasClass('dsh-clarify-waiting'))), dicts[id].waiting);
    assert.equal(textOf(primaryOf(client)), dicts[id].done);
    assert.equal(otherInputOf(client).props.placeholder, dicts[id].extraPlaceholder);
    assert.equal(otherInputOf(client).props['aria-label'], dicts[id].otherAria.replace('{n}', '1'));
    assert.equal(questionTextOf(client), constraints.question);
    assert.equal(optionInputs(client)[0].props.checked, true);
    assert.equal(otherInputOf(client).props.value, 'Keep the API');
  }
  assert.equal(fetch.calls.length, 1);
  primaryOf(client).props.onClick();
  await waitFor(() => findAll(popoverOf(client), hasClass('dsh-clarify-error')).length === 1, 'error');
  for (const id of [...Object.keys(dicts), 'unsupported']) {
    client.setLanguage(id);
    const messages = dicts[id] ?? dicts.en;
    assert.equal(textOf(findOne(popoverOf(client), hasClass('dsh-clarify-error'))), messages.err_INTERNAL);
    assert.equal(textOf(primaryOf(client)), messages.retry);
    assert.equal(otherInputOf(client).props.value, 'Keep the API');
  }
  assert.equal(client.draft, original);
  assert.equal(fetch.calls.length, 2);
});

test('empty draft disables the button; text enables it', () => {
  const client = createClient();
  let button = buttonOf(client);
  assert.equal(button.props.disabled, true);
  assert.equal(textOf(button), '澄清');
  assert.equal(button.props['aria-haspopup'], 'dialog');
  assert.equal(button.props['aria-expanded'], undefined);
  client.setDraftDirectly('帮我做一个登录页面');
  button = buttonOf(client);
  assert.equal(button.props.disabled, false);
  assert.equal(textOf(button), '澄清');
});

test('analyzing: small floating dialog with spinner and Cancel; Cancel aborts the request without changing the draft', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  client.setDraftDirectly(original);
  let resolveFetch;
  const calls = [];
  client.setFetch((url, init) => {
    calls.push({ url, init });
    return new Promise((resolve) => { resolveFetch = resolve; });
  });
  buttonOf(client).props.onClick();
  let popover = popoverOf(client);
  assert.equal(popover.props['data-phase'], 'analyzing');
  assert.equal(popover.props.role, 'dialog');
  assert.equal(popover.props.style, undefined); // no DOM in VM -> inline overlay, no fixed coordinates
  assert.equal(findAll(popover, hasClass('dsh-clarify-arrow')).length, 1);
  assert.equal(findAll(popover, hasClass('dsh-clarify-spin')).length, 1);
  assert.equal(findAll(popover, hasClass('dsh-clarify-pop-title')).length, 0);
  assert.equal(textOf(findOne(popover, hasClass('dsh-clarify-busy-text'))), '正在分析');
  const dismiss = findOne(popover, hasClass('dsh-clarify-x'));
  assert.equal(dismiss.props['aria-label'], '关闭');
  let button = buttonOf(client);
  assert.equal(button.props.disabled, true);
  assert.equal(textOf(button), '澄清');
  assert.equal(button.props['aria-busy'], true);
  assert.equal(textOf(findOne(treeOf(client), hasClass('dsh-clarify-sr'))), '正在分析');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/dsh-clarify-together/api/clarify');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { sessionId: 's1', draft: original });

  dismiss.props.onClick();
  assert.equal(calls[0].init.signal.aborted, true);
  assert.equal(hasPopover(client), false);
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(findAll(treeOf(client), hasClass('dsh-clarify-toast')).length, 0);
  button = buttonOf(client);
  assert.equal(button.props.disabled, false);
  assert.equal(textOf(button), '澄清');
  // A late resolution after cancel is ignored.
  resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'questions', questions: [audience] }) });
  await sleep(15);
  assert.equal(hasPopover(client), false);
});

test('cancel then retry: a late reply cannot clear the new request', async () => {
  const client = createClient();
  const draft = '帮我做一个登录页面';
  client.setDraftDirectly(draft);
  const pending = [];
  client.setFetch((url, init) => new Promise(resolve => pending.push({ resolve, signal: init.signal })));
  const cancel = () => findOne(popoverOf(client), hasClass('dsh-clarify-x')).props.onClick();
  buttonOf(client).props.onClick();
  cancel();
  buttonOf(client).props.onClick();
  assert.equal(pending.length, 2);
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'enough' }) });
  await sleep(15);
  assert.equal(popoverOf(client).props['data-phase'], 'analyzing');
  assert.equal(pending[1].signal.aborted, false);
  cancel();
  assert.equal(pending[1].signal.aborted, true);
  assert.equal(hasPopover(client), false);
  assert.equal(client.draft, draft);
  assert.deepEqual(client.setDraftCalls, []);
});

test('enough: only an analysis request; shows the tiny “无需修改” bubble above the button and leaves the draft untouched', async () => {
  const client = createClient();
  const original = '用现有技术栈做一个公司内部登录页，只要可运行的前端代码，不要改后端接口。';
  client.setDraftDirectly(original);
  const fetch = respondWith({ json: { ok: true, kind: 'enough' } });
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  assert.equal(popoverOf(client).props['data-phase'], 'analyzing');
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-mini')).length === 1, 'enough mini bubble');
  const tree = treeOf(client);
  assert.equal(hasPopover(client), false);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
  const mini = findOne(tree, hasClass('dsh-clarify-mini'));
  assert.equal(textOf(mini), '已经说清楚了');
  assert.equal(mini.props.role, 'status');
  assert.equal(mini.props['aria-live'], 'polite');
  assert.equal(findAll(mini, hasClass('dsh-clarify-arrow')).length, 1);
  assert.equal(findAll(tree, hasClass('dsh-clarify-mini-wrap')).length, 1);
  assert.equal(fetch.calls.length, 1);
  assert.deepEqual(fetch.calls[0].body, { sessionId: 's1', draft: original });
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  const button = buttonOf(client);
  assert.equal(button.props.disabled, false);
  assert.equal(textOf(button), '澄清');
  assert.equal(findAll(tree, hasClass('dsh-clarify-link')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-updated')).length, 0);
});

test('the tiny no-change bubble auto-dismisses after about two seconds', async () => {
  const client = createClient();
  client.setDraftDirectly('用现有技术栈做一个内部登录页，只要可运行的前端代码。');
  client.setFetch(respondWith({ json: { ok: true, kind: 'enough' } }));
  buttonOf(client).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-mini')).length === 1, 'enough mini bubble');
  client.flushEffects(); // start the notice timer owned by the mounted component
  await sleep(2150);
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-mini')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-mini-wrap')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
});

test('main wizard flow with real responses: one question at a time, Next/Back, Other, Finish, merge, Revert without a success toast', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  const finalText = '帮我用现有项目的技术栈做一个可运行的公司内部登录界面，不要改后端接口。';
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [audience, deliverable, constraints] } },
    { json: { ok: true, kind: 'clear', text: finalText, changed: true } },
  );
  client.setDraftDirectly(original);
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'question popover');
  assert.equal(fetch.calls.length, 1);
  assert.deepEqual(fetch.calls[0].body, { sessionId: 's1', draft: original });

  // Step 1 / 3, only one question visible, floating dialog markup.
  let popover = popoverOf(client);
  assert.equal(popover.props['data-phase'], 'open');
  assert.equal(popover.props['aria-label'], '一起说清');
  assert.equal(findAll(popover, hasClass('dsh-clarify-arrow')).length, 1);
  assert.equal(findAll(popover, hasClass('dsh-clarify-qtext')).length, 1);
  assert.equal(textOf(findOne(popover, hasClass('dsh-clarify-progress'))), '1 / 3');
  assert.equal(questionTextOf(client), audience.question);
  assert.equal(findAll(popover, hasClass('dsh-clarify-multi')).length, 0);
  let options = optionInputs(client);
  assert.equal(options.length, 3);
  assert.ok(options.every((input) => input.props.type === 'radio' && input.props.checked === false));
  assert.equal(options[0].props.checked, false);
  assert.equal(otherInputOf(client).props.placeholder, '其他');
  assert.equal(otherInputOf(client).props['aria-label'], '第 1 题的其他回答');
  assert.equal(otherInputOf(client).props.maxLength, 500);
  assert.equal(otherInputOf(client).type, 'textarea');
  assert.equal(otherInputOf(client).props.rows, 1);
  assert.equal(backButtonOf(client).length, 0);
  assert.equal(textOf(primaryOf(client)), '下一题');
  assert.equal(primaryOf(client).props.disabled, false);
  assert.equal(textOf(cancelOf(client)), '取消');
  assert.equal(findAll(popover, hasClass('dsh-clarify-demo')).length, 0);
  assert.equal(findAll(popover, hasClass('dsh-clarify-foot-note-inline')).length, 0);
  assert.equal(findAll(popover, hasClass('dsh-clarify-pop-title')).length, 0);
  const head = findOne(popover, hasClass('dsh-clarify-pop-head'));
  assert.equal(textOf(findOne(head, hasClass('dsh-clarify-qtext'))), audience.question);
  assert.equal(textOf(findOne(head, hasClass('dsh-clarify-progress'))), '1 / 3');
  let button = buttonOf(client);
  assert.equal(button.props.disabled, true);
  assert.equal(button.props['aria-expanded'], 'true');
  assert.equal(textOf(findOne(treeOf(client), hasClass('dsh-clarify-sr'))), '等待回答 第 1 题，共 3 题。 ' + audience.question);

  // Q1 single choice + Other mutual exclusion.
  options[0].props.onChange();
  assert.equal(optionInputs(client)[0].props.checked, true);
  optionInputs(client)[1].props.onChange();
  options = optionInputs(client);
  assert.equal(options[0].props.checked, false);
  assert.equal(options[1].props.checked, true);
  otherInputOf(client).props.onChange({ target: { value: '自定义回答' } });
  options = optionInputs(client);
  assert.equal(options[1].props.checked, false);
  assert.equal(otherInputOf(client).props.value, '自定义回答');
  options[0].props.onChange();
  options = optionInputs(client);
  assert.equal(options[0].props.checked, true);
  assert.equal(otherInputOf(client).props.value, '');
  assert.equal(findAll(popoverOf(client), hasClass('is-selected')).length, 1);

  // Next -> Q2, Back appears and preserves answers both ways.
  primaryOf(client).props.onClick();
  assert.equal(questionTextOf(client), deliverable.question);
  assert.equal(textOf(findOne(popoverOf(client), hasClass('dsh-clarify-progress'))), '2 / 3');
  assert.equal(backButtonOf(client).length, 1);
  assert.equal(textOf(backButtonOf(client)[0]), '上一题');
  assert.equal(textOf(findOne(treeOf(client), hasClass('dsh-clarify-sr'))), '等待回答 第 2 题，共 3 题。 ' + deliverable.question);
  optionInputs(client)[0].props.onChange();
  assert.equal(optionInputs(client)[0].props.checked, true);
  backButtonOf(client)[0].props.onClick();
  assert.equal(questionTextOf(client), audience.question);
  assert.equal(optionInputs(client)[0].props.checked, true);
  primaryOf(client).props.onClick();
  assert.equal(questionTextOf(client), deliverable.question);
  assert.equal(optionInputs(client)[0].props.checked, true);

  // Next -> Q3 multiple choice: options and Other coexist, toggling works. Last step primary = Finish.
  primaryOf(client).props.onClick();
  assert.equal(questionTextOf(client), constraints.question);
  assert.equal(textOf(findOne(popoverOf(client), hasClass('dsh-clarify-progress'))), '3 / 3');
  assert.equal(textOf(findOne(popoverOf(client), hasClass('dsh-clarify-multi'))), '可多选');
  options = optionInputs(client);
  assert.ok(options.every((input) => input.props.type === 'checkbox'));
  options[0].props.onChange();
  options[1].props.onChange();
  options = optionInputs(client);
  assert.equal(options[0].props.checked, true);
  assert.equal(options[1].props.checked, true);
  otherInputOf(client).props.onChange({ target: { value: '不要改后端接口' } });
  options = optionInputs(client);
  assert.equal(options[0].props.checked, true);
  assert.equal(options[1].props.checked, true);
  assert.equal(otherInputOf(client).props.value, '不要改后端接口');
  assert.equal(backButtonOf(client).length, 1);
  assert.equal(textOf(primaryOf(client)), '更新草稿');
  assert.equal(primaryOf(client).props.disabled, false);

  // Finish replaces the form with a compact, cancellable progress row.
  primaryOf(client).props.onClick();
  popover = popoverOf(client);
  assert.equal(popover.props['data-phase'], 'generating');
  assert.equal(optionInputs(client).length, 0);
  assert.equal(findAll(popover, hasClass('dsh-clarify-input')).length, 0);
  assert.equal(findAll(popover, hasClass('dsh-clarify-primary')).length, 0);
  assert.equal(backButtonOf(client).length, 0);
  assert.equal(findAll(popover, hasClass('dsh-clarify-spin')).length, 1);
  assert.equal(findOne(popover, hasClass('dsh-clarify-x')).props['aria-label'], '关闭');
  button = buttonOf(client);
  assert.equal(button.props.disabled, true);
  assert.equal(textOf(button), '澄清');
  assert.equal(findAll(popover, hasClass('dsh-clarify-waiting')).length, 0);
  assert.equal(textOf(findOne(popover, hasClass('dsh-clarify-busy-text'))), '正在整理回答');
  assert.equal(textOf(findOne(treeOf(client), hasClass('dsh-clarify-sr'))), '正在整理回答');

  await waitFor(() => client.draft === finalText, 'final clarified draft');
  assert.equal(fetch.calls.length, 2);
  assert.deepEqual(fetch.calls[1].body, {
    sessionId: 's1',
    draft: original,
    answers: [
      { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' },
      { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: '' },
      { question: constraints.question, multiple: true, selected: ['沿用现有项目技术栈', '用 React'], other: '不要改后端接口' },
    ],
  });
  assert.deepEqual(client.setDraftCalls, [finalText]);

  // Success: dialog closes, announce the inline status without opening a toast.
  let tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-sr'))), '草稿已更新');
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-updated'))), '草稿已更新');
  const revert = findOne(tree, hasClass('dsh-clarify-link'));
  assert.equal(textOf(revert), '恢复原稿');
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-btn'))), '澄清');
  assert.equal(findOne(tree, hasClass('dsh-clarify-btn')).props.disabled, false);

  revert.props.onClick();
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, [finalText, original]);
  tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-link')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-updated')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
});

test('skipping questions: Next works on blank questions, Finish is disabled until at least one answer, skipped ones are sent empty', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  const finalText = '帮我做一个可运行的公司内部登录页。';
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [audience, deliverable] } },
    { json: { ok: true, kind: 'clear', text: finalText, changed: true } },
  );
  client.setDraftDirectly(original);
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'question popover');
  primaryOf(client).props.onClick(); // skip Q1
  assert.equal(questionTextOf(client), deliverable.question);
  assert.equal(textOf(primaryOf(client)), '更新草稿');
  assert.equal(primaryOf(client).props.disabled, true);
  assert.equal(primaryOf(client).props.title, '至少回答一题');
  assert.equal(fetch.calls.length, 1);
  assert.equal(client.draft, original);
  // Only spaces in Other do not count as an answer.
  otherInputOf(client).props.onChange({ target: { value: '   ' } });
  assert.equal(primaryOf(client).props.disabled, true);
  otherInputOf(client).props.onChange({ target: { value: '只要代码' } });
  assert.equal(primaryOf(client).props.disabled, false);
  primaryOf(client).props.onClick();
  await waitFor(() => client.draft === finalText, 'merged draft');
  assert.equal(fetch.calls.length, 2);
  assert.deepEqual(fetch.calls[1].body.answers, [
    { question: deliverable.question, multiple: false, selected: [], other: '只要代码' },
  ]);
});

test('Other is capped at 500 characters and Enter in it does not advance or submit', async () => {
  const client = createClient();
  await openQuestions(client, '帮我做一个登录页面', [audience]);
  otherInputOf(client).props.onChange({ target: { value: '字'.repeat(600) } });
  assert.equal(Array.from(otherInputOf(client).props.value).length, 500);
  assert.equal(otherInputOf(client).props.maxLength, 500);
  let prevented = false;
  otherInputOf(client).props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(questionTextOf(client), audience.question);
  assert.equal(hasPopover(client), true);
});

test('long question and option text is kept in full inside the adaptive, wrapping popover; Other is a multiline textarea', async () => {
  const client = createClient();
  const longQuestion = '这是一个很长的题干，用来确认浮窗不会因为文字过多而被横向或纵向撑开。'.repeat(4);
  const longOption = '这是一个很长的候选回答，需要自动换行显示而不是把浮窗撑宽。'.repeat(4);
  const longOther = '这是用户填写的很长的一段其他回答，需要自动换行显示。'.repeat(12);
  await openQuestions(client, '帮我做一个登录页面', [{
    question: longQuestion,
    multiple: false,
    options: [longOption, '较短的选项'],
  }]);
  const popover = popoverOf(client);
  assert.equal(questionTextOf(client), longQuestion);
  const options = optionInputs(client);
  assert.equal(options.length, 2);
  const optionTexts = findAll(popover, hasClass('dsh-clarify-option-text')).map(textOf);
  assert.deepEqual(optionTexts, [longOption, '较短的选项']);
  const body = findOne(popover, hasClass('dsh-clarify-pop-body'));
  assert.equal(findAll(body, hasClass('dsh-clarify-qtext')).length, 1);
  assert.equal(findAll(body, hasClass('dsh-clarify-input')).length, 1);
  assert.equal(otherInputOf(client).type, 'textarea');
  otherInputOf(client).props.onChange({ target: { value: longOther } });
  assert.equal(otherInputOf(client).props.value, longOther);
  // Complete text nodes are rendered; wrapping and the natural height come from the CSS asserted above.
  assert.ok(textOf(popover).includes(longQuestion));
  assert.ok(textOf(popover).includes(longOption));
});

test('Cancel and × dismiss the question dialog without changing the draft', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  const fetch = await openQuestions(client, original, [audience, deliverable]);
  optionInputs(client)[0].props.onChange();
  cancelOf(client).props.onClick();
  let tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-btn'))), '澄清');
  assert.equal(findOne(tree, hasClass('dsh-clarify-btn')).props.disabled, false);
  // Reopen with a fresh mocked answer and close with ×.
  client.setFetch(respondWith({ json: { ok: true, kind: 'questions', questions: [audience] } }));
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'reopened popover');
  findOne(popoverOf(client), hasClass('dsh-clarify-x')).props.onClick();
  tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(fetch.calls.length, 1);
});

test('generation failure: dialog stays, answers are kept, error is readable; Back and Retry work', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  const finalText = '帮我做一个可运行的公司内部登录页面。';
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [audience, constraints] } },
    { json: { ok: false, code: 'UPSTREAM' } },
    { json: { ok: true, kind: 'clear', text: finalText, changed: true } },
  );
  client.setDraftDirectly(original);
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'question popover');
  optionInputs(client)[0].props.onChange();
  primaryOf(client).props.onClick(); // -> Q2 (last)
  optionInputs(client)[0].props.onChange();
  otherInputOf(client).props.onChange({ target: { value: '优先保证稳定' } });
  primaryOf(client).props.onClick(); // Finish
  assert.equal(popoverOf(client).props['data-phase'], 'generating');
  await waitFor(() => findAll(popoverOf(client), hasClass('dsh-clarify-error')).length === 1, 'generation error');
  let popover = popoverOf(client);
  assert.equal(popover.props['data-phase'], 'open');
  const error = findOne(popover, hasClass('dsh-clarify-error'));
  assert.equal(error.props.role, 'alert');
  assert.equal(textOf(error), '模型调用失败了，原稿未改动。');
  // The error is pinned outside the scrolling question body so it is always visible, and wraps inside its own capped area.
  assert.equal(findAll(findOne(popover, hasClass('dsh-clarify-pop-body')), hasClass('dsh-clarify-error')).length, 0);
  assert.equal(error.props.style, undefined);
  // Still on Q2; Q2 selection and Other survived; Q1 selection survived too (verified by retry payload).
  assert.equal(questionTextOf(client), constraints.question);
  assert.equal(textOf(findOne(popover, hasClass('dsh-clarify-progress'))), '2 / 2');
  let options = optionInputs(client);
  assert.equal(options[0].props.checked, true);
  assert.equal(otherInputOf(client).props.value, '优先保证稳定');
  assert.equal(textOf(primaryOf(client)), '重试');
  assert.equal(primaryOf(client).props.disabled, false);
  assert.equal(backButtonOf(client).length, 1);
  assert.ok(!backButtonOf(client)[0].props.disabled);
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(fetch.calls.length, 2);

  // Back clears the error and lets the answer be edited.
  backButtonOf(client)[0].props.onClick();
  assert.equal(questionTextOf(client), audience.question);
  assert.equal(findAll(popoverOf(client), hasClass('dsh-clarify-error')).length, 0);
  assert.equal(textOf(primaryOf(client)), '下一题');
  primaryOf(client).props.onClick();
  assert.equal(questionTextOf(client), constraints.question);
  assert.equal(textOf(primaryOf(client)), '更新草稿');
  // Retry submits the same answers again.
  primaryOf(client).props.onClick();
  await waitFor(() => client.draft === finalText, 'retry result');
  assert.equal(fetch.calls.length, 3);
  assert.deepEqual(fetch.calls[1].body, fetch.calls[2].body);
  assert.deepEqual(client.setDraftCalls, [finalText]);
  assert.equal(findAll(treeOf(client), hasClass('dsh-clarify-toast')).length, 0);
  assert.equal(textOf(findOne(treeOf(client), hasClass('dsh-clarify-link'))), '恢复原稿');
});

test('interrupted reanalysis keeps a manual retry for the same draft only', async () => {
  const client = createClient();
  client.setDraftDirectly('请核对交付内容');
  const fetch = respondWith(
    { throw: new TypeError('interrupted') },
    { json: { ok: false, code: 'TIMEOUT' } },
    { json: { ok: true, kind: 'questions', questions: [audience] } },
  );
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-toast')).length === 1, 'network alert');
  assert.equal(textOf(buttonOf(client)), '重试');
  assert.match(buttonOf(client).props.title, /连接不上/);
  assert.equal(fetch.calls.length, 1);
  buttonOf(client).props.onClick();
  await waitFor(() => buttonOf(client).props.title.includes('超时'), 'timeout hint');
  assert.equal(textOf(buttonOf(client)), '重试');
  client.setDraftDirectly('换一个请求');
  assert.equal(textOf(buttonOf(client)), '澄清');
  buttonOf(client).props.onClick();
  await waitFor(() => popoverOf(client)?.props['data-phase'] === 'open', 'fresh questions');
  assert.equal(fetch.calls.length, 3);
  assert.equal(fetch.calls[2].body.draft, '换一个请求');
  assert.deepEqual(client.setDraftCalls, []);
});

test('analysis error leaves the draft untouched and shows a readable floating alert', async () => {
  const client = createClient();
  const original = '帮我把那个弄好';
  client.setDraftDirectly(original);
  const fetch = respondWith({ json: { ok: false, code: 'NO_MODEL' } });
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-toast')).length === 1, 'analysis error toast');
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  const toast = findOne(tree, hasClass('dsh-clarify-toast'));
  assert.equal(textOf(toast), '没有可用的模型，请先在 DSH 里选好模型。');
  assert.equal(toast.props.role, 'alert');
  assert.equal(toast.props['data-tone'], 'error');
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-btn'))), '澄清');
  assert.equal(findOne(tree, hasClass('dsh-clarify-btn')).props.disabled, false);
});

test('malformed question payload from the host is rejected as a readable error, never rendered as choices', async () => {
  const client = createClient();
  client.setDraftDirectly('帮我做一个登录页面');
  client.setFetch(respondWith({ json: { ok: true, kind: 'questions', questions: [{ question: '只有一项', options: ['唯一'] }] } }));
  buttonOf(client).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-toast')).length === 1, 'bad payload toast');
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-card')).length, 0);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-toast'))), '模型这次没有给出可用的结果，请再试一次。');
});

test('editing the draft during analysis aborts the request and closes the analyzing dialog', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  client.setDraftDirectly(original);
  let resolveFetch;
  const calls = [];
  client.setFetch((url, init) => {
    const call = { url, init };
    calls.push(call);
    return new Promise((resolve) => { resolveFetch = resolve; });
  });
  buttonOf(client).props.onClick();
  assert.equal(popoverOf(client).props['data-phase'], 'analyzing');
  client.setDraftDirectly('帮我做一个登录页面，用 Python 写后端');
  treeOf(client);
  client.flushEffects();
  assert.equal(calls[0].init.signal.aborted, true);
  let tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  const toast = findOne(tree, hasClass('dsh-clarify-toast'));
  assert.equal(textOf(toast), '草稿有变化，已停止分析。');
  assert.equal(toast.props.role, 'status');
  assert.equal(toast.props['data-tone'], 'info');
  assert.equal(client.draft, '帮我做一个登录页面，用 Python 写后端');
  assert.deepEqual(client.setDraftCalls, []);
  resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'questions', questions: [audience] }) });
  await sleep(15);
  tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(client.draft, '帮我做一个登录页面，用 Python 写后端');
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-btn'))), '澄清');
});

test('editing the draft while the question dialog is open closes stale questions immediately', async () => {
  const client = createClient();
  const fetch = await openQuestions(client, '帮我做一个登录页面', [audience, deliverable]);
  optionInputs(client)[0].props.onChange();
  client.setDraftDirectly('帮我做一个登录页面，用 React');
  treeOf(client);
  client.flushEffects();
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-choice')).length, 0);
  const toast = findOne(tree, hasClass('dsh-clarify-toast'));
  assert.equal(textOf(toast), '草稿有变化，问答已关闭，原稿未改动。');
  assert.equal(client.draft, '帮我做一个登录页面，用 React');
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(fetch.calls.length, 1);
});

test('closing the compact generating row aborts the merge and ignores a late result', async () => {
  const client = createClient();
  const draft = '帮我做一个登录页面';
  await openQuestions(client, draft, [audience]);
  optionInputs(client)[0].props.onChange();
  let signal;
  let finish;
  client.setFetch((_url, init) => {
    signal = init.signal;
    return new Promise((resolve) => { finish = resolve; });
  });
  primaryOf(client).props.onClick();
  const row = popoverOf(client);
  assert.equal(row.props['data-phase'], 'generating');
  findOne(row, hasClass('dsh-clarify-x')).props.onClick();
  assert.equal(signal.aborted, true);
  finish({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'clear', text: '迟到的结果' }) });
  await sleep(15);
  assert.equal(hasPopover(client), false);
  assert.equal(client.draft, draft);
  assert.deepEqual(client.setDraftCalls, []);
});

test('editing the draft while generating aborts the merge, closes the dialog and never overwrites the newer draft', async () => {
  const client = createClient();
  await openQuestions(client, '帮我做一个登录页面', [audience]);
  optionInputs(client)[0].props.onChange();
  let resolveMerge;
  const calls = [];
  client.setFetch((url, init) => {
    calls.push({ url, init });
    return new Promise((resolve) => { resolveMerge = resolve; });
  });
  primaryOf(client).props.onClick(); // Finish on the single question
  assert.equal(popoverOf(client).props['data-phase'], 'generating');
  client.setDraftDirectly('帮我做一个登录页面，用 React');
  treeOf(client);
  client.flushEffects();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.signal.aborted, true);
  let tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-toast'))), '草稿有变化，结果没有覆盖你的新内容。');
  resolveMerge?.({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'clear', text: '不应采用的结果', changed: true }) });
  await sleep(15);
  tree = treeOf(client);
  assert.equal(client.draft, '帮我做一个登录页面，用 React');
  assert.deepEqual(client.setDraftCalls, []);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
});

test('leaving the session while analyzing aborts the request and resets the dialog state', async () => {
  const client = createClient();
  client.setDraftDirectly('帮我做一个登录页面');
  let resolveFetch;
  const calls = [];
  client.setFetch((url, init) => {
    const call = { url, init };
    calls.push(call);
    return new Promise((resolve) => { resolveFetch = resolve; });
  });
  buttonOf(client).props.onClick();
  treeOf(client);
  client.flushEffects(); // registers the unmount cleanup
  assert.equal(popoverOf(client).props['data-phase'], 'analyzing');
  client.unmountAll();
  assert.equal(calls[0].init.signal.aborted, true);
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-toast')).length, 0);
  assert.equal(textOf(findOne(tree, hasClass('dsh-clarify-btn'))), '澄清');
  assert.equal(findOne(tree, hasClass('dsh-clarify-btn')).props.disabled, false);
  resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, kind: 'questions', questions: [audience] }) });
  await sleep(15);
  assert.equal(hasPopover(client), false);
  assert.deepEqual(client.setDraftCalls, []);
});

test('manual edits after a successful result hide Revert, and the button can start a new analysis', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  const finalText = '帮我做一个公司内部登录页面。';
  client.setDraftDirectly(original);
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [audience] } },
    { json: { ok: true, kind: 'clear', text: finalText, changed: true } },
    { json: { ok: true, kind: 'enough' } },
  );
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'question popover');
  optionInputs(client)[0].props.onChange();
  primaryOf(client).props.onClick();
  await waitFor(() => client.draft === finalText, 'final draft');
  treeOf(client);
  assert.equal(findAll(treeOf(client), hasClass('dsh-clarify-link')).length, 1);
  client.setDraftDirectly('手动改过的草稿');
  let tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-link')).length, 0);
  assert.equal(findAll(tree, hasClass('dsh-clarify-updated')).length, 0);
  assert.equal(findOne(tree, hasClass('dsh-clarify-btn')).props.disabled, false);
  findOne(tree, hasClass('dsh-clarify-btn')).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-mini')).some((node) => textOf(node) === '已经说清楚了'), 'enough mini bubble after new analysis');
  assert.equal(findAll(treeOf(client), hasClass('dsh-clarify-toast')).length, 0);
  assert.equal(fetch.calls.length, 3);
  assert.deepEqual(fetch.calls[2].body, { sessionId: 's1', draft: '手动改过的草稿' });
});

test('unchanged merge result is not written back: shows an info toast and keeps the draft', async () => {
  const client = createClient();
  const original = '帮我做一个登录页面';
  client.setDraftDirectly(original);
  const fetch = respondWith(
    { json: { ok: true, kind: 'questions', questions: [audience] } },
    { json: { ok: true, kind: 'clear', text: original, changed: false } },
  );
  client.setFetch(fetch);
  buttonOf(client).props.onClick();
  await waitFor(() => hasPopover(client) && popoverOf(client).props['data-phase'] === 'open', 'question popover');
  otherInputOf(client).props.onChange({ target: { value: '补充' } });
  primaryOf(client).props.onClick();
  await waitFor(() => findAll(treeOf(client), hasClass('dsh-clarify-toast')).length === 1, 'unchanged toast');
  const tree = treeOf(client);
  assert.equal(findAll(tree, hasClass('dsh-clarify-popover')).length, 0);
  const toast = findOne(tree, hasClass('dsh-clarify-toast'));
  assert.equal(textOf(toast), '没有可补充的变化，原稿未改动。');
  assert.equal(toast.props['data-tone'], 'info');
  assert.equal(client.draft, original);
  assert.deepEqual(client.setDraftCalls, []);
});
