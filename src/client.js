/**
 * dsh-clarify-together — browser half.
 *
 * One compact "Clarify" button in the composer. Clicking it opens a
 * floating popover that grows from the button's center line: analysis first,
 * then one question at a time with native radio/checkbox options plus an
 * always-available Other field, Previous/Next, and Update draft. Updating sends the
 * user's confirmed answers to the host, which merges only those details into
 * the draft. When the draft already has enough information, nothing changes.
 *
 * The popover is portalled to document.body so the composer cannot clip it.
 * Theme CSS variables are read from the button's own context and copied onto
 * the portal root, so the floating window stays an opaque, themed surface.
 */
window.__ModuleLoader__.load({
  id: 'dsh-clarify-together',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-clarify-together';
    const API = '/dsh-clarify-together/api/clarify';
    const STYLE_ATTR = 'dsh-clarify-together';
    const MAX_OTHER_CHARS = 500;
    const NOTICE_MS = 4200;
    const MINI_NOTICE_MS = 2000;
    const ERROR_NOTICE_MS = 6500;
    const POPOVER_WIDTH = 280;

    // Tokens used by the floating window. They are resolved at the composer
    // button (where the host theme is present) and copied to the body portal.
    const THEME_VAR_NAMES = [
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-bg-layer-2',
      '--dsw-alias-bg-base',
      '--dsw-alias-label-primary',
      '--dsw-alias-label-secondary',
      '--dsw-alias-label-primary-foreground',
      '--dsw-alias-border-l1',
      '--dsw-alias-border-l2',
      '--dsw-alias-brand-primary',
      '--dsw-alias-state-error-primary',
      '--dsw-alias-state-success-primary',
      '--dsw-alias-button-primary-fill',
      '--dsw-alias-button-primary-hover',
      '--dsw-alias-button-info-fill',
      '--dsw-alias-button-info-hover',
      '--dsw-alias-interactive-bg-hover',
      '--dsw-elevation-panel',
      '--dsw-shadow-lv3',
    ];

    // Inlined by scripts/build.mjs. No additional runtime requests.
    const dictionaries = __CLARIFY_DICTIONARIES__;
    const fallback = (key, params = {}) => (dictionaries.en[key] ?? key)
      .replace(/\{(\w+)\}/g, (token, name) => Object.hasOwn(params, name) ? String(params[name]) : token);
    let t = fallback;
    let subscribeLocale = () => () => {};
    let localeSnapshot = () => 'en';

    const states = new Map();
    const listeners = new Map();
    const views = new Map();
    const controllers = new Map();
    const serials = new Map();

    function blankAnswers(questions) {
      return questions.map(() => ({ selected: [], other: '' }));
    }

    function fresh() {
      return {
        phase: 'idle', // idle | analyzing | open | generating | copy | done
        range: null,
        manualCopy: false,
        step: 0,
        draft: '',
        questions: [],
        answers: [],
        backup: '',
        result: '',
        error: null, // translation key for the merge error
        notice: null, // translate the key at render time, including after a language switch
      };
    }

    function stateFor(sessionId) {
      let state = states.get(sessionId);
      if (state === undefined) {
        state = fresh();
        states.set(sessionId, state);
      }
      return state;
    }

    function setState(sessionId, patch) {
      const next = Object.assign({}, stateFor(sessionId), patch);
      states.set(sessionId, next);
      const set = listeners.get(sessionId);
      if (set === undefined) return;
      for (const fn of Array.from(set)) {
        try {
          fn();
        } catch (error) {
          console.error('[dsh-clarify-together] subscriber failed', error);
        }
      }
    }

    function subscribe(sessionId, fn) {
      let set = listeners.get(sessionId);
      if (set === undefined) {
        set = new Set();
        listeners.set(sessionId, set);
      }
      set.add(fn);
      return () => {
        set.delete(fn);
        if (set.size === 0) listeners.delete(sessionId);
      };
    }

    function useStore(sessionId) {
      const subscribeHere = React.useCallback((fn) => subscribe(sessionId, fn), [sessionId]);
      return React.useSyncExternalStore(subscribeHere, () => stateFor(sessionId));
    }

    function nextSerial(sessionId) {
      const next = (serials.get(sessionId) || 0) + 1;
      serials.set(sessionId, next);
      return next;
    }

    function abortController(sessionId) {
      const controller = controllers.get(sessionId);
      if (controller === undefined) return;
      controllers.delete(sessionId);
      try {
        controller.abort();
      } catch {
        /* already settled */
      }
    }

    // InputState.draft expands chips. TokenSpan counts each chip (including
    // quotes absent from occurrences) as ONE UTF-16 unit. Never read previews.
    const ATOM = '\uFFFC';
    function detectDocument(editor) {
      function visit(node) {
        if (node.nodeType === 3) return node.nodeValue;
        if (node.matches('[data-composer-chip],[data-composer-quote]')) return ATOM;
        if (node.matches('[data-composer-command],[contenteditable="false"],[data-lexical-decorator]')) throw Error();
        if (node.tagName === 'BR') return node.nextSibling ? '\n' : '';
        return Array.from(node.childNodes, visit).join('');
      }
      return Array.from(editor.children, visit).join('\n');
    }

    function readDraft(input, editor) {
      const raw = input?.draft;
      if (typeof raw !== 'string' || (input.phase && input.phase !== 'plain')) return null;
      let doc = raw;
      const refs = input.occurrences ?? [];
      if (editor) {
        if (!editor.isContentEditable || editor.matches('[data-composer-composing]')) return null;
        try { doc = detectDocument(editor); } catch { return null; }
        const atoms = editor.querySelectorAll('[data-composer-chip],[data-composer-quote]').length;
        const pieces = doc.split(ATOM);
        if (editor.querySelectorAll('[data-composer-chip]').length !== refs.length ||
            pieces.length !== atoms + 1 || (!atoms && doc !== raw)) return null;
        // Reject a stale DOM or unexpected extra text around atomic nodes.
        if (atoms) {
          if (!raw.startsWith(pieces[0]) || !raw.endsWith(pieces.at(-1))) return null;
          let cursor = pieces[0].length;
          for (const part of pieces.slice(1, -1)) {
            const offset = raw.indexOf(part, cursor + 1);
            if (offset < 0) return null;
            cursor = offset + part.length;
          }
          if (cursor >= raw.length - pieces.at(-1).length) return null;
        }
      } else {
        // Hosts publishing explicit clipboard ranges can also be read without a DOM.
        const ranges = [...refs, ...(input.quotes ?? [])].sort((a, b) => b.offset - a.offset);
        let limit = raw.length;
        for (const { offset, length } of ranges) {
          if (!Number.isInteger(offset) || !Number.isInteger(length) || length < 1 ||
              offset < 0 || offset + length > limit) return null;
          doc = doc.slice(0, offset) + ATOM + doc.slice(offset + length);
          limit = offset;
        }
      }
      const parts = doc.split(ATOM);
      const active = parts.filter(part => part.trim());
      if (!active.length) return null;
      const single = active.length === 1;
      const draft = single && parts.length === 1 ? doc : active.map(part => part.trim()).join('\n');
      const start = single ? doc.indexOf(draft) : -1;
      const structure = JSON.stringify([input.attachmentIds ?? [],
        refs.map(ref => [ref.occurrenceId, ref.source, ref.ref])]);
      return { draft, doc, start, end: start + draft.length, structure, draftRev: input.draftRev };
    }

    const ACTIVITY_SLOT = 'conversation.input.activity';
    const ACTIVITY = '[data-slot="' + ACTIVITY_SLOT + '"]';
    const BUSY = '[aria-busy="true"]';
    const BUSY_ACTIVITY = ACTIVITY + ' ' + BUSY;

    function blocked(root, card) {
      return root?.closest('[hidden]') || card?.querySelector(BUSY_ACTIVITY);
    }

    const pendingActivity = new WeakMap();

    // A click or a resolved request can run before the observer callback.
    // Drain only at action boundaries, never while rendering a component.
    function interruptedBeforeAction(sessionId) {
      const root = views.get(sessionId)?.root.current;
      return pendingActivity.get(root)?.() ?? false;
    }

    // Inspect prior states without changing the live DOM. A later move can
    // separate a busy leaf from its slot, or put an idle leaf in a toolbar
    // where it only becomes busy after leaving the slot.
    function previouslyBusy(records, card) {
      if (!records.some(r => r.removedNodes?.length ||
          (r.attributeName === 'aria-busy' && r.oldValue === 'true') ||
          (r.attributeName === 'data-slot' && r.oldValue === ACTIVITY_SLOT))) return false;
      const busy = new Set(card.querySelectorAll(BUSY));
      const parents = new Map();
      const slots = new Map();
      // Removed branches may no longer be reachable from the card.
      for (const record of records) {
        for (const node of record.removedNodes ?? []) {
          if (node.matches?.(BUSY)) busy.add(node);
          for (const child of node.querySelectorAll?.(BUSY) ?? []) busy.add(child);
        }
      }
      const parent = node => parents.has(node) ? parents.get(node) : node.parentElement;
      function inSlot(node) {
        let activity = false;
        for (let p = parent(node); p; p = parent(p)) {
          if (p === card) return activity;
          activity ||= slots.get(p) ?? p.matches(ACTIVITY);
        }
        return false;
      }
      for (let i = records.length - 1; i >= 0; i--) {
        const { type, attributeName, oldValue, target, addedNodes, removedNodes } = records[i];
        if (type === 'childList') {
          for (const node of addedNodes) parents.set(node, null);
          for (const node of removedNodes) parents.set(node, target);
          if (!removedNodes.length) continue;
        } else if (attributeName === 'aria-busy') {
          if (oldValue !== 'true') { busy.delete(target); continue; }
          busy.add(target);
        } else if (attributeName === 'data-slot') {
          slots.set(target, oldValue === ACTIVITY_SLOT);
          if (oldValue !== ACTIVITY_SLOT) continue;
        } else continue;
        for (const node of busy) if (inSlot(node)) return true;
      }
      return false;
    }

    // The activity can keep its normal width while busy. Observe only this
    // card; the Clarify button's own aria-busy must never cancel its request.
    function watchComposer(root, sessionId, refresh) {
      const card = root?.closest('[data-composer-card]');
      if (!card) return;
      function check(records) {
        let relevant = false;
        let interrupted = previouslyBusy(records, card);
        for (const record of records) {
          const { target, attributeName, oldValue } = record;
          if (attributeName === 'hidden' && target.contains(root)) {
            relevant = true;
            interrupted ||= oldValue === null;
          } else if (attributeName === 'aria-busy' && target.closest(ACTIVITY)) {
            relevant = true;
          } else if (attributeName === 'data-slot') {
            relevant ||= oldValue === ACTIVITY_SLOT || target.matches(ACTIVITY);
          } else if (record.type === 'childList') {
            relevant ||= !!target.closest(ACTIVITY) || [...record.addedNodes, ...record.removedNodes].some(
              node => node.matches?.(ACTIVITY) || node.querySelector?.(ACTIVITY));
          } else if (target.matches('[data-composer-input]')) {
            relevant = true;
          }
        }
        if (!relevant && !interrupted) return false;
        interrupted ||= !!blocked(root, card);
        if (interrupted) cancelSession(sessionId);
        refresh(v => v + 1);
        return interrupted;
      }
      const observer = new MutationObserver(check);
      observer.observe(card, { subtree: true, childList: true, attributes: true, attributeOldValue: true,
        attributeFilter: ['hidden', 'aria-busy', 'data-slot', 'contenteditable', 'data-composer-composing'] });
      pendingActivity.set(root, () => check(observer.takeRecords()));
      refresh(v => v + 1);
      return () => {
        pendingActivity.delete(root);
        observer.disconnect();
      };
    }

    function snapshot(view) {
      if (!view) return null;
      const root = view.root.current;
      const card = root?.closest('[data-composer-card]');
      const editor = card?.querySelector('[data-composer-input]');
      if (blocked(root, card) || (typeof document !== 'undefined' && !editor)) return null;
      return readDraft(view.input, editor);
    }

    function matches(view, expected) {
      const now = snapshot(view);
      if (!expected || !now || now.doc !== expected.doc || now.structure !== expected.structure ||
          now.draftRev !== expected.draftRev || view.actions !== expected.actions) return false;
      try {
        return !view.actions?.captureInsertion || view.actions.captureInsertion().draftRev === now.draftRev;
      } catch { return false; }
    }

    function returnFocus(view) {
      if (typeof document === 'undefined' || !view?.root.current || !document.hasFocus()) return;
      const root = view.root.current;
      const card = root.closest('[data-composer-card]');
      const editor = card?.querySelector('[data-composer-input]');
      const active = document.activeElement;
      if (!editor?.isContentEditable || !editor.getClientRects().length || blocked(root, card) ||
          document.querySelector('[aria-modal="true"]') ||
          !(root.contains(active) || view.panel.current?.contains(active) || active === document.body)) return;
      editor.focus();
    }

    function dismiss(sessionId) {
      returnFocus(views.get(sessionId));
      cancelSession(sessionId);
    }

    function replaceRequest(actions, range, text) {
      if (range.start < 0 || !Number.isInteger(range.draftRev) ||
          typeof actions?.insertText !== 'function' || text.includes(ATOM)) return 'preserved';
      try {
        const { start, end, draftRev } = range;
        return actions.insertText(text, { start, end, draftRev }) === true ? null : 'writeFailed';
      } catch { return 'writeFailed'; }
    }

    function errorKey(response) {
      const code = typeof response?.code === 'string' ? response.code : 'UNKNOWN';
      const key = 'err_' + code;
      return Object.hasOwn(dictionaries.en, key) ? key : 'err_UNKNOWN';
    }

    async function postJson(body, signal) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (data === null || typeof data !== 'object') return { ok: false, code: 'UNKNOWN' };
      return data;
    }

    function normalizeQuestions(raw) {
      if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) return null;
      const questions = [];
      for (const item of raw) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
        if (typeof item.question !== 'string' || item.question.trim() === '') return null;
        if (!Array.isArray(item.options)) return null;
        const options = item.options.filter((option) => typeof option === 'string' && option.trim() !== '').map((option) => option.trim());
        if (options.length < 2 || options.length > 4) return null;
        questions.push({ question: item.question.trim(), multiple: item.multiple === true, options });
      }
      return questions.length > 0 ? questions : null;
    }

    function hasContent(answer) {
      return answer !== undefined && (answer.selected.length > 0 || answer.other.trim() !== '');
    }

    function hasAnyAnswer(answers) {
      return answers.some(hasContent);
    }

    function infoNotice(key) {
      return { tone: 'info', key };
    }

    function errorNotice(key) {
      return { tone: 'error', key };
    }

    function idleWithNotice(notice) {
      return Object.assign(fresh(), { notice });
    }

    function applyResult(sessionId, submittedDraft, text) {
      const view = views.get(sessionId);
      const range = stateFor(sessionId).range;
      if (!matches(view, range)) return cancelSession(sessionId);
      if (text.trim() === submittedDraft.trim()) {
        returnFocus(view);
        setState(sessionId, idleWithNotice(infoNotice('unchangedNotice')));
        return;
      }
      const error = replaceRequest(view.actions, range, text);
      if (error) {
        if (!matches(view, range)) return cancelSession(sessionId);
        setState(sessionId, { phase: 'copy', error, result: text });
        return;
      }
      const doc = range.doc.slice(0, range.start) + text + range.doc.slice(range.end);
      const updated = { ...range, doc, end: range.start + text.length, draftRev: range.draftRev + 1 };
      returnFocus(view);
      setState(sessionId, { ...fresh(), phase: 'done', range: updated, backup: submittedDraft, result: text });
    }

    async function copySuggestion(sessionId) {
      if (interruptedBeforeAction(sessionId)) return;
      const current = stateFor(sessionId);
      if (current.phase !== 'copy' || !matches(views.get(sessionId), current.range)) return cancelSession(sessionId);
      try {
        await navigator.clipboard.writeText(current.result);
        if (stateFor(sessionId) === current) {
          returnFocus(views.get(sessionId));
          closeWithNotice(sessionId, infoNotice('copied'));
        }
      } catch {
        if (stateFor(sessionId) === current) setState(sessionId, { manualCopy: true });
      }
    }

    async function analyze(sessionId) {
      if (interruptedBeforeAction(sessionId)) return;
      const current = stateFor(sessionId);
      if (!['idle', 'done'].includes(current.phase)) return;
      const view = views.get(sessionId);
      const range = snapshot(view);
      if (!range) return;
      range.actions = view.actions;
      if (!matches(view, range)) return;
      const { draft } = range;
      if (draft.trimStart().startsWith('/')) return closeWithNotice(sessionId, errorNotice('err_COMMAND'));
      if (Array.from(draft).length > 8000) return closeWithNotice(sessionId, errorNotice('err_TOO_LONG'));
      abortController(sessionId);
      const controller = new AbortController();
      controllers.set(sessionId, controller);
      const serial = nextSerial(sessionId);
      setState(sessionId, Object.assign(fresh(), { phase: 'analyzing', draft, range }));
      try {
        const res = await postJson({ sessionId, draft }, controller.signal);
        if (serial !== serials.get(sessionId) || interruptedBeforeAction(sessionId)) return;
        controllers.delete(sessionId);
        if (!matches(views.get(sessionId), range)) return cancelSession(sessionId);
        if (res.ok === true && res.kind === 'enough') {
          returnFocus(view);
          setState(sessionId, idleWithNotice({ tone: 'info', compact: true, key: 'enoughNotice' }));
          return;
        }
        if (res.ok === true && res.kind === 'questions') {
          const questions = normalizeQuestions(res.questions);
          if (questions !== null) {
            setState(sessionId, {
              phase: 'open', step: 0, draft, questions, answers: blankAnswers(questions),
              error: null, notice: null, backup: '', result: '',
            });
            return;
          }
          setState(sessionId, idleWithNotice(errorNotice(errorKey({ code: 'BAD_OUTPUT' }))));
          return;
        }
        setState(sessionId, idleWithNotice(errorNotice(errorKey(res))));
      } catch (error) {
        if (serial !== serials.get(sessionId) || controller.signal.aborted) return;
        controllers.delete(sessionId);
        setState(sessionId, idleWithNotice(errorNotice(errorKey({ code: 'NETWORK' }))));
      }
    }

    function cancelSession(sessionId) {
      abortController(sessionId);
      nextSerial(sessionId);
      setState(sessionId, fresh());
    }

    function closeWithNotice(sessionId, notice) {
      abortController(sessionId);
      nextSerial(sessionId);
      setState(sessionId, idleWithNotice(notice));
    }

    function selectOption(sessionId, questionIndex, optionIndex) {
      const current = stateFor(sessionId);
      if (current.phase !== 'open') return;
      const question = current.questions[questionIndex];
      const answer = current.answers[questionIndex];
      if (question === undefined || answer === undefined) return;
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= question.options.length) return;
      const answers = current.answers.slice();
      if (question.multiple) {
        const selected = new Set(answer.selected);
        if (selected.has(optionIndex)) selected.delete(optionIndex);
        else selected.add(optionIndex);
        answers[questionIndex] = { selected: Array.from(selected).sort((a, b) => a - b), other: answer.other };
      } else {
        answers[questionIndex] = { selected: [optionIndex], other: '' };
      }
      setState(sessionId, { answers, error: null });
    }

    function setOther(sessionId, questionIndex, value) {
      const current = stateFor(sessionId);
      if (current.phase !== 'open') return;
      const question = current.questions[questionIndex];
      const answer = current.answers[questionIndex];
      if (question === undefined || answer === undefined) return;
      let text = typeof value === 'string' ? value : '';
      if (Array.from(text).length > MAX_OTHER_CHARS) text = Array.from(text).slice(0, MAX_OTHER_CHARS).join('');
      const answers = current.answers.slice();
      const selected = !question.multiple && text.trim() !== '' ? [] : answer.selected;
      answers[questionIndex] = { selected, other: text };
      setState(sessionId, { answers, error: null });
    }

    function goBack(sessionId) {
      const current = stateFor(sessionId);
      if (current.phase !== 'open' || current.step <= 0) return;
      setState(sessionId, { step: current.step - 1, error: null });
    }

    async function submitAnswers(sessionId) {
      if (interruptedBeforeAction(sessionId)) return;
      const current = stateFor(sessionId);
      if (current.phase !== 'open' || current.questions.length === 0) return;
      const view = views.get(sessionId);
      if (!matches(view, current.range)) {
        closeWithNotice(sessionId, infoNotice('changedDuringQuestions'));
        return;
      }
      if (!hasAnyAnswer(current.answers)) return;
      const answers = current.questions.map((question, index) => {
        const answer = current.answers[index] ?? { selected: [], other: '' };
        const selected = question.multiple ? answer.selected.slice() : answer.selected.slice(0, 1);
        return {
          question: question.question,
          multiple: question.multiple,
          selected: selected.filter((optionIndex) => Number.isInteger(optionIndex) && optionIndex >= 0 && optionIndex < question.options.length).map((optionIndex) => question.options[optionIndex]),
          other: answer.other.trim(),
        };
      }).filter(hasContent);
      abortController(sessionId);
      const controller = new AbortController();
      controllers.set(sessionId, controller);
      const serial = nextSerial(sessionId);
      setState(sessionId, { phase: 'generating', error: null, notice: null });
      try {
        const res = await postJson({ sessionId, draft: current.draft, answers }, controller.signal);
        if (serial !== serials.get(sessionId) || interruptedBeforeAction(sessionId)) return;
        controllers.delete(sessionId);
        if (res.ok === true && res.kind === 'clear' && typeof res.text === 'string' && res.text.trim() !== '') {
          applyResult(sessionId, current.draft, res.text);
          return;
        }
        setState(sessionId, { phase: 'open', error: errorKey(res) });
      } catch (error) {
        if (serial !== serials.get(sessionId) || controller.signal.aborted) return;
        controllers.delete(sessionId);
        setState(sessionId, { phase: 'open', error: errorKey({ code: 'NETWORK' }) });
      }
    }

    function advance(sessionId) {
      const current = stateFor(sessionId);
      if (current.phase !== 'open') return;
      const last = current.questions.length - 1;
      if (current.step < last) {
        setState(sessionId, { step: current.step + 1, error: null });
        return;
      }
      if (!hasAnyAnswer(current.answers)) return;
      void submitAnswers(sessionId);
    }

    function revert(sessionId) {
      if (interruptedBeforeAction(sessionId)) return;
      const current = stateFor(sessionId);
      if (current.phase !== 'done') return;
      const view = views.get(sessionId);
      if (!matches(view, current.range)) return cancelSession(sessionId);
      if (replaceRequest(view.actions, current.range, current.backup)) {
        setState(sessionId, { notice: errorNotice('restoreFailed') });
        return;
      }
      dismiss(sessionId);
    }

    function readThemeVars(element) {
      if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return {};
      const styles = window.getComputedStyle(element);
      const vars = {};
      for (const name of THEME_VAR_NAMES) {
        const value = styles.getPropertyValue(name).trim();
        if (value !== '') vars[name] = value;
      }
      return vars;
    }

    function loadCreatePortal() {
      try {
        const module = require('react-dom');
        return typeof module?.createPortal === 'function' ? module.createPortal : null;
      } catch {
        return null;
      }
    }

    // Pure geometry: center the floating window on the button's center line
    // (clamped to the viewport); the arrow always points back at that center.
    function computeGeometry(rect, viewportWidth, viewportHeight) {
      const width = Math.min(POPOVER_WIDTH, Math.max(0, viewportWidth - 20));
      const gutter = Math.min(10, (viewportWidth - width) / 2);
      const center = rect.left + rect.width / 2;
      const left = Math.max(gutter, Math.min(center - width / 2, viewportWidth - width - gutter));
      const arrowLeft = Math.max(18, Math.min(width - 18, center - left));
      const bottom = Math.max(8, viewportHeight - rect.top + 12);
      const maxHeight = Math.max(0, viewportHeight - bottom - 10);
      return { left, bottom, width, arrowLeft, maxHeight };
    }

    const ICONS = {
      bubble: 'M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-5 3v-3H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z M7 9h.2M11 9h6M7 13h.2M11 13h4',
      close: 'M6 6l12 12M6 18 18 6',
      next: 'M4 12h16m-6-6 6 6-6 6',
      check: 'M5 12l4 4L19 6',
      pen: 'M15 5l4 4M4 20l4.5-1L21 6.5a1.6 1.6 0 0 0 0-2.2L19.7 3a1.6 1.6 0 0 0-2.2 0L5 15.5Z',
    };

    function icon(name) {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: ICONS[name] }));
    }

    function ClarifyButton(props) {
      const sessionId = props.sessionId;
      const input = props.useInput(state => state);
      const draft = input?.draft;
      const state = useStore(sessionId);
      const locale = React.useSyncExternalStore(subscribeLocale, localeSnapshot);
      const rootRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const view = { input, root: rootRef, panel: panelRef, actions: props.inputActions };
      views.set(sessionId, view);
      const [, refresh] = React.useState(0);
      React.useLayoutEffect(() => watchComposer(rootRef.current, sessionId, refresh), [sessionId]);
      const bodyRef = React.useRef(null);
      const inputRef = React.useRef(null);
      const [placement, setPlacement] = React.useState(null);

      const analyzing = state.phase === 'analyzing';
      const generating = state.phase === 'generating';
      const dialogOpen = analyzing || state.phase === 'open' || generating || state.phase === 'copy';
      const notice = state.notice;
      const needsOverlay = dialogOpen || notice !== null;

      // Browser-only placement: center the dialog on the button's center line,
      // keep it inside the viewport, and point the arrow at that center.
      React.useLayoutEffect(() => {
        if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
        if (!needsOverlay) {
          setPlacement(null);
          return undefined;
        }
        const update = () => {
          const element = rootRef.current;
          if (element === null || typeof element.getBoundingClientRect !== 'function') return;
          const rect = (element.querySelector('.dsh-clarify-btn') ?? element).getBoundingClientRect();
          const card = element.closest('[data-composer-card]');
          const top = window.innerWidth < 650 && card ? card.getBoundingClientRect().top : rect.top;
          const viewportWidth = window.innerWidth || 1024;
          const viewportHeight = window.innerHeight || 768;
          const geometry = computeGeometry({ left: rect.left, width: rect.width, top }, viewportWidth, viewportHeight);
          const vars = readThemeVars(element);
          const themeKey = JSON.stringify(vars);
          const next = Object.assign({ vars, themeKey }, geometry);
          setPlacement((previous) => (previous !== null
            && previous.left === next.left && previous.bottom === next.bottom
            && previous.width === next.width && previous.arrowLeft === next.arrowLeft
            && previous.maxHeight === next.maxHeight && previous.themeKey === next.themeKey ? previous : next));
        };
        update();
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
        const card = rootRef.current?.closest('[data-composer-card]');
        if (card) resize?.observe(card);
        const theme = window.matchMedia('(prefers-color-scheme: dark)');
        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source', 'style', 'class'] });
        theme.addEventListener('change', update);
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => {
          resize?.disconnect();
          observer.disconnect();
          theme.removeEventListener('change', update);
          window.removeEventListener('resize', update);
          window.removeEventListener('scroll', update, true);
        };
      }, [needsOverlay, state.phase, draft, locale]);

      // Native autofocus may scroll past the beginning of a long question.
      React.useLayoutEffect(() => {
        if (bodyRef.current) bodyRef.current.scrollTop = 0;
        const panel = panelRef.current;
        if (!panel || document.querySelector('[aria-modal="true"]') || !document.hasFocus()) return;
        const active = document.activeElement;
        if (active !== document.body && !rootRef.current?.contains(active) && !panel.contains(active)) return;
        const target = panel.querySelector('input:checked') ?? panel.querySelector('input, .dsh-clarify-primary')
          ?? panel.querySelector('button');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
      }, [state.phase, state.step, placement !== null]);

      // Chromium sizes the field by its contents. Older WebViews need a measured height.
      const otherText = state.answers[state.step]?.other;
      React.useLayoutEffect(() => {
        const field = inputRef.current;
        if (!field) return;
        if (!window.CSS?.supports?.('field-sizing', 'content')) {
          field.style.height = 'auto';
          field.style.height = field.scrollHeight + 'px';
        }
        if (document.activeElement === field) field.scrollIntoView({ block: 'nearest' });
      }, [placement, state.phase, state.step, otherText, locale]);

      // Closing on unmount (session switch) aborts any in-flight request and
      // never leaves a stale busy state behind.
      React.useLayoutEffect(() => {
        views.set(sessionId, view);
        return () => {
          cancelSession(sessionId);
          views.delete(sessionId);
          states.delete(sessionId);
        };
      }, [sessionId]);

      // Escape cancels the dialog or analysis without changing the draft.
      React.useEffect(() => {
        if (!dialogOpen || typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
              !Array.from(document.querySelectorAll('[aria-modal="true"],[role="menu"],[role="listbox"]'))
                .some(layer => layer.getClientRects().length)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat) dismiss(sessionId);
          }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [sessionId, dialogOpen]);

      // Non-success toasts (enough / changed / error) dismiss themselves.
      React.useEffect(() => {
        if (notice === null || notice === undefined) return undefined;
        const delay = notice.compact === true ? MINI_NOTICE_MS : notice.tone === 'error' ? ERROR_NOTICE_MS : NOTICE_MS;
        const timer = setTimeout(() => {
          if (stateFor(sessionId).notice === notice) setState(sessionId, { notice: null });
        }, delay);
        return () => clearTimeout(timer);
      }, [sessionId, notice]);

      // Any edit to the draft invalidates the current analysis or Q&A at once.
      const staleDraft = (dialogOpen || state.phase === 'done') && !matches(view, state.range);
      React.useLayoutEffect(() => {
        if (!staleDraft || stateFor(sessionId) !== state) return;
        if (state.phase === 'done' || state.phase === 'copy') return cancelSession(sessionId);
        closeWithNotice(sessionId, infoNotice(analyzing ? 'changedWhileAnalyzing' : 'changedDuringQuestions'));
      }, [sessionId, staleDraft, state]);

      const empty = !snapshot(view);
      const showRevert = state.phase === 'done' && !staleDraft;
      const disabled = dialogOpen || empty;
      const label = t('button');
      const title = analyzing
        ? t('analyzingTitle')
        : generating
          ? t('annGenerating')
          : dialogOpen
            ? t('popoverTitle')
            : input?.phase === 'claimed'
              ? t('err_COMMAND')
              : empty
              ? t('needDraft')
              : t('buttonTitle');
      const position = { n: state.step + 1, total: state.questions.length };
      const liveText = analyzing
        ? t('annAnalyzing')
        : state.phase === 'open'
          ? [t('annQuestion', position), state.questions[state.step].question, state.questions[state.step].multiple && t('multiple')].filter(Boolean).join(' ')
          : generating
            ? t('annGenerating')
            : '';

      const overlayBaseStyle = placement === null ? undefined : Object.assign({}, placement.vars, {
        left: placement.left,
        bottom: placement.bottom,
        width: placement.width,
        '--dsh-clarify-origin-x': String(placement.arrowLeft) + 'px',
      });
      const overlayStyle = placement === null ? undefined
        : Object.assign({}, overlayBaseStyle, { maxHeight: placement.maxHeight });
      const miniStyle = placement === null ? undefined : Object.assign({}, placement.vars, {
        left: placement.left + placement.arrowLeft,
        bottom: placement.bottom,
        transform: 'translateX(-50%)',
      });
      const arrowStyle = placement === null ? undefined : { left: placement.arrowLeft - 1 };
      let overlayNode = null;

      const closeButton = dialogOpen ? h('button', {
        type: 'button',
        className: 'dsh-clarify-x',
        'aria-label': t('close'),
        title: t('close'),
        onClick: () => dismiss(sessionId),
      }, icon('close')) : null;

      if (analyzing || generating) {
        overlayNode = h('div', {
          className: 'dsh-clarify-popover', ref: panelRef,
          role: 'dialog',
          'aria-modal': 'false',
          'aria-label': t('popoverTitle'),
          'data-phase': state.phase,
          style: overlayStyle,
        },
        h('span', { className: 'dsh-clarify-arrow', 'aria-hidden': 'true', style: arrowStyle }),
        h('div', { className: 'dsh-clarify-busy' },
          h('span', { className: 'dsh-clarify-spin', 'aria-hidden': 'true' }),
          h('span', { className: 'dsh-clarify-busy-text' }, analyzing ? t('analyzingMessage') : t('annGenerating')),
          closeButton));
      } else if (state.phase === 'copy') {
        overlayNode = h('div', {
          className: 'dsh-clarify-popover', ref: panelRef, role: 'dialog',
          'aria-label': t('copy'), 'data-phase': 'copy', style: overlayStyle,
        },
        h('span', { className: 'dsh-clarify-arrow', 'aria-hidden': true, style: arrowStyle }),
        h('div', { className: 'dsh-clarify-pop-body' },
          h('div', { className: 'dsh-clarify-pop-head' },
            h('span', { role: 'alert', className: 'dsh-clarify-qhead' }, t(state.error)), closeButton),
          state.manualCopy ? h('textarea', { readOnly: true, dir: 'auto', value: state.result,
            'aria-label': t('copyFailed'), onFocus: event => event.target.select() }) : null),
        h('div', { className: 'dsh-clarify-pop-foot' },
          state.manualCopy ? h('span', { role: 'alert' }, t('copyFailed')) : null,
          h('button', { type: 'button', className: 'dsh-clarify-primary',
            onClick: () => copySuggestion(sessionId) }, t('copy'))));
      } else if (state.phase === 'open') {
        const question = state.questions[state.step];
        const answer = state.answers[state.step] ?? { selected: [], other: '' };
        const isLast = state.step === state.questions.length - 1;
        const anyAnswer = hasAnyAnswer(state.answers);
        const primaryLabel = state.error !== null ? t('retry') : isLast ? t('done') : t('next');
        const primaryDisabled = isLast && !anyAnswer;
        const primaryTitle = primaryDisabled ? t('needOneAnswer') : undefined;
        overlayNode = h('div', {
          className: 'dsh-clarify-popover', ref: panelRef,
          role: 'dialog',
          'aria-modal': 'false',
          'aria-label': t('popoverTitle'),
          'data-phase': state.phase,
          style: overlayStyle,
        },
        h('span', { className: 'dsh-clarify-arrow', 'aria-hidden': 'true', style: arrowStyle }),
        h('div', { className: 'dsh-clarify-pop-body', key: 'body-' + String(state.step), ref: bodyRef },
          h('div', { className: 'dsh-clarify-pop-head' },
            h('div', { className: 'dsh-clarify-qhead' },
              h('span', { className: 'dsh-clarify-qtext', dir: 'auto' }, question.question),
              question.multiple ? h('span', { className: 'dsh-clarify-multi' }, t('multiple')) : null),
            h('span', { className: 'dsh-clarify-progress' }, t('progress', position)),
            closeButton),
          h('div', { className: 'dsh-clarify-options' },
            question.options.map((option, optionIndex) => {
              const checked = answer.selected.includes(optionIndex);
              return h('label', {
                key: String(state.step) + '-' + String(optionIndex),
                className: 'dsh-clarify-option' + (checked ? ' is-selected' : ''),
              },
              h('input', {
                type: question.multiple ? 'checkbox' : 'radio',
                className: 'dsh-clarify-choice',
                name: 'dsh-clarify-' + String(sessionId) + '-' + String(state.step),
                value: String(optionIndex),
                checked,
                onChange: () => selectOption(sessionId, state.step, optionIndex),
              }),
              h('span', { className: 'dsh-clarify-option-text', dir: 'auto' }, option));
            })),
          h('label', { className: 'dsh-clarify-other-row' },
            icon('pen'),
            h('textarea', {
              ref: inputRef,
              dir: 'auto',
              rows: 1,
              className: 'dsh-clarify-input',
              value: answer.other,
              placeholder: t(question.multiple ? 'extraPlaceholder' : 'otherPlaceholder'),
              'aria-label': t('otherAria', position),
              maxLength: MAX_OTHER_CHARS,
              autoComplete: 'off',
              onChange: (event) => setOther(sessionId, state.step, event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                const composing = event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229;
                if (composing || event.key === 'Enter') event.stopPropagation?.();
                if (!composing && event.key === 'Enter') event.preventDefault();
              },
            }))),
        state.error !== null
          ? h('div', { className: 'dsh-clarify-error', role: 'alert' }, t(state.error))
          : null,
        h('div', { className: 'dsh-clarify-pop-foot' },
          h('button', {
            type: 'button',
            className: 'dsh-clarify-cancel',
            onClick: () => dismiss(sessionId),
          }, t('cancel')),
          h('span', { className: 'dsh-clarify-pop-grow' }),
          state.step > 0
            ? h('button', {
                type: 'button',
                className: 'dsh-clarify-back',
                onClick: () => goBack(sessionId),
              }, t('back'))
            : null,
          h('button', {
            type: 'button',
            className: 'dsh-clarify-primary',
            disabled: primaryDisabled,
            title: primaryTitle,
            onClick: () => advance(sessionId),
          }, primaryLabel, state.error !== null ? null : icon(isLast ? 'check' : 'next'))));
      } else if (notice !== null && notice !== undefined) {
        if (notice.compact === true) {
          overlayNode = h('div', { className: 'dsh-clarify-mini-wrap', style: miniStyle },
            h('div', { className: 'dsh-clarify-mini', role: 'status', 'aria-live': 'polite' },
              h('span', { className: 'dsh-clarify-arrow', 'aria-hidden': 'true' }),
              t(notice.key)));
        } else {
          overlayNode = h('div', {
            className: 'dsh-clarify-toast',
            role: notice.tone === 'error' ? 'alert' : 'status',
            'aria-live': 'polite',
            'data-tone': notice.tone,
            style: overlayBaseStyle,
          }, t(notice.key));
        }
      }

      const isBrowser = typeof document !== 'undefined' && typeof window !== 'undefined';
      let overlay = null;
      if (overlayNode !== null) {
        if (!isBrowser) overlay = overlayNode;
        else if (placement !== null) {
          const createPortal = loadCreatePortal();
          if (createPortal !== null) overlay = createPortal(overlayNode, document.body);
        }
      }

      return h(React.Fragment, null,
        h('span', { className: 'dsh-clarify-actions', ref: rootRef },
          showRevert ? h('button', {
            type: 'button',
            className: 'dsh-clarify-link',
            title: t('revertTitle'),
            onClick: () => revert(sessionId),
          }, t('revert')) : null,
          h('button', {
            type: 'button',
            className: 'dsh-clarify-btn',
            disabled,
            'aria-haspopup': 'dialog',
            'aria-expanded': dialogOpen ? 'true' : undefined,
            'aria-busy': analyzing || generating || undefined,
            title,
            onClick: () => {
              if (!dialogOpen && !empty) void analyze(sessionId);
            },
          }, icon('bubble'), label),
          h('span', { className: 'dsh-clarify-sr', role: 'status', 'aria-live': 'polite' }, liveText)),
        overlay);
    }

    const CSS = `
/* Settings owns the keyboard and the foreground until it closes. Keep this dialog mounted. */
body:has([aria-modal="true"][data-shortcut-modal="settings"]) :is(.dsh-clarify-popover,.dsh-clarify-mini-wrap,.dsh-clarify-toast){visibility:hidden;pointer-events:none;}
.dsh-clarify-actions{display:inline-flex;align-items:center;gap:2px;}
.dsh-clarify-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}
.dsh-clarify-btn,.dsh-clarify-link,.dsh-clarify-primary,.dsh-clarify-back,.dsh-clarify-cancel,.dsh-clarify-x{font:inherit;cursor:pointer;border:0;background:transparent;}
.dsh-clarify-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:8px;color:var(--dsw-alias-label-secondary,#a3a3a3);font-size:12px;line-height:1;white-space:nowrap;transition:background-color .12s ease,color .12s ease;}
.dsh-clarify-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#303033));color:var(--dsw-alias-label-primary,#f2f2f2);}
.dsh-clarify-btn:focus-visible,.dsh-clarify-link:focus-visible,.dsh-clarify-primary:focus-visible,.dsh-clarify-back:focus-visible,.dsh-clarify-cancel:focus-visible,.dsh-clarify-x:focus-visible,.dsh-clarify-option:has(.dsh-clarify-choice:focus-visible){outline:2px solid var(--dsw-alias-button-info-fill,var(--dsw-alias-brand-primary,#6b9bff));outline-offset:2px;}
.dsh-clarify-btn:disabled{opacity:.42;cursor:default;}
.dsh-clarify-btn[aria-expanded="true"]{opacity:1;color:var(--dsw-alias-button-info-fill,var(--dsw-alias-brand-primary,#6b9bff));background:color-mix(in srgb,currentColor 10%,transparent);}
.dsh-clarify-actions svg,.dsh-clarify-popover svg{display:block;flex:none;}
.dsh-clarify-link{height:26px;padding:0 7px;border-radius:7px;color:var(--dsw-alias-label-secondary,#a3a3a3);font-size:12px;white-space:nowrap;}
.dsh-clarify-link:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#303033));color:var(--dsw-alias-label-primary,#f2f2f2);}
.dsh-clarify-spin{width:11px;height:11px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dsh-clarify-rotate .8s linear infinite;flex:none;}
@keyframes dsh-clarify-rotate{to{transform:rotate(360deg)}}
.dsh-clarify-popover,.dsh-clarify-toast{position:fixed;z-index:2000;box-sizing:border-box;max-width:100vw;background-color:var(--dsw-alias-bg-layer-1,#232324);color:var(--dsw-alias-label-primary,#f2f2f2);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));box-shadow:var(--dsw-elevation-panel,var(--dsw-shadow-lv3,0 12px 32px rgba(0,0,0,.32)));}
.dsh-clarify-popover{height:auto;display:flex;flex-direction:column;border-radius:13px;font-size:13px;line-height:1.5;overflow:visible;overflow-wrap:anywhere;word-break:break-word;transform-origin:var(--dsh-clarify-origin-x,50%) 100%;animation:dsh-clarify-pop-in .16s cubic-bezier(.2,.8,.2,1) both;--clarify-accent:var(--dsw-alias-button-info-fill,var(--dsw-alias-brand-primary,#6b9bff));--clarify-muted:var(--dsw-alias-label-secondary,#a3a3a3);--clarify-divider:var(--dsw-alias-border-l1,rgba(255,255,255,.10));}
.dsh-clarify-popover *{box-sizing:border-box;}
@keyframes dsh-clarify-pop-in{from{opacity:0;transform:translateY(6px) scale(.965);}to{opacity:1;transform:none;}}
.dsh-clarify-arrow{position:absolute;bottom:-6px;margin-left:-6px;width:12px;height:12px;border-radius:2px;background-color:var(--dsw-alias-bg-layer-1,#232324);border-right:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));transform:rotate(45deg);pointer-events:none;}
.dsh-clarify-pop-body{min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;padding:8px 8px 0;}
.dsh-clarify-pop-head{display:flex;align-items:flex-start;gap:5px;padding:0 0 4px 6px;}
.dsh-clarify-qhead{flex:1;min-width:0;font-size:15px;font-weight:600;line-height:24px;margin:1px 0;}
.dsh-clarify-qtext{white-space:normal;overflow-wrap:anywhere;word-break:break-word;}
.dsh-clarify-multi{display:inline-block;max-width:100%;white-space:normal;font-size:12px;font-weight:400;vertical-align:1px;color:var(--clarify-accent);margin-left:6px;}
.dsh-clarify-progress{flex:none;font-size:12px;line-height:26px;color:var(--clarify-muted);font-variant-numeric:tabular-nums;white-space:nowrap;}
.dsh-clarify-pop-grow{flex:1;min-width:0;}
.dsh-clarify-x{flex:none;display:inline-grid;place-items:center;width:26px;height:26px;padding:0;border-radius:7px;color:var(--clarify-muted);}
.dsh-clarify-x:hover,.dsh-clarify-cancel:hover,.dsh-clarify-back:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#303033));}
.dsh-clarify-busy{display:flex;align-items:center;gap:11px;padding:19px;overflow-y:auto;color:var(--clarify-accent);}
.dsh-clarify-busy .dsh-clarify-spin{width:16px;height:16px;border-width:2px;}
.dsh-clarify-busy-text{flex:1;min-width:0;font-size:14px;color:var(--dsw-alias-label-primary,#f2f2f2);}
.dsh-clarify-options{display:grid;grid-template-columns:minmax(0,1fr);}
.dsh-clarify-option{display:flex;align-items:flex-start;gap:8px;min-height:30px;padding:4.5px 7px;border-radius:7px;cursor:pointer;font-size:13px;line-height:21px;transition:background-color .12s ease,color .12s ease;}
.dsh-clarify-option:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#303033));}
.dsh-clarify-option.is-selected{background:color-mix(in srgb,var(--clarify-accent) 12%,transparent);color:var(--clarify-accent);font-weight:500;}
.dsh-clarify-choice{appearance:none;flex:none;display:grid;place-items:center;width:14px;height:14px;padding:0;margin:3.5px 0 0;border:1px solid color-mix(in srgb,var(--clarify-muted) 55%,transparent);border-radius:50%;background:transparent;cursor:pointer;}
.dsh-clarify-choice[type=checkbox]{border-radius:4px;}
.dsh-clarify-choice:checked{background:var(--clarify-accent);border-color:var(--clarify-accent);}
.dsh-clarify-choice:checked::after{content:"";width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);}
.dsh-clarify-choice[type=checkbox]:checked::after{width:7px;height:4px;border:solid var(--dsw-alias-label-primary-foreground,#fff);border-width:0 0 1.7px 1.7px;border-radius:0;background:none;transform:translateY(-1px) rotate(-45deg);}
@media(forced-colors:active){.dsh-clarify-choice{appearance:auto;}.dsh-clarify-choice:checked::after{display:none;}}
.dsh-clarify-option-text{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word;}
.dsh-clarify-other-row{display:flex;align-items:flex-start;gap:8px;margin:3px 5px 0;padding:6px 2px;min-height:34px;cursor:text;border-top:1px solid var(--clarify-divider);color:var(--clarify-muted);}
.dsh-clarify-other-row svg{margin-top:3px;}
.dsh-clarify-other-row:focus-within{color:var(--clarify-accent);box-shadow:inset 0 -1px var(--clarify-accent);}
.dsh-clarify-input{display:block;flex:1;min-width:0;field-sizing:content;height:auto;min-height:21px;margin:0;padding:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary,#f2f2f2);font:inherit;font-size:13px;line-height:21px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;resize:none;overflow:hidden;}
.dsh-clarify-input::placeholder{color:var(--clarify-muted);}
.dsh-clarify-error{flex:none;margin:0 10px 6px;padding:7px 9px;max-height:112px;overflow-y:auto;border-radius:8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary,#ff6b6b);background:var(--dsw-alias-bg-layer-2,#303033);white-space:normal;overflow-wrap:anywhere;word-break:break-word;}
.dsh-clarify-pop-foot{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding:6px 10px;border-top:1px solid var(--clarify-divider);}
.dsh-clarify-pop-foot button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:0 7px;border-radius:8px;font-size:12px;line-height:1.25;white-space:normal;max-width:100%;}
.dsh-clarify-cancel{margin-left:-5px;color:var(--clarify-muted);}
.dsh-clarify-primary{font-weight:500;background:var(--clarify-accent);color:var(--dsw-alias-label-primary-foreground,#fff);}
.dsh-clarify-primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,var(--clarify-accent));}
.dsh-clarify-primary:disabled{opacity:.45;cursor:default;}
.dsh-clarify-mini-wrap{position:fixed;z-index:2000;box-sizing:border-box;display:flex;justify-content:center;pointer-events:none;}
.dsh-clarify-mini{position:relative;display:inline-block;padding:6px 12px;border-radius:10px;font-size:12px;line-height:1.4;white-space:nowrap;background-color:var(--dsw-alias-bg-layer-1,#232324);color:var(--dsw-alias-label-primary,#f2f2f2);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));box-shadow:var(--dsw-elevation-panel,var(--dsw-shadow-lv3,0 12px 32px rgba(0,0,0,.32)));animation:dsh-clarify-pop-in .16s cubic-bezier(.2,.8,.2,1) both;}
.dsh-clarify-mini .dsh-clarify-arrow{left:50%;margin-left:0;transform:translateX(-50%) rotate(45deg);}
.dsh-clarify-toast{padding:10px 13px;border-radius:12px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#a3a3a3);white-space:normal;overflow-wrap:anywhere;word-break:break-word;animation:dsh-clarify-pop-in .16s cubic-bezier(.2,.8,.2,1) both;}
.dsh-clarify-toast[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#ff6b6b);}
@media (prefers-reduced-motion:reduce){.dsh-clarify-spin{animation:none;}.dsh-clarify-popover,.dsh-clarify-toast,.dsh-clarify-mini{animation:none;}.dsh-clarify-option{transition:none;}}
`;

    function registerEntry(ctx, name, id, order, render) {
      ctx.effect(() => {
        try {
          return ctx.slots.inject(name, () => ctx.slots.register({
            name,
            id,
            order,
            locale: NS,
            inject: (sessionId) => ({ sessionId }),
          }, render));
        } catch (error) {
          console.error('[dsh-clarify-together] ' + id + ' registration failed', error);
          return () => {};
        }
      }, 'dsh-clarify-together: ' + id);
    }

    return {
      inject: ['slots', 'locale'],
      __test: { computeGeometry, readDraft, returnFocus },
      apply(ctx) {
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          document.querySelectorAll('style[data-plugin="' + STYLE_ATTR + '"]').forEach((node) => node.remove());
          const style = document.createElement('style');
          style.dataset.plugin = STYLE_ATTR;
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'dsh-clarify-together: styles');

        if (ctx.locale !== undefined) {
          ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-clarify-together: locale');
          try {
            const translate = ctx.locale.bind(NS);
            t = (key, params) => {
              const value = translate(key, params);
              return value && value !== key ? value : fallback(key, params);
            };
            if (ctx.locale.subscribe && ctx.locale.getSnapshot) {
              subscribeLocale = (onChange) => ctx.locale.subscribe(onChange);
              localeSnapshot = () => ctx.locale.getSnapshot().active;
            }
          } catch (error) {
            console.error('[dsh-clarify-together] locale bind failed; using built-in English copy', error);
          }
        }
        if (ctx.slots === undefined) {
          console.error('[dsh-clarify-together] no slots service; composer entries not registered');
          return;
        }
        registerEntry(ctx, 'conversation.input.right', 'dsh-clarify-together-button', 41,
          (props) => h(ClarifyButton, props));
      },
    };
  },
});
