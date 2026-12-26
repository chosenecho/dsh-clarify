import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  apply,
  analyzeInput,
  analyzeRepairInput,
  clarify,
  exceedsClarifyBudget,
  inject,
  name,
  parseAnalysis,
  PROMPTS,
  recentConversation,
  rewriteInput,
  routeFor,
  validateAnswers,
} from '../index.js';

const API = '/dsh-clarify-together/api/clarify';

function fakeResponse() {
  const res = new EventEmitter();
  res.status = null;
  res.payload = undefined;
  res.writableEnded = false;
  res.writeHead = (status) => { res.status = status; };
  res.end = (chunk) => {
    res.writableEnded = true;
    res.payload = typeof chunk === 'string' && chunk !== '' ? JSON.parse(chunk) : undefined;
    res.emit('close');
  };
  return res;
}

function makeHarness(options = {}) {
  const replies = options.replies ?? [];
  const calls = [];
  let handler;
  let registeredPath;
  let disposed = false;
  const route = options.route === undefined ? { provider: 'mock', model: 'mock-model' } : options.route;
  const llm = {
    stream(options_) {
      calls.push(options_);
      const reply = typeof replies === 'function' ? replies(options_, calls.length - 1) : replies[calls.length - 1];
      assert.ok(reply, 'test provided a reply for every model call');
      return (async function* () {
        if (reply.throw !== undefined) throw reply.throw;
        const chunks = reply.chunks ?? [{ type: 'text-delta', index: 0, text: reply.text ?? '' }];
        for (const chunk of chunks) yield chunk;
        yield { type: 'finish', reason: reply.reason ?? { kind: 'stop' } };
      })();
    },
  };
  const session = {
    deriveMessages: () => options.messages ?? [],
    requestHeader: () => ({ config: options.headerRoute ?? route }),
  };
  const webServer = {
    register(value) {
      registeredPath = value.path;
      handler = value.handler;
      return () => { disposed = true; };
    },
  };
  const ctx = {
    webServer,
    logger: { warn() {} },
    effect(fn) { return fn(); },
    get(service) {
      switch (service) {
        case 'llm': return options.noLlm === true ? undefined : llm;
        case 'webServer': return webServer;
        case 'sessions':
          return options.noSession === true ? undefined : { get: (id) => (id === 's1' ? session : undefined) };
        case 'sessionProjections':
          return options.noProjection === true ? undefined : {
            getProjections(subject, keys) {
              if (subject !== session || keys.length !== 1 || keys[0] !== 'modelSelection') return undefined;
              return {
                values: { modelSelection: options.selection ?? { next: options.projectionRoute ?? route, lastUsed: null } },
                meta: { modelSelection: { error: !!options.projectionError } },
              };
            },
          };
        case 'agentDefaultModel':
          return { currentSelection: () => (options.defaultRoute === undefined ? route : options.defaultRoute) };
        default:
          return undefined;
      }
    },
  };
  apply(ctx);
  return {
    ctx,
    handler,
    calls,
    registeredPath,
    get disposed() { return disposed; },
  };
}

async function post(harness, body, options = {}) {
  const raw = options.raw ?? JSON.stringify(body);
  const req = Readable.from([Buffer.from(raw)]);
  req.method = options.method ?? 'POST';
  req.url = options.url ?? API;
  const res = fakeResponse();
  await harness.handler(req, res);
  return { status: res.status, body: res.payload };
}

const enoughReply = { text: 'ENOUGH' };
const questionsReply = (questions) => ({
  text: questions.map((item) => (item.multiple === true ? 'QM: ' : 'Q: ') + item.question + '\n' + item.options.map((option) => '- ' + option).join('\n')).join('\n'),
});

const audience = {
  question: '这个登录页主要给谁用？',
  multiple: false,
  options: ['公司内部员工', '面向外部用户', '只是练习或演示'],
};
const deliverable = {
  question: '这次想拿到什么？',
  options: ['可运行的页面代码', '可交互的原型', '只要实现方案'],
};
const constraints = {
  question: '技术上有什么约束？',
  multiple: true,
  options: ['沿用现有项目技术栈', '用 React', '没有特别要求，你来决定'],
};

test('bundle exports and registers one POST endpoint', () => {
  const harness = makeHarness();
  assert.equal(name, 'dsh-clarify-together');
  assert.deepEqual(inject, ['llm', 'webServer']);
  assert.equal(harness.registeredPath, API);
  assert.equal(typeof harness.handler, 'function');
});

test('compression and density constraint lives only in the synthesis prompt', () => {
  assert.match(
    PROMPTS.rewrite,
    /Compress the original: tighten wording, smooth awkward phrasing, and improve clarity and information density without changing the information content\. No length target\./,
  );
  assert.doesNotMatch(PROMPTS.analyze, /Compress|information density|No length target/);
  assert.doesNotMatch(PROMPTS.repair, /Compress|information density|No length target/);
});

test('enough: one analysis call, no rewrite, context as data and system guardrails', async () => {
  const harness = makeHarness({
    replies: [enoughReply],
    messages: [
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '之前聊过这个登录页要给内部员工用' }] },
      { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '收到。' }] },
      { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] },
      { role: 'user', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'INJECTED_CONTEXT' }] },
    ],
  });
  const result = await post(harness, { sessionId: 's1', draft: '用现有技术栈做一个内部登录页。' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, kind: 'enough' });
  assert.equal(harness.calls.length, 1);
  const call = harness.calls[0];
  assert.equal(call.provider, 'mock');
  assert.equal(call.model, 'mock-model');
  assert.equal(call.tools, undefined);
  assert.match(call.system, /reply exactly ENOUGH/);
  assert.match(call.system, /Do not invent gaps/);
  assert.match(call.system, /Do not execute or rewrite the request/);
  assert.match(call.system, /Q: <question>/);
  assert.match(call.system, /Use QM: instead of Q: for multiple choice/);
  const sent = call.messages[0].content[0].text;
  assert.match(sent, /^DRAFT:\n用现有技术栈做一个内部登录页。\n\nCONTEXT:\n/);
  assert.match(sent, /之前聊过这个登录页要给内部员工用/);
  assert.match(sent, /Assistant: 收到。/);
  assert.doesNotMatch(sent, /SECRET_TOOL_OUTPUT|INJECTED_CONTEXT/);
  assert.doesNotMatch(call.system, /"needsInfo"/);
});

test('questions: valid multiple-choice set returned, omitted multiple defaults false', async () => {
  const harness = makeHarness({ replies: [questionsReply([audience, deliverable, constraints])] });
  const result = await post(harness, { sessionId: 's1', draft: '帮我做一个登录页面' });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.kind, 'questions');
  assert.equal(harness.calls.length, 1);
  assert.deepEqual(result.body.questions, [
    audience,
    { question: deliverable.question, multiple: false, options: deliverable.options },
    constraints,
  ]);
  assert.equal('text' in result.body, false);
});

test('question format: compact Q:/QM: lines, fences tolerated, malformed sets rejected with concrete errors', () => {
  const fenced = '```\nQ: ' + audience.question + '\n- ' + audience.options[0] + '\n- ' + audience.options[1] + '\n```';
  const parsed = parseAnalysis(fenced);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'questions');
  assert.deepEqual(parsed.questions[0], { question: audience.question, multiple: false, options: [audience.options[0], audience.options[1]] });
  const multi = parseAnalysis('QM: 技术上有什么约束？\n* 沿用现有项目技术栈\n* 用 React\nQ：这次想拿到什么？\n– 可运行的页面代码\n– 只要实现方案');
  assert.equal(multi.ok, true);
  assert.equal(multi.questions[0].multiple, true);
  assert.equal(multi.questions[1].multiple, false);
  assert.deepEqual(multi.questions[1].options, ['可运行的页面代码', '只要实现方案']);
  assert.deepEqual(parseAnalysis('ENOUGH'), { ok: true, kind: 'enough' });
  assert.deepEqual(parseAnalysis('enough.'), { ok: true, kind: 'enough' });
  assert.deepEqual(parseAnalysis('```\nENOUGH\n```'), { ok: true, kind: 'enough' });

  assert.equal(parseAnalysis('').ok, false);
  assert.equal(parseAnalysis('not a valid reply').ok, false);
  assert.equal(parseAnalysis('ENOUGH\nQ: extra').ok, false);
  assert.equal(parseAnalysis('Q: 只有问题').ok, false);
  assert.equal(parseAnalysis('Q: 只有一项\n- 唯一').ok, false);
  assert.equal(parseAnalysis('Q: 选项太多\n- a\n- b\n- c\n- d\n- e').ok, false);
  assert.equal(parseAnalysis('Q: 重复选项\n- 相同\n- 相同').ok, false);
  assert.equal(parseAnalysis('Q: 空选项\n- 有效\n-   ').ok, false);
  assert.equal(parseAnalysis('Q:   \n- a\n- b').ok, false);
  assert.equal(parseAnalysis('Q: ' + '字'.repeat(201) + '\n- a\n- b').ok, false);
  assert.equal(parseAnalysis('Q: 太长选项\n- ' + '长'.repeat(121) + '\n- 第二项').ok, false);
  assert.equal(parseAnalysis('- 没题干\n- 选项').ok, false);
  const tooMany = Array.from({ length: 5 }, (_, index) => 'Q: 题' + index + '\n- a\n- b').join('\n');
  assert.equal(parseAnalysis(tooMany).ok, false);
  const four = parseAnalysis(Array.from({ length: 4 }, (_, index) => 'Q: 题' + index + '\n- a' + index + '\n- b' + index).join('\n'));
  assert.equal(four.ok, true);
  assert.equal(four.questions.length, 4);
  const normalized = parseAnalysis('Q:   第一   第二   \n-   A   \n-  B  ');
  assert.equal(normalized.questions[0].question, '第一 第二');
  assert.deepEqual(normalized.questions[0].options, ['A', 'B']);
});

test('invalid analysis triggers exactly one repair call carrying plain-text errors; repaired output is used', async () => {
  const badShape = 'Q: ' + audience.question + '\n- 只有一项';
  const harness = makeHarness({
    replies: [
      { text: badShape },
      questionsReply([audience, deliverable]),
    ],
  });
  const result = await post(harness, { sessionId: 's1', draft: '帮我做一个登录页面' });
  assert.equal(result.body.ok, true);
  assert.equal(result.body.kind, 'questions');
  assert.equal(result.body.questions.length, 2);
  assert.equal(harness.calls.length, 2);
  assert.match(harness.calls[1].system, /Previous reply failed validation/);
  assert.match(harness.calls[1].system, /Using DRAFT, CONTEXT, PREVIOUS REPLY, and ERRORS/);
  assert.doesNotMatch(harness.calls[1].system, /JSON object/);
  const repairInput = harness.calls[1].messages[0].content[0].text;
  assert.equal(repairInput, 'DRAFT:\n帮我做一个登录页面\n\nPREVIOUS REPLY:\n' + badShape + '\n\nERRORS:\n- question 1: need 2 to 4 options');
});

test('repair still invalid or failed returns an error and never leaks the draft', async () => {
  const badShape = 'Q: ' + audience.question + '\n- 只有一项';
  const stillBad = makeHarness({ replies: [{ text: badShape }, { text: badShape }] });
  const badResult = await post(stillBad, { draft: '帮我做一个登录页面' });
  assert.equal(badResult.body.ok, false);
  assert.equal(badResult.body.code, 'BAD_OUTPUT');
  assert.equal(stillBad.calls.length, 2);
  assert.equal('text' in badResult.body, false);

  const repairUpstream = makeHarness({
    replies: [{ text: badShape }, { reason: { kind: 'error', failure: { message: 'boom' } } }],
  });
  assert.equal((await post(repairUpstream, { draft: '帮我做一个登录页面' })).body.code, 'UPSTREAM');
  assert.equal(repairUpstream.calls.length, 2);
});

test('answers: second call is the merge prompt with structured selected/other values', async () => {
  const finalText = '帮我用现有项目的技术栈做一个可运行的公司内部登录页面，不要改后端接口。';
  const harness = makeHarness({ replies: [questionsReply([audience, deliverable, constraints]), { text: finalText }] });
  const draft = '帮我做一个登录页面';
  await post(harness, { sessionId: 's1', draft });
  const result = await post(harness, {
    sessionId: 's1',
    draft,
    answers: [
      { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' },
      { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: '' },
      { question: constraints.question, multiple: true, selected: ['沿用现有项目技术栈'], other: '不要改后端接口' },
    ],
  });
  assert.deepEqual(result.body, { ok: true, kind: 'clear', text: finalText, changed: true });
  assert.equal(harness.calls.length, 2);
  assert.match(harness.calls[1].system, /Add only confirmed answers; invent nothing/);
  assert.match(harness.calls[1].system, /Carry answers faithfully/);
  assert.match(harness.calls[1].system, /Don't guess or add placeholders for unanswered topics/);
  assert.match(harness.calls[1].system, /Output only the rewritten request, with no preamble or wrappers/);
  assert.doesNotMatch(harness.calls[1].system, /ENOUGH|QM:/);
  const sent = harness.calls[1].messages[0].content[0].text;
  assert.equal(sent, 'DRAFT:\n帮我做一个登录页面\n\nANSWERS:\nQ: 这个登录页主要给谁用？\nA: 公司内部员工\nQ: 这次想拿到什么？\nA: 可运行的页面代码\nQ: 技术上有什么约束？\nA: 沿用现有项目技术栈; 不要改后端接口');
  assert.doesNotMatch(sent, /"answers"|"selected"|"multiple"/);
});

test('skipped questions are omitted from the plain-text answers; at least one answer is required', async () => {
  const harness = makeHarness({ replies: [{ text: '帮我把那个接口改快一点。' }] });
  const result = await post(harness, {
    sessionId: 's1',
    draft: '把那个接口弄快一点',
    answers: [
      { question: questionnaire(), multiple: false, selected: [], other: '' },
      { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: '' },
    ],
  });
  assert.equal(result.body.ok, true);
  const sent = harness.calls[0].messages[0].content[0].text;
  assert.equal(sent, 'DRAFT:\n把那个接口弄快一点\n\nANSWERS:\nQ: 这次想拿到什么？\nA: 可运行的页面代码');
  assert.doesNotMatch(sent, /是哪一个接口/);

  const empty = makeHarness({ replies: [] });
  const noAnswer = await post(empty, {
    sessionId: 's1',
    draft: '把那个接口弄快一点',
    answers: [
      { question: audience.question, multiple: false, selected: [], other: '  ' },
      { question: deliverable.question, multiple: false, selected: [], other: '' },
    ],
  });
  assert.equal(noAnswer.body.code, 'NO_ANSWER');
  assert.equal(empty.calls.length, 0);
});

function questionnaire() {
  return '是哪一个接口？';
}

test('answer validation rejects malformed payloads before any model call', () => {
  const valid = { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' };
  assert.equal(validateAnswers([]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([valid, valid, valid, valid, valid]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([null]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, question: '  ' }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, multiple: 'no' }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, selected: 'A' }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, selected: ['A', 'B', 'C', 'D', 'E'] }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, selected: [3] }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, other: 3 }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, other: '字'.repeat(501) }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, selected: ['A'], other: undefined }]).ok, true);
  const normalized = validateAnswers([{ ...valid, question: ' 问  题 ', selected: ['  A  ', 'A', ''], other: '  自由  ' }]);
  assert.deepEqual(normalized.answers, [{ question: '问 题', multiple: false, selected: ['A'], other: '自由' }]);
});

test('answer payload errors from the HTTP route', async () => {
  const harness = makeHarness({ replies: [] });
  const bad = await post(harness, { draft: '帮我做一个登录页面', answers: [{ question: '缺选项', selected: [] }] });
  assert.equal(bad.body.code, 'NO_ANSWER');
  const malformed = await post(harness, {
    draft: '帮我做一个登录页面',
    answers: [{ question: audience.question, multiple: false, selected: '不是数组', other: '' }],
  });
  assert.equal(malformed.body.code, 'BAD_REQUEST');
  assert.equal(harness.calls.length, 0);
});

test('local guards: empty, too long and slash command never reach the model', async () => {
  const harness = makeHarness({ replies: [] });
  assert.equal((await post(harness, { draft: '   ' })).body.code, 'EMPTY');
  assert.equal((await post(harness, { draft: '字'.repeat(8001) })).body.code, 'TOO_LONG');
  assert.equal((await post(harness, { draft: '/bugfix 看看这个问题' })).body.code, 'COMMAND');
  assert.equal(harness.calls.length, 0);
});

test('model routing: conversation pick first, then header, then default; missing route is NO_MODEL', () => {
  const pick = { provider: 'conv', model: 'conv-model' };
  const fallback = { provider: 'default', model: 'default-model' };
  const harness = makeHarness({ projectionRoute: pick, defaultRoute: fallback });
  assert.deepEqual(routeFor(harness.ctx, 's1'), pick);
  const noProjection = makeHarness({ noProjection: true, headerRoute: pick, defaultRoute: fallback });
  assert.deepEqual(routeFor(noProjection.ctx, 's1'), pick);
  const noSession = makeHarness({ noSession: true, defaultRoute: fallback });
  assert.deepEqual(routeFor(noSession.ctx, 's1'), fallback);
  const none = makeHarness({ noSession: true, defaultRoute: null });
  assert.equal(routeFor(none.ctx, 's1'), null);
});

test('alpha.2 reads only the public model selection and ignores a failed projection prefix', () => {
  const next = { provider: 'picked', model: 'new', reasoningEffort: 'high' };
  const lastUsed = { provider: 'previous', model: 'old' };
  const headerRoute = { provider: 'header', model: 'current' };
  for (const [selection, projectionError, expected] of [
    [{ next, lastUsed }, false, next],
    [{ next: null, lastUsed }, false, lastUsed],
    [{ next, lastUsed }, true, headerRoute],
    [{ next: null, lastUsed: null }, false, headerRoute],
  ]) {
    const { ctx } = makeHarness({ selection, projectionError, headerRoute });
    const get = ctx.get;
    let legacyReads = 0;
    ctx.get = key => {
      const service = get(key);
      if (key === 'sessionProjections') Object.defineProperty(service, 'stateOf', {
        get() { legacyReads++; throw Error('deprecated'); },
      });
      return service;
    };
    assert.deepEqual(routeFor(ctx, 's1'), expected);
    assert.equal(legacyReads, 0);
  }
});

test('no model service or no route yields NO_MODEL', async () => {
  assert.equal((await post(makeHarness({ noLlm: true }), { sessionId: 's1', draft: '帮我看看' })).body.code, 'NO_MODEL');
  const harness = makeHarness({ noSession: true, defaultRoute: null });
  assert.equal((await post(harness, { sessionId: 's1', draft: '帮我看看' })).body.code, 'NO_MODEL');
  assert.equal(harness.calls.length, 0);
});

test('unusable model outputs are rejected without repair or draft leakage', async () => {
  const notJson = makeHarness({ replies: [{ text: '当然可以，以下是结果……' }, { text: '还是不是 JSON' }] });
  assert.equal((await post(notJson, { draft: '帮我做一个登录页面' })).body.code, 'BAD_OUTPUT');
  assert.equal(notJson.calls.length, 2);
  const empty = makeHarness({ replies: [{ text: '   ' }] });
  assert.equal((await post(empty, { draft: '帮我做一个登录页面' })).body.code, 'EMPTY_OUTPUT');
  const truncated = makeHarness({ replies: [{ text: '{"needsInfo":', reason: { kind: 'max-tokens' } }] });
  assert.equal((await post(truncated, { draft: '帮我做一个登录页面' })).body.code, 'BAD_OUTPUT');
  assert.equal(truncated.calls.length, 1);
});

test('upstream failure and cancellation leave the draft untouched', async () => {
  const upstream = makeHarness({ replies: [{ reason: { kind: 'error', failure: { message: 'boom' } } }] });
  assert.equal((await post(upstream, { draft: '帮我做一个登录页面' })).body.code, 'UPSTREAM');
  const thrown = makeHarness({ replies: [{ throw: new Error('socket closed') }] });
  assert.equal((await post(thrown, { draft: '帮我做一个登录页面' })).body.code, 'UPSTREAM');
  const abortHarness = makeHarness({ replies: [enoughReply] });
  const controller = new AbortController();
  controller.abort();
  const aborted = await clarify(abortHarness.ctx, { sessionId: 's1', draft: '帮我做一个登录页面' }, controller.signal);
  assert.equal(aborted.code, 'ABORTED');
});

test('length guard allows confirmed growth but rejects runaway synthesis', async () => {
  const draft = '帮我做一个登录页面';
  const answers = [
    { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' },
    { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: '' },
  ];
  assert.equal(exceedsClarifyBudget(draft, answers, '帮我用 React 做一个可运行的公司内部登录页面，不要求登录后的功能。'), false);
  assert.equal(exceedsClarifyBudget(draft, answers, '很长的结果'.repeat(200)), true);
  const reasonable = '帮我用现有项目的技术栈做一个可运行的公司内部登录页面。';
  const okHarness = makeHarness({ replies: [{ text: reasonable }] });
  assert.deepEqual((await post(okHarness, { draft, answers })).body, { ok: true, kind: 'clear', text: reasonable, changed: true });
  const overgrown = makeHarness({ replies: [{ text: '很长的结果'.repeat(200) }] });
  assert.equal((await post(overgrown, { draft, answers })).body.code, 'TOO_LONG_OUTPUT');
});

test('already-unchanged synthesis is reported with changed=false', async () => {
  const harness = makeHarness({ replies: [{ text: '帮我做一个登录页面' }] });
  const result = await post(harness, {
    draft: '帮我做一个登录页面',
    answers: [{ question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' }],
  });
  assert.deepEqual(result.body, { ok: true, kind: 'clear', text: '帮我做一个登录页面', changed: false });
});

test('recentConversation keeps only visible user/model text, bounded', () => {
  const messages = [];
  for (let index = 0; index < 4; index += 1) {
    messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '问题' + index + ' ' + '甲'.repeat(700) }] });
    messages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '回答' + index + ' ' + '乙'.repeat(700) }] });
    messages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: '不应出现的思考' }] });
  }
  const text = recentConversation({ deriveMessages: () => messages });
  assert.doesNotMatch(text, /不应出现的思考/);
  assert.ok(text.includes('问题3'));
  assert.ok(text.includes('回答3'));
  assert.ok(!text.includes('问题0'));
  assert.ok(text.length <= 3200);
  assert.equal(recentConversation({ deriveMessages: () => { throw new Error('broken'); } }), '');
  assert.equal(recentConversation(undefined), '');
});

test('input builders emit compact plain-text blocks instead of JSON', () => {
  assert.equal(analyzeInput('d', ''), 'DRAFT:\nd');
  assert.equal(analyzeInput('d', 'c'), 'DRAFT:\nd\n\nCONTEXT:\nc');
  assert.equal(
    analyzeRepairInput('d', 'c', 'bad', ['e', 'f']),
    'DRAFT:\nd\n\nCONTEXT:\nc\n\nPREVIOUS REPLY:\nbad\n\nERRORS:\n- e\n- f',
  );
  const answers = [
    { question: 'q1', multiple: true, selected: ['a', 'b'], other: 'x' },
    { question: 'skipped', multiple: false, selected: [], other: '' },
    { question: 'q3', multiple: false, selected: [], other: 'only other' },
  ];
  assert.equal(
    rewriteInput('d', 'c', answers),
    'DRAFT:\nd\n\nCONTEXT:\nc\n\nANSWERS:\nQ: q1\nA: a; b; x\nQ: q3\nA: only other',
  );
  assert.doesNotMatch(rewriteInput('d', '', answers), /"answers"|"selected"|"context"|skipped/);
});

test('HTTP validation: wrong path, wrong method, bad JSON and non-object body', async () => {
  const harness = makeHarness({ replies: [] });
  assert.equal((await post(harness, {}, { url: '/nope' })).status, 404);
  assert.equal((await post(harness, {}, { method: 'GET' })).status, 405);
  assert.equal((await post(harness, null, { raw: '{bad json' })).status, 400);
  assert.equal((await post(harness, null, { raw: '[]' })).status, 400);
  assert.equal(harness.calls.length, 0);
});
