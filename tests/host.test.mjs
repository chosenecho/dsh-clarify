import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  register,
  analyzeInput,
  analyzeRepairInput,
  callModel,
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
    async prepareCall(config, signal, configure) {
      signal.throwIfAborted();
      return { config: configure(config), stream: llm.stream };
    },
    stream(options_) {
      calls.push(options_);
      const reply = typeof replies === 'function' ? replies(options_, calls.length - 1) : replies[calls.length - 1];
      assert.ok(reply, 'test provided a reply for every model call');
      return (async function* () {
        if (reply.throw !== undefined) throw reply.throw;
        if (reply.hold === true) {
          await new Promise((resolve) => {
            if (options_.signal?.aborted) resolve();
            else options_.signal?.addEventListener('abort', resolve, { once: true });
          });
          return;
        }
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
        case 'auxiliaryModel': return {};
        case 'settings': return { describe: () => [{ ns: 'auxiliary-model-together-clarify-rewrite', value: {} }] };
        case 'llm': return options.noLlm === true ? undefined : llm;
        case 'webServer': return webServer;
        case 'sessions':
          return options.noSession === true ? undefined : { get: (id) => (id === 's1' ? session : undefined) };
        case 'sessionProjections':
          return options.noProjection === true ? undefined : {
            stateOf: (_session, key) => (key === 'modelSelection'
              ? ('projectionState' in options ? options.projectionState : { pending: options.projectionRoute ?? route })
              : undefined),
          };
        case 'agentDefaultModel':
          return { currentSelection: () => (options.defaultRoute === undefined ? route : options.defaultRoute) };
        default:
          return undefined;
      }
    },
  };
  register(ctx, { resolve: async primary => ({ route: primary, configure: config => config }) });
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
  assert.equal(call.messages.length, 1);
  assert.equal(call.messages[0].role, 'user');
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
  const maxQuestion = '问'.repeat(200);
  const maxOption = '选'.repeat(120);
  const atLimits = parseAnalysis('q： ' + maxQuestion + '\n- ' + maxOption + '\n- 其他\n* 第三\n• 第四');
  assert.equal(atLimits.ok, true);
  assert.equal(atLimits.questions[0].question, maxQuestion);
  assert.deepEqual(atLimits.questions[0].options, [maxOption, '其他', '第三', '第四']);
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
  for (const { system } of harness.calls) {
    assert.match(system, /1–4 questions/);
    assert.match(system, /2–4 distinct/);
    assert.doesNotMatch(system, /preferably|2[-–]3 questions|two or three/i);
  }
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
  assert.doesNotMatch(JSON.stringify(badResult.body), /帮我做一个登录页面/);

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
  assert.equal(harness.calls.length, 1);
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
  assert.equal(validateAnswers([[]]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, question: '问'.repeat(201) }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, question: '问'.repeat(200) }]).ok, true);
  assert.equal(validateAnswers([{ ...valid, selected: ['选'.repeat(121)] }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, selected: ['选'.repeat(120)] }]).ok, true);
  assert.equal(validateAnswers([{ ...valid, other: '字'.repeat(501) }]).code, 'BAD_REQUEST');
  assert.equal(validateAnswers([{ ...valid, other: '字'.repeat(500) }]).ok, true);
  assert.equal(validateAnswers([{ ...valid, selected: [], other: '' }]).code, 'NO_ANSWER');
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

test('answer limits: four questions and four selections are accepted with complete normalized content', async () => {
  const minimalAnswers = (count) => Array.from({ length: count }, (_, index) => ({
    question: `问题${index + 1}`,
    multiple: false,
    selected: [`选项${index + 1}`],
    other: '',
  }));
  assert.equal(validateAnswers(minimalAnswers(0)).code, 'BAD_REQUEST');
  for (const count of [1, 3, 4]) {
    assert.equal(validateAnswers(minimalAnswers(count)).ok, true, `questions=${count}`);
  }
  assert.equal(validateAnswers(minimalAnswers(5)).code, 'BAD_REQUEST');
  const selectCounts = (count) => [{
    question: '多选问题',
    multiple: true,
    selected: Array.from({ length: count }, (_, index) => `选项${index + 1}`),
    other: '',
  }];
  for (const count of [1, 2, 3, 4]) {
    assert.equal(validateAnswers(selectCounts(count)).ok, true, `selected=${count}`);
  }
  assert.equal(validateAnswers(selectCounts(5)).code, 'BAD_REQUEST');

  const answers = [
    { question: '  第一题  怎么写  ', multiple: false, selected: [' 甲 ', '甲', ''], other: '  说明一  ' },
    { question: '第二题', multiple: true, selected: ['乙一', '乙二', '乙三', '乙四'], other: '' },
    { question: '第三题', multiple: true, selected: [], other: '只填补充' },
    { question: '第四题', selected: ['丁'], other: '' },
  ];
  const snapshot = JSON.stringify(answers);
  const checked = validateAnswers(answers);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.answers, [
    { question: '第一题 怎么写', multiple: false, selected: ['甲'], other: '说明一' },
    { question: '第二题', multiple: true, selected: ['乙一', '乙二', '乙三', '乙四'], other: '' },
    { question: '第三题', multiple: true, selected: [], other: '只填补充' },
    { question: '第四题', multiple: false, selected: ['丁'], other: '' },
  ]);
  assert.equal(JSON.stringify(answers), snapshot);
  assert.equal(validateAnswers([...answers, minimalAnswers(1)[0]]).code, 'BAD_REQUEST');

  const harness = makeHarness({ replies: [{ text: '整理后的草稿' }] });
  const result = await post(harness, { sessionId: 's1', draft: '帮我做一个登录页', answers });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, kind: 'clear', text: '整理后的草稿', changed: true });
  assert.equal(harness.calls.length, 1);
  assert.equal(
    harness.calls[0].messages[0].content[0].text,
    'DRAFT:\n帮我做一个登录页\n\nANSWERS:\nQ: 第一题 怎么写\nA: 甲; 说明一\nQ: 第二题\nA: 乙一; 乙二; 乙三; 乙四\nQ: 第三题\nA: 只填补充\nQ: 第四题\nA: 丁',
  );
});

test('invalid answer boundaries are rejected before any model call', async () => {
  const harness = makeHarness({ replies: [{ text: '不应到达模型' }] });
  const base = { question: '还有别的吗？', multiple: false, selected: ['甲'], other: '' };
  const cases = [
    { label: 'zero answers', code: 'BAD_REQUEST', answers: [] },
    { label: 'five questions', code: 'BAD_REQUEST', answers: Array.from({ length: 5 }, (_, index) => ({ ...base, question: `第${index + 1}题` })) },
    { label: 'five selected', code: 'BAD_REQUEST', answers: [{ ...base, selected: ['一', '二', '三', '四', '五'] }] },
    { label: 'option 121', code: 'BAD_REQUEST', answers: [{ ...base, selected: ['😀'.repeat(121)] }] },
    { label: 'question 201', code: 'BAD_REQUEST', answers: [{ ...base, question: '😀'.repeat(201) }] },
    { label: 'other 501', code: 'BAD_REQUEST', answers: [{ ...base, selected: [], other: '😀'.repeat(501) }] },
    { label: 'blank answer', code: 'NO_ANSWER', answers: [{ ...base, selected: [], other: ' \n ' }] },
    { label: 'null item', code: 'BAD_REQUEST', answers: [null] },
  ];
  for (const item of cases) {
    const result = await post(harness, { sessionId: 's1', draft: '帮我做一个登录页', answers: item.answers });
    assert.equal(result.status, 200, item.label);
    assert.equal(result.body.ok, false, item.label);
    assert.equal(result.body.code, item.code, item.label);
    assert.equal('text' in result.body, false, item.label);
  }
  assert.equal(harness.calls.length, 0);
});

test('Unicode limits: options at 120 and other at 500 characters count code points', () => {
  const astral = '😀';
  const optionAnswer = (text) => ({ question: '选哪一个？', multiple: true, selected: [text], other: '' });
  const otherAnswer = (text) => ({ question: '还有什么补充？', multiple: false, selected: [], other: text });
  for (const [count, ok] of [[119, true], [120, true], [121, false]]) {
    for (const value of [astral.repeat(count), '选'.repeat(count)]) {
      const checked = validateAnswers([optionAnswer(value)]);
      assert.equal(checked.ok, ok, `option code points=${count} utf16=${value.length}`);
      if (ok) {
        assert.equal(checked.answers[0].selected[0], value);
        assert.equal(Array.from(checked.answers[0].selected[0]).length, count);
      }
    }
  }
  const maxOption = astral.repeat(119) + '选';
  assert.equal(Array.from(maxOption).length, 120);
  assert.equal(maxOption.length, 239);
  const acceptedOption = validateAnswers([optionAnswer('  ' + maxOption + '  ')]);
  assert.equal(acceptedOption.ok, true);
  assert.deepEqual(acceptedOption.answers, [{ question: '选哪一个？', multiple: true, selected: [maxOption], other: '' }]);

  for (const [count, ok] of [[499, true], [500, true], [501, false]]) {
    for (const value of [astral.repeat(count), '字'.repeat(count)]) {
      const checked = validateAnswers([otherAnswer(value)]);
      assert.equal(checked.ok, ok, `other code points=${count} utf16=${value.length}`);
      if (ok) {
        assert.equal(checked.answers[0].other, value);
        assert.equal(Array.from(checked.answers[0].other).length, count);
      }
    }
  }
  const maxOther = astral.repeat(499) + '字';
  assert.equal(Array.from(maxOther).length, 500);
  assert.equal(maxOther.length, 999);
  const acceptedOther = validateAnswers([otherAnswer(' \n' + maxOther + '\t ')]);
  assert.equal(acceptedOther.ok, true);
  assert.deepEqual(acceptedOther.answers, [{ question: '还有什么补充？', multiple: false, selected: [], other: maxOther }]);
  const spacedOther = astral.repeat(249) + '  ' + astral.repeat(249);
  assert.equal(Array.from(spacedOther).length, 500);
  assert.equal(validateAnswers([otherAnswer(spacedOther)]).answers[0].other, spacedOther);
  assert.equal(validateAnswers([otherAnswer(spacedOther + '字')]).code, 'BAD_REQUEST');

  const maxQuestion = astral.repeat(200);
  assert.equal(validateAnswers([{ question: maxQuestion, multiple: false, selected: ['甲'], other: '' }]).ok, true);
  assert.equal(validateAnswers([{ question: maxQuestion + '字', multiple: false, selected: ['甲'], other: '' }]).code, 'BAD_REQUEST');
});

test('analysis respects the model decision for the same draft at both question limits', async () => {
  const draft = '/tmp/notes';
  const fourth = { question: '使用什么语言？', multiple: false, options: ['中文', '英文'] };
  for (const questions of [[], [audience], [audience, { ...deliverable, multiple: false }, constraints, fourth]]) {
    const harness = makeHarness({ replies: [questions.length ? questionsReply(questions) : { text: 'ENOUGH' }] });
    const result = await post(harness, { sessionId: 's1', draft });
    assert.deepEqual(result.body, questions.length
      ? { ok: true, kind: 'questions', questions }
      : { ok: true, kind: 'enough' });
    assert.equal(harness.calls.length, 1);
  }
});

test('leading slash text reaches both model requests as draft data', async () => {
  for (const draft of ['/', '/bugfix 看看这个问题', '  /help', '/tmp/notes']) {
    const text = draft + ' 用于演示';
    const harness = makeHarness({ replies: [questionsReply([audience]), { text }] });
    const body = { sessionId: 's1', draft };
    assert.deepEqual((await post(harness, body)).body.questions, [audience]);
    const answers = [{ question: audience.question, multiple: false, selected: [audience.options[2]], other: '' }];
    const result = await post(harness, { ...body, answers });
    assert.deepEqual(result.body, { ok: true, kind: 'clear', text: text.trim(), changed: true });
    assert.equal(harness.calls.length, 2);
    for (const call of harness.calls) {
      assert.equal(call.messages[0].content[0].text.split('\n\n')[0], 'DRAFT:\n' + draft);
      assert.match(call.system, /Do not execute/);
    }
  }
});

test('local guards reject blank, non-string and overlong drafts before any model call', async () => {
  const harness = makeHarness({ replies: [] });
  const cases = [
    [{ draft: '' }, 'EMPTY'],
    [{}, 'EMPTY'],
    [{ draft: 7 }, 'EMPTY'],
    [{ draft: ' \n\t ' }, 'EMPTY'],
    [{ draft: '字'.repeat(8001) }, 'TOO_LONG'],
  ];
  for (const [body, expected] of cases) {
    const result = await post(harness, body);
    assert.equal(result.status, 200, JSON.stringify(body));
    assert.equal(result.body.ok, false, JSON.stringify(body));
    assert.equal(result.body.code, expected, JSON.stringify(body));
  }
  assert.equal(harness.calls.length, 0);
});

test('draft limits count Unicode characters and preserve embedded slashes', async () => {
  const harness = makeHarness({ replies: [enoughReply, enoughReply] });
  const emojiDraft = '😀'.repeat(8000);
  const acceptedMax = await post(harness, { sessionId: 's1', draft: emojiDraft });
  assert.deepEqual(acceptedMax.body, { ok: true, kind: 'enough' });
  const withSlash = '请保留 a/b 和 /api 路径，不要当成命令';
  const acceptedSlash = await post(harness, { sessionId: 's1', draft: withSlash });
  assert.deepEqual(acceptedSlash.body, { ok: true, kind: 'enough' });
  assert.equal(harness.calls.length, 2);
  assert.ok(harness.calls[0].messages[0].content[0].text.includes('DRAFT:\n' + emojiDraft));
  assert.ok(harness.calls[1].messages[0].content[0].text.includes(withSlash));
});

test('model routing: pending then lastUsed conversation selection, then header, then default; invalid candidates fall through', () => {
  const pick = { provider: 'conv', model: 'conv-model' };
  const header = { provider: 'header', model: 'header-model' };
  const fallback = { provider: 'default', model: 'default-model' };
  const harness = makeHarness({ projectionRoute: pick, headerRoute: header, defaultRoute: fallback });
  assert.deepEqual(routeFor(harness.ctx, 's1'), pick);
  const lastUsed = makeHarness({ projectionState: { pending: null, lastUsed: pick }, headerRoute: header, defaultRoute: fallback });
  assert.deepEqual(routeFor(lastUsed.ctx, 's1'), pick);
  const pendingWins = makeHarness({ projectionState: { pending: pick, lastUsed: header }, headerRoute: header, defaultRoute: fallback });
  assert.deepEqual(routeFor(pendingWins.ctx, 's1'), pick);
  const invalidPending = makeHarness({ projectionState: { pending: { provider: '  ', model: 'bad' }, lastUsed: pick }, headerRoute: header, defaultRoute: fallback });
  assert.deepEqual(routeFor(invalidPending.ctx, 's1'), pick);
  const invalidProjection = makeHarness({ projectionState: { pending: null, lastUsed: { provider: 'x', model: '' } }, headerRoute: header, defaultRoute: fallback });
  assert.deepEqual(routeFor(invalidProjection.ctx, 's1'), header);
  const noProjection = makeHarness({ noProjection: true, headerRoute: pick, defaultRoute: fallback });
  assert.deepEqual(routeFor(noProjection.ctx, 's1'), pick);
  const invalidHeader = makeHarness({ noProjection: true, headerRoute: { provider: 'hdr', model: ' ' }, defaultRoute: fallback });
  assert.deepEqual(routeFor(invalidHeader.ctx, 's1'), fallback);
  const noSession = makeHarness({ noSession: true, defaultRoute: fallback });
  assert.deepEqual(routeFor(noSession.ctx, 's1'), fallback);
  const none = makeHarness({ noSession: true, defaultRoute: null });
  assert.equal(routeFor(none.ctx, 's1'), null);
  const exactIds = makeHarness({ projectionState: { pending: { provider: ' conv ', model: ' model ', reasoningEffort: ' high ' } } });
  assert.deepEqual(routeFor(exactIds.ctx, 's1'), { provider: ' conv ', model: ' model ', reasoningEffort: 'high' });
});

test('no model service or no route yields NO_MODEL', async () => {
  assert.equal((await post(makeHarness({ noLlm: true }), { sessionId: 's1', draft: '帮我看看' })).body.code, 'NO_MODEL');
  const harness = makeHarness({ noSession: true, defaultRoute: null });
  assert.equal((await post(harness, { sessionId: 's1', draft: '帮我看看' })).body.code, 'NO_MODEL');
  assert.equal(harness.calls.length, 0);
});

test('selected route including reasoning effort is passed to the model stream', async () => {
  const harness = makeHarness({
    projectionState: { pending: { provider: ' conv ', model: ' model ', reasoningEffort: ' high ' } },
    replies: [enoughReply],
  });
  const result = await post(harness, { sessionId: 's1', draft: '已经清楚的请求' });
  assert.deepEqual(result.body, { ok: true, kind: 'enough' });
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].provider, ' conv ');
  assert.equal(harness.calls[0].model, ' model ');
  assert.equal(harness.calls[0].reasoningEffort, 'high');
  const plain = makeHarness({ replies: [enoughReply] });
  await post(plain, { sessionId: 's1', draft: '已经清楚的请求' });
  assert.equal('reasoningEffort' in plain.calls[0], false);
});

test('empty or truncated analysis output is rejected without repair or draft leakage', async () => {
  const draft = '帮我做一个登录页面';
  const empty = makeHarness({ replies: [{ text: '   ' }] });
  const emptyResult = await post(empty, { draft });
  assert.equal(emptyResult.body.code, 'EMPTY_OUTPUT');
  assert.equal(empty.calls.length, 1);
  assert.equal('text' in emptyResult.body, false);
  const truncated = makeHarness({ replies: [{ text: 'Q: 这次想拿到什么？\n- 可运行的页面代码', reason: { kind: 'max-tokens' } }] });
  const truncatedResult = await post(truncated, { draft });
  assert.equal(truncatedResult.body.code, 'BAD_OUTPUT');
  assert.equal(truncatedResult.body.message, 'The model output was truncated.');
  assert.equal(truncated.calls.length, 1);
  assert.equal('text' in truncatedResult.body, false);
  for (const body of [emptyResult.body, truncatedResult.body]) {
    assert.doesNotMatch(JSON.stringify(body), new RegExp(draft));
  }
  const malformed = makeHarness({ replies: [{ text: '当然可以，以下是结果……' }, { text: '还是不能解析' }] });
  const malformedResult = await post(malformed, { draft });
  assert.equal(malformedResult.body.code, 'BAD_OUTPUT');
  assert.equal(malformed.calls.length, 2);
  assert.equal('text' in malformedResult.body, false);
  assert.doesNotMatch(JSON.stringify(malformedResult.body), new RegExp(draft));
});

function scriptedStream(reply) {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      return (async function* () {
        if (reply.throw !== undefined) throw reply.throw;
        for (const chunk of reply.chunks ?? []) yield chunk;
        if (reply.finish !== undefined) yield { type: 'finish', reason: reply.finish };
      })();
    },
  };
  return { llm, calls };
}

test('model stream joins indexed text deltas, honors block-end and maps terminal reasons', async () => {
  const route = { provider: 'p', model: 'm', reasoningEffort: 'high' };
  const assembled = scriptedStream({
    chunks: [
      { type: 'text-delta', index: 0, text: 'Hel' },
      { type: 'text-delta', index: 1, text: 'ignored' },
      { type: 'text-delta', index: 0, text: 'lo' },
      { type: 'block-end', index: 1, block: { type: 'text', text: ' world' } },
      { type: 'reasoning', text: 'not output' },
    ],
    finish: { kind: 'stop' },
  });
  const ok = await callModel(assembled.llm, { route, system: 'sys', userText: 'user', maxTokens: 1234 });
  assert.deepEqual(ok, { ok: true, text: 'Hello world' });
  assert.equal(assembled.calls.length, 1);
  assert.equal(assembled.calls[0].provider, 'p');
  assert.equal(assembled.calls[0].model, 'm');
  assert.equal(assembled.calls[0].reasoningEffort, 'high');
  assert.equal(assembled.calls[0].system, 'sys');
  assert.equal(assembled.calls[0].maxTokens, 1234);
  assert.equal(assembled.calls[0].temperature, 0.2);
  assert.equal(assembled.calls[0].messages[0].content[0].text, 'user');
  const blockOnly = scriptedStream({ chunks: [{ type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }], finish: { kind: 'stop' } });
  assert.deepEqual(await callModel(blockOnly.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 }), { ok: true, text: 'done' });
  assert.equal('reasoningEffort' in blockOnly.calls[0], false);
  const errored = scriptedStream({ finish: { kind: 'error', failure: { message: 'boom' } } });
  assert.deepEqual(await callModel(errored.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 }), { ok: false, code: 'UPSTREAM', message: 'The model call failed.' });
  const cancelled = scriptedStream({ finish: { kind: 'aborted' } });
  assert.equal((await callModel(cancelled.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 })).code, 'ABORTED');
  const truncated = scriptedStream({ chunks: [{ type: 'text-delta', index: 0, text: 'partial' }], finish: { kind: 'max-tokens' } });
  assert.equal((await callModel(truncated.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 })).code, 'BAD_OUTPUT');
  const empty = scriptedStream({ finish: { kind: 'stop' } });
  assert.equal((await callModel(empty.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 })).code, 'EMPTY_OUTPUT');
  const thrown = scriptedStream({ throw: new Error('socket closed') });
  assert.deepEqual(await callModel(thrown.llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 1 }), { ok: false, code: 'UPSTREAM', message: 'The model call failed.' });
});

test('each model call times out after 60 seconds and aborts its stream', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seenSignal;
  const llm = {
    stream(options) {
      seenSignal = options.signal;
      return (async function* () {
        await new Promise((resolve) => {
          if (options.signal.aborted) resolve();
          else options.signal.addEventListener('abort', resolve, { once: true });
        });
      })();
    },
  };
  const pending = callModel(llm, { route: { provider: 'p', model: 'm' }, system: 's', userText: 'u', maxTokens: 10 });
  await Promise.resolve();
  assert.equal(seenSignal.aborted, false);
  t.mock.timers.tick(59999);
  await Promise.resolve();
  assert.equal(seenSignal.aborted, false);
  t.mock.timers.tick(1);
  const result = await pending;
  assert.deepEqual(result, { ok: false, code: 'TIMEOUT', message: 'The model call timed out.' });
  assert.equal(seenSignal.aborted, true);
});

test('closing the HTTP response aborts the in-flight model stream and returns ABORTED', async () => {
  const harness = makeHarness({ replies: [{ hold: true }] });
  const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: 's1', draft: '帮我做一个登录页面' }))]);
  req.method = 'POST';
  req.url = API;
  const res = fakeResponse();
  const pending = harness.handler(req, res);
  for (let attempt = 0; attempt < 50 && harness.calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].signal.aborted, false);
  res.emit('close');
  assert.equal(harness.calls[0].signal.aborted, true);
  await pending;
  assert.equal(res.status, 200);
  assert.deepEqual(res.payload, { ok: false, code: 'ABORTED', message: 'The request was cancelled.' });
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

test('length guard scales allowance with confirmed answers and rejects runaway synthesis', async () => {
  const draft = '帮我做一个登录页面';
  const shortAnswers = [
    { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' },
    { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: '' },
  ];
  const longDetail = '数据保存在本地且只同步用户明确选择的字段，'.repeat(10);
  const richAnswers = [
    { question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' },
    { question: deliverable.question, multiple: false, selected: ['可运行的页面代码'], other: longDetail },
  ];
  assert.equal(exceedsClarifyBudget(draft, shortAnswers, '帮我用 React 做一个可运行的公司内部登录页面，不要求登录后的功能。'), false);
  assert.equal(exceedsClarifyBudget(draft, shortAnswers, '很长的结果'.repeat(200)), true);
  const expanded = '字'.repeat(300);
  assert.equal(exceedsClarifyBudget(draft, shortAnswers, expanded), true);
  assert.equal(exceedsClarifyBudget(draft, richAnswers, expanded), false);
  const reasonable = '帮我用现有项目的技术栈做一个可运行的公司内部登录页面。';
  const okHarness = makeHarness({ replies: [{ text: reasonable }] });
  const ok = await post(okHarness, { draft, answers: shortAnswers });
  assert.deepEqual(ok.body, { ok: true, kind: 'clear', text: reasonable, changed: true });
  assert.equal(okHarness.calls.length, 1);
  const overgrown = makeHarness({ replies: [{ text: '很长的结果'.repeat(200) }] });
  const over = await post(overgrown, { draft, answers: shortAnswers });
  assert.equal(over.body.code, 'TOO_LONG_OUTPUT');
  assert.equal('text' in over.body, false);
  assert.doesNotMatch(JSON.stringify(over.body), new RegExp(draft));
});

test('already-unchanged synthesis is reported with changed=false', async () => {
  const harness = makeHarness({ replies: [{ text: '帮我做一个登录页面' }] });
  const result = await post(harness, {
    draft: '帮我做一个登录页面',
    answers: [{ question: audience.question, multiple: false, selected: ['公司内部员工'], other: '' }],
  });
  assert.deepEqual(result.body, { ok: true, kind: 'clear', text: '帮我做一个登录页面', changed: false });
});

test('recentConversation keeps the latest six visible user/model texts in chronological order', () => {
  const messages = [];
  for (let index = 0; index < 4; index += 1) {
    messages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '问题' + index }] });
    messages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '回答' + index }] });
  }
  messages.push({ role: 'user', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'INJECTED_CONTEXT' }] });
  messages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: '不应出现的思考' }] });
  messages.push({ role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] });
  assert.equal(
    recentConversation({ deriveMessages: () => messages }),
    ['User: 问题1', 'Assistant: 回答1', 'User: 问题2', 'Assistant: 回答2', 'User: 问题3', 'Assistant: 回答3'].join('\n\n'),
  );
  assert.equal(recentConversation({ deriveMessages: () => { throw new Error('broken'); } }), '');
  assert.equal(recentConversation({ deriveMessages: () => 'not an array' }), '');
  assert.equal(recentConversation(undefined), '');
});

test('recentConversation clips each message and bounds total context to the newest lines within budget', () => {
  const longMessages = [];
  for (let index = 0; index < 4; index += 1) {
    longMessages.push({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '问' + index + ' ' + '甲'.repeat(700) }] });
    longMessages.push({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '答' + index + ' ' + '乙'.repeat(700) }] });
  }
  const text = recentConversation({ deriveMessages: () => longMessages });
  assert.ok(text.length <= 3200);
  assert.ok(text.includes('User: 问3 ' + '甲'.repeat(597) + '…'));
  assert.ok(text.includes('Assistant: 答3 ' + '乙'.repeat(597) + '…'));
  assert.ok(!text.includes('问3 ' + '甲'.repeat(598)));
  assert.ok(!text.includes('问0'));
  const lines = text.split('\n\n');
  assert.ok(lines.length >= 1 && lines.length <= 6);
  const exact = recentConversation({ deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '字'.repeat(600) }] }] });
  assert.equal(exact, 'User: ' + '字'.repeat(600));
  const over = recentConversation({ deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '字'.repeat(601) }] }] });
  assert.equal(over, 'User: ' + '字'.repeat(600) + '…');
});

test('merge call includes bounded visible conversation context and omits tool and reasoning text', async () => {
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '之前说过要本地存储' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '收到' }] },
    { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: '不应出现的思考' }] },
  ];
  const harness = makeHarness({ messages, replies: [{ text: '帮我做一个登录页面，并保存在本地。' }] });
  const result = await post(harness, {
    sessionId: 's1',
    draft: '帮我做一个登录页面',
    answers: [{ question: audience.question, multiple: false, selected: ['公司内部员工'], other: '保存在本地' }],
  });
  assert.equal(result.body.ok, true);
  assert.equal(harness.calls.length, 1);
  const sent = harness.calls[0].messages[0].content[0].text;
  assert.equal(sent, 'DRAFT:\n帮我做一个登录页面\n\nCONTEXT:\nUser: 之前说过要本地存储\n\nAssistant: 收到\n\nANSWERS:\nQ: 这个登录页主要给谁用？\nA: 公司内部员工; 保存在本地');
  assert.doesNotMatch(sent, /SECRET_TOOL_OUTPUT|不应出现的思考/);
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

test('HTTP validation rejects wrong path, method, malformed JSON, non-object and oversized bodies', async () => {
  const harness = makeHarness({ replies: [] });
  const wrongPath = await post(harness, {}, { url: '/nope' });
  assert.equal(wrongPath.status, 404);
  assert.equal(wrongPath.body.code, 'NOT_FOUND');
  const wrongMethod = await post(harness, {}, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.code, 'METHOD');
  const badJson = await post(harness, null, { raw: '{bad json' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 'BAD_BODY');
  for (const raw of ['[]', 'null', '"text"', '42']) {
    const result = await post(harness, null, { raw });
    assert.equal(result.status, 400, raw);
    assert.equal(result.body.code, 'BAD_REQUEST', raw);
  }
  const oversized = await post(harness, null, { raw: JSON.stringify({ draft: '帮我看看', padding: 'a'.repeat(128 * 1024) }) });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.code, 'BAD_BODY');
  assert.equal(harness.calls.length, 0);
  const accepted = makeHarness({ replies: [enoughReply, enoughReply] });
  assert.equal((await post(accepted, { draft: '已经清楚' }, { url: API + '/' })).status, 200);
  assert.equal((await post(accepted, { draft: '已经清楚' }, { url: API + '?source=test' })).status, 200);
  assert.equal(accepted.calls.length, 2);
});

test('Property validateAnswers matches independent Unicode and count rules for seeded random payloads', () => {
  const rawSeed = process.env.TEST_SEED;
  if (rawSeed !== undefined && (!/^[0-9]+$/.test(rawSeed) || BigInt(rawSeed) >= 2n ** 32n)) {
    assert.fail('TEST_SEED must be a decimal uint32');
  }
  const seed = rawSeed === undefined ? 20261230 : Number(rawSeed);
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (items) => items[Math.floor(random() * items.length)];
  const chance = (numerator, denominator) => random() < numerator / denominator;
  const randomInt = (max) => Math.floor(random() * max);

  const normalizeInline = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
  const codePointLength = (text) => Array.from(text).length;
  const expectedValidation = (rawAnswers) => {
    if (!Array.isArray(rawAnswers) || rawAnswers.length < 1 || rawAnswers.length > 4) {
      return { ok: false, code: 'BAD_REQUEST' };
    }
    const answers = [];
    let anyAnswered = false;
    for (const raw of rawAnswers) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, code: 'BAD_REQUEST' };
      const question = normalizeInline(raw.question);
      if (question === '' || codePointLength(question) > 200) return { ok: false, code: 'BAD_REQUEST' };
      let multiple = false;
      if (raw.multiple !== undefined) {
        if (typeof raw.multiple !== 'boolean') return { ok: false, code: 'BAD_REQUEST' };
        multiple = raw.multiple;
      }
      if (!Array.isArray(raw.selected) || raw.selected.length > 4) return { ok: false, code: 'BAD_REQUEST' };
      const selected = [];
      for (const item of raw.selected) {
        if (typeof item !== 'string') return { ok: false, code: 'BAD_REQUEST' };
        const text = normalizeInline(item);
        if (text === '') continue;
        if (codePointLength(text) > 120) return { ok: false, code: 'BAD_REQUEST' };
        if (!selected.includes(text)) selected.push(text);
      }
      let other = '';
      if (raw.other !== undefined) {
        if (typeof raw.other !== 'string') return { ok: false, code: 'BAD_REQUEST' };
        other = raw.other.trim();
        if (codePointLength(other) > 500) return { ok: false, code: 'BAD_REQUEST' };
      }
      if (selected.length > 0 || other !== '') anyAnswered = true;
      answers.push({ question, multiple, selected, other });
    }
    if (!anyAnswered) return { ok: false, code: 'NO_ANSWER' };
    return { ok: true, answers };
  };

  const astral = ['😀', '𠮷', '🧪'];
  const inline = ['😀', '𠮷', '🧪', '字', 'é', 'a', 'Z'];
  const coreOfLength = (length) => {
    let out = '';
    for (let index = 0; index < length; index += 1) {
      out += index % 3 === 0 ? pick(astral) : pick(inline);
    }
    return out;
  };
  const inlineValue = (targets, prefix) => {
    const target = pick(targets);
    const core = target < 0 ? prefix + randomInt(1000) : coreOfLength(target);
    return chance(1, 4) ? `  ${core} ` : core;
  };
  const questionValue = () => {
    if (chance(1, 20)) return pick(['   ', coreOfLength(201), null, 5]);
    return inlineValue([-1, -1, -1, -1, 199, 200, 200], '问题');
  };
  const optionValue = () => {
    if (chance(1, 20)) return pick([coreOfLength(121), 3, null]);
    if (chance(1, 12)) return ' \t ';
    return inlineValue([-1, -1, -1, -1, 119, 120, 120], '选项');
  };
  const selectedValue = () => {
    if (chance(1, 34)) return pick(['not-an-array', null, 5]);
    const count = pick([0, 1, 1, 2, 2, 3, 4, 4, 4]);
    const items = Array.from({ length: count }, () => optionValue());
    if (items.length >= 2 && chance(1, 4)) items[randomInt(items.length)] = ` ${items[0]} `;
    if (items.length >= 1 && chance(1, 7)) items[randomInt(items.length)] = ' \t ';
    return items;
  };
  const otherValue = () => {
    const roll = random();
    if (roll < 0.25) return undefined;
    if (roll < 0.45) return '';
    if (roll < 0.55) return pick(['   ', ' \n\t ']);
    if (roll < 0.59) return pick([coreOfLength(501), 9, null]);
    const target = pick([-1, -1, -1, 499, 500, 500]);
    const core = target < 0 ? '补充' + randomInt(1000) : coreOfLength(target);
    return chance(1, 4) ? `  ${core}\t` : core;
  };
  const multipleValue = () => {
    const roll = random();
    if (roll < 0.04) return pick(['yes', 0, null]);
    if (roll < 0.3) return undefined;
    return chance(1, 2);
  };
  const answerItem = () => {
    if (chance(1, 60)) return pick([null, [], 'text']);
    const raw = { question: questionValue(), selected: selectedValue(), other: otherValue() };
    const multiple = multipleValue();
    if (multiple !== undefined) raw.multiple = multiple;
    return raw;
  };
  const payload = () => {
    if (chance(1, 30)) return pick([null, {}, 'answers', 5]);
    const count = pick([1, 1, 2, 3, 4, 4, 4, 5]);
    return Array.from({ length: count }, () => answerItem());
  };

  let accepted = 0;
  let rejected = 0;
  for (let sample = 0; sample < 256; sample += 1) {
    const raw = payload();
    const snapshot = JSON.stringify(raw);
    const expected = expectedValidation(raw);
    const context = `seed=${seed} sample=${sample} payload=${snapshot}`;
    let actual;
    try {
      actual = validateAnswers(raw);
    } catch (error) {
      assert.fail(`${context} threw ${error?.stack ?? error}`);
    }
    if (expected.ok) {
      accepted += 1;
      assert.equal(actual.ok, true, context);
      assert.deepEqual(actual.answers, expected.answers, context);
    } else {
      rejected += 1;
      assert.equal(actual.ok, false, context);
      assert.equal(actual.code, expected.code, context);
    }
    assert.equal(JSON.stringify(raw), snapshot, `${context} input was mutated`);
  }
  assert.ok(accepted > 20 && rejected > 20, `seed=${seed} accepted=${accepted} rejected=${rejected}`);
});
