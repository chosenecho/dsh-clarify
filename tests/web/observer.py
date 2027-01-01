"""Exercise the real browser's MutationObserver with the checked-out watcher.

Run with Python 3.12, Playwright and preinstalled Chromium. Uses no DSH service,
network or real drafts. See docs/testing.md for the separate Web round-trip.
"""
from pathlib import Path

from playwright.sync_api import sync_playwright


# Each input changes the DOM in one JavaScript task, before observer delivery.
TAKEOVER = {
    "busy leaf": "slot.append(leaf); leaf.remove()",
    "busy subtree": "box.append(leaf); slot.append(box); box.remove()",
    "whole slot": "slot.remove(); slot.append(leaf); card.append(slot); slot.remove()",
    "slot wrapper": "slot.remove(); box.append(slot); slot.append(leaf); card.append(box); box.remove()",
    "cleared": "slot.append(leaf); leaf.ariaBusy='false'; leaf.remove()",
    "cleared after removal": "slot.append(leaf); leaf.remove(); leaf.ariaBusy='false'",
    "toggle": "leaf.ariaBusy='false'; slot.append(leaf); leaf.ariaBusy='true'; leaf.ariaBusy='false'; leaf.remove()",
    "unmount nested": "slot.append(box); box.append(leaf); leaf.remove(); box.remove()",
    "teardown subtree": "slot.append(box); box.append(leaf); box.remove(); leaf.remove()",
    "teardown slot": "slot.append(box); box.append(leaf); slot.remove(); box.remove(); leaf.remove()",
    "narrow": "outer.hidden=true; outer.hidden=false",
    "prebusy then clears moved": "slot.append(leaf); root.append(leaf); leaf.ariaBusy='false'",
    "slot temporarily assigned": "box.append(leaf); card.append(box); box.dataset.slot=slot.dataset.slot; delete box.dataset.slot",
    "slot reassigned": "slot.append(leaf); slot.dataset.slot='other'",
}
UNRELATED = {
    "busy button": "root.ariaBusy='true'; root.ariaBusy='false'",
    "moved before busy": "leaf.ariaBusy='false'; slot.append(leaf); root.append(leaf); leaf.ariaBusy='true'",
    "moved subtree before busy": "leaf.ariaBusy='false'; box.append(leaf); slot.append(box); root.append(box); leaf.ariaBusy='true'",
    "late assignment": "box.append(leaf); card.append(box); leaf.ariaBusy='false'; box.dataset.slot=slot.dataset.slot; delete box.dataset.slot",
    "ordinary toolbar": "root.append(leaf); leaf.remove()",
    "idle area": "leaf.ariaBusy='false'; slot.append(leaf); leaf.remove()",
    "unrelated text": "box.textContent='draft'; slot.append(box); box.remove()",
}

SCENARIO = """async () => {
  const element = tag => document.createElement(tag);
  const card = element('div'), slot = element('div'), box = element('p');
  const outer = element('div'), root = element('button'), leaf = element('span');
  card.dataset.composerCard = '';
  slot.dataset.slot = 'conversation.input.activity';
  card.append(outer, slot);
  outer.append(root);
  leaf.ariaBusy = 'true';
  document.body.append(card);
  const views = new Map([['A', {root: {current: root}}]]);
  let canceled = 0;
  function cancelSession(id) {
    if (id !== 'A') throw Error('wrong card');
    canceled++;
  }
  __WATCHER__
  const cleanup = watchComposer(root, 'A', () => {});
  try {
    __CHANGES__
    const blocked = __CHECK__;
    await Promise.resolve();
    return [canceled, blocked];
  } finally {
    cleanup();
    card.remove();
  }
}"""


def main():
    source = (Path(__file__).resolve().parents[2] / "src/client.js").read_text("utf-8")
    start, end = "    const ACTIVITY_SLOT = ", "    function snapshot(view)"
    if source.count(start) != 1 or source.count(end) != 1:
        raise ValueError("check watcher boundaries")
    watcher = source[source.index(start):source.index(end)]
    scenario = SCENARIO.replace("__WATCHER__", watcher)
    args = ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"]
    total = 0
    with sync_playwright() as pw, pw.chromium.launch(args=args) as browser:
        page = browser.new_page(offline=True, service_workers="block")
        for cases, cancel in ((TAKEOVER, True), (UNRELATED, False)):
            for name, changes in cases.items():
                for sync in (False, True):
                    check = "interruptedBeforeAction('A')" if sync else "false"
                    js = scenario.replace("__CHANGES__", changes).replace("__CHECK__", check)
                    count, blocked = page.evaluate(js)
                    if count != int(cancel) or blocked is not (cancel and sync):
                        raise AssertionError((name, sync, count, blocked))
                    total += 1
        print("Chromium", browser.version, "observer checks", total)


if __name__ == "__main__":
    main()
