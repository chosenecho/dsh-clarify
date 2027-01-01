"""一起说清 L3，宽窗输入卡的短暂接管。

限 DSH Web 0.4.0-rc.2、PATH 中的 Node 24、Python Playwright、psutil 和预装 Chromium。
DSH_MODULES 指向官方 node_modules，CLARIFY_LAB_DIR 指向已有的独立实验目录。
从本仓运行 python -B tests/web/ownership.py [--original]。仅在新临时 profile 中
加载本地包，使用合成工作区、会话、草稿和问答，不调用模型。见 docs/testing.md
的产品体验验证及 docs/architecture.md 的编辑范围与写回。

先用原生输入框完成问答、更新和一次恢复，再在等待整理及出现恢复入口后，
分别同批挂卸忙碌节点和带忙碌后代的容器。接管须中止请求、拒绝迟到写回、
清除旧恢复且未观察到 /prompt 发送请求。--original 只将临时客户端换成 79633ad 的 client.js，
须观察到旧版误写和旧恢复仍可改稿才能确认负例。宿主或交互失败均不算复现。
"""

import argparse, json, os, re, shutil, signal, subprocess, tempfile, threading, time, traceback
from concurrent.futures import Future
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import psutil
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
NAME = "dsh-clarify-together"
VERSION = "0.4.0-rc.2"
BASE = "79633ad0612da3fed612ce443ce27552cdb6c2a1"
DRAFT, REVISED = "Plan a trip", "Plan a trip by train"


def check(ok, reason):
    if not ok:
        raise SystemExit(reason)


def environment(tmp):
    keep = ("PATH", "SystemRoot", "SystemDrive", "WINDIR", "COMSPEC", "PATHEXT", "PLAYWRIGHT_BROWSERS_PATH")
    env = {key: os.environ[key] for key in keep if key in os.environ}
    if os.name == "nt" and "PLAYWRIGHT_BROWSERS_PATH" not in env:
        env["PLAYWRIGHT_BROWSERS_PATH"] = str(Path(os.environ["LOCALAPPDATA"]) / "ms-playwright")
    for key in ("HOME", "APPDATA", "LOCALAPPDATA", "DSH_HOME", "TEMP"):
        folder = tmp / ("local" if key == "LOCALAPPDATA" else key)
        folder.mkdir()
        env[key] = str(folder)
    env.update(USERPROFILE=env["HOME"], TMP=env["TEMP"], TMPDIR=env["TEMP"], DSH_TELEMETRY_DISABLED="1",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    return env


def prepare(tmp, original):
    profile = tmp / "DSH_HOME/profiles/ownership"
    package = profile / "node_modules" / NAME
    package.mkdir(parents=True)
    (package / "locale").mkdir()
    for filename in ("package.json", "index.js", "icon.svg", "task.json", "cordis.patch.yml", "locale/*.json"):
        for src in ROOT.glob(filename):
            shutil.copyfile(src, package / src.relative_to(ROOT))
    meta = json.loads((package / "package.json").read_text("utf-8"))
    check(meta["name"] == NAME and meta["engines"]["dsh"] == VERSION, "unexpected plugin")
    bundles = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", NAME]
    manifest = {"name": "dsh-profile-ownership", "private": True, "dependencies": {NAME: meta["version"]},
                "dsh": {"profile": {"bundles": bundles}}}
    (profile / "package.json").write_text(json.dumps(manifest), "utf-8")
    # A fresh Web profile otherwise asks the OS for the user's actual Documents directory.
    (profile / "cordis.patch.yml").write_text(json.dumps([
        {"id": "workspace-controller", "config": {"documentsDirectory": str(tmp / "HOME")}},
        {"id": "ui-settings-general", "config": {"welcomeNoticeVersion": "2026-09-28.1"}},
        {"id": "working-directory", "config": {"defaultDirectory": str(tmp / "work")}}
    ]), "utf-8")
    client = (subprocess.check_output(["git", "show", BASE + ":client.js"], cwd=ROOT, stderr=subprocess.DEVNULL,
                                      encoding="utf-8", timeout=15) if original else (ROOT / "client.js").read_text("utf-8"))
    anchor, inject = "apply(ctx) {", "inject: ['slots', 'locale']"
    check(client.count(anchor) == client.count(inject) == 1, "unexpected client entry")
    client = client.replace(inject, "inject: ['slots', 'locale', 'workspaces', 'sessions', 'uiWorkspace']")
    (package / "client.js").write_text(client.replace(anchor, anchor + """
        window.ownershipReady = () => ctx.workspaces.list.getSnapshot().phase === 'ready' &&
                                      ctx.sessions.list.getSnapshot().phase === 'ready';
        window.openOwnership = async path => {
          const {workspaceId} = await ctx.workspaces.create({path});
          const id = await ctx.sessions.create({workspaceId});
          window.lab.id = id;
          ctx.uiWorkspace.openSession(id);
        };
    """), "utf-8")
    (tmp / "offline.cjs").write_text("""
        if (process.versions.node.split('.')[0] !== '24') throw Error('Node 24 required');
        // The Web host only accepts incoming connections. No outbound model or telemetry traffic.
        const deny = () => { throw Error('offline'); };
        require('node:net').Socket.prototype.connect = require('node:dgram').Socket.prototype.send = deny;
    """, "utf-8")


@contextmanager
def host(tmp, cli):
    cmd = ["node", "--require", str(tmp / "offline.cjs"), str(cli / "lib/bin.js"),
           "--profile", "ownership", "--no-open", "--host", "127.0.0.1", "--port", "0"]
    ready = Future()
    env = dict(os.environ, NODE_OPTIONS='--require="' + (tmp / "offline.cjs").as_posix() + '"',
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1")
    with subprocess.Popen(cmd, env=env, cwd=tmp, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, start_new_session=os.name != "nt") as proc:
        def drain():
            for line in proc.stdout:
                match = re.search(rb"dsh web: (http://127\.0\.0\.1:\d+/\?token=[\w.%-]+)", line)
                if match and not ready.done():
                    ready.set_result(match[1].decode("ascii"))
            if not ready.done():
                ready.set_exception(RuntimeError("Web startup failed"))

        reader = threading.Thread(target=drain, daemon=True)
        try:
            reader.start()
            yield ready.result(timeout=60)
        finally:
            # Windows may still have a native addon mapped after the parent exits.
            children = []
            try:
                if proc.poll() is None:
                    try:
                        children = psutil.Process(proc.pid).children(recursive=True)
                    except psutil.NoSuchProcess:
                        pass
                    if os.name == "nt":
                        subprocess.run(["taskkill.exe", "/T", "/F", "/PID", str(proc.pid)], timeout=10,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    else:
                        os.killpg(proc.pid, signal.SIGKILL)
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=10)
                if children:
                    _, alive = psutil.wait_procs(children, timeout=8)
                    check(not alive, "a test child has not exited")
                reader.join(timeout=3)
                check(not reader.is_alive(), "host output did not close")


MOCK = """
([draft, revised]) => {
  const lab = window.lab = {calls: '', read: 0};
  const real = window.fetch.bind(window);
  const question = {question: 'Travel how?', options: ['Train', 'Bus'], multiple: false};
  window.fetch = async (url, init) => {
    if (url !== '/dsh-clarify-together/api/clarify') return real(url, init);
    const body = JSON.parse(init.body);
    if (!lab.id || body.sessionId !== lab.id || body.draft !== draft || init.method !== 'POST')
      throw Error('wrong session or draft');
    lab.calls += body.answers ? 'A' : 'Q';
    if (!body.answers) return Response.json({ok: true, kind: 'questions', questions: [question]});
    const [answer] = body.answers;
    if (body.answers.length !== 1 || answer.question !== question.question ||
        JSON.stringify(answer.selected) !== '["Train"]' || init.signal.aborted) throw Error('bad answer');
    lab.signal = init.signal;
    // Deliver even after abort, so cancellation alone cannot hide a stale write.
    await new Promise(resolve => { lab.release = resolve; });
    lab.release = null;
    return {json: async () => { lab.read++; return {ok: true, kind: 'clear', text: revised, changed: true}; }};
  };
}
"""

PULSE = """(slot, nested) => {
  const busy = document.createElement('span');
  busy.setAttribute('aria-busy', 'true');
  const node = nested ? document.createElement('div') : busy;
  if (nested) node.append(busy);
  slot.append(node);
  node.remove();
}"""


def exercise(page, original, workspace):
    sessions = set()
    panel = page.locator(".dsh-clarify-popover")
    cases = [("normal", False)] + [(stage, nested) for nested in (False, True) for stage in ("pending", "restore")]
    for i, (stage, nested) in enumerate(cases, 1):
        print("case", stage, "subtree" if nested else "node", flush=True)
        page.evaluate("path => { lab.open = undefined; openOwnership(path).then(() => lab.open = true, () => lab.open = false) }", str(workspace))
        page.wait_for_function("() => lab.open !== undefined")
        check(page.evaluate("lab.open"), "session creation failed")
        session = page.evaluate("CSS.escape(lab.id)")
        check(session and session not in sessions, "session reused")
        sessions.add(session)
        card = page.locator(f'[data-composer-card][data-composer-session="{session}"]:visible')
        editor = card.locator('[data-composer-input][contenteditable="true"]')
        activity = card.locator('[data-slot="conversation.input.activity"]')
        restore = card.locator(".dsh-clarify-link")
        editor.click()
        expect(editor).to_have_text("")
        editor.press_sequentially(DRAFT)
        expect(editor).to_have_js_property("textContent", DRAFT)
        check(page.evaluate("lab.calls") == "QA" * (i - 1), "unsolicited request")
        card.locator(".dsh-clarify-btn").click()
        panel.get_by_role("radio", name="Train").check()
        panel.locator(".dsh-clarify-primary").click()
        expect(panel).to_have_attribute("data-phase", "generating")
        page.wait_for_function("() => !!lab.release")
        expect(editor).to_have_js_property("textContent", DRAFT)
        if stage == "pending":
            activity.evaluate(PULSE, nested)
        aborted = page.evaluate("() => { const was = lab.signal.aborted; lab.release(); return was }")
        page.wait_for_function("i => lab.read === i", arg=i)
        expect(panel).to_have_count(0)
        check(page.evaluate("lab.calls") == "QA" * i, "unexpected question or answer count")
        cancelled = stage == "pending" and not original
        check(aborted == cancelled, "unexpected cancellation state")
        expect(editor).to_have_js_property("textContent", DRAFT if cancelled else REVISED)
        if cancelled:
            expect(restore).to_have_count(0)
            continue
        expect(restore).to_be_visible()
        if stage == "restore":
            activity.evaluate(PULSE, nested)
            if not original:
                expect(restore).to_have_count(0)
                expect(editor).to_have_js_property("textContent", REVISED)
                continue
        restore.click()
        expect(editor).to_have_js_property("textContent", DRAFT)
        expect(restore).to_have_count(0)


def verify(browser, url, workspace, original):
    authority = urlsplit(url).netloc
    context = browser.new_context(viewport={"width": 1200, "height": 850}, service_workers="block")
    observed = set()

    def route_request(route):
        target = urlsplit(route.request.url)
        if (target.scheme != "http" or target.netloc != authority or target.path.endswith("/prompt")
                or target.path == f"/{NAME}/api/clarify"):
            observed.add("send" if target.path.endswith("/prompt") else "blocked request")
            return route.abort()
        if target.path == "/api/session/create":
            observed.add("created")
        route.continue_()

    context.route("**/*", route_request)
    context.route_web_socket(re.compile(r"^(?!ws://" + re.escape(authority) + "/)"), lambda ws: ws.close())
    page = context.new_page()
    page.on("pageerror", lambda _: observed.add("page error"))
    page.goto(url, wait_until="domcontentloaded")
    page.wait_for_function("() => window.ownershipReady?.()", timeout=60000)
    intro = page.get_by_role("dialog", name=re.compile("^(开始使用|Get started)$"))
    page.add_locator_handler(intro, lambda: page.keyboard.press("Escape"))
    page.set_default_timeout(9000)
    page.evaluate(MOCK, [DRAFT, REVISED])
    try:
        exercise(page, original, workspace)
    except Exception:
        print("UI counts", page.evaluate("""() => ['[data-composer-card]', '[data-composer-input]',
             '[data-composer-input][contenteditable=true]', '.dsh-clarify-btn', '[role=dialog]',
             '[data-slot="conversation.input.activity"]'].map(s => document.querySelectorAll(s).length)
             .concat([document.querySelector('[data-composer-card]')?.dataset.composerSession === lab.id, lab.calls.length])"""))
        raise
    context.close()
    check(observed == {"created"}, f"unexpected events: {observed}")


@contextmanager
def test_profile(lab):
    # New profiles only. A native module can remain mapped briefly on Windows.
    directory = tempfile.TemporaryDirectory(dir=lab, prefix="composer-")
    folder = Path(directory.name)
    try:
        yield folder
    finally:
        deadline = time.monotonic() + 10
        while True:
            check(folder.resolve().parent == lab and not folder.is_symlink() and not folder.is_junction(),
                  "test directory changed")
            try:
                directory.cleanup()
                check(not folder.exists(), "test directory still present")
                break
            except PermissionError:
                if os.name != "nt" or time.monotonic() >= deadline:
                    raise
                time.sleep(0.25)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--original", action="store_true")
    original = parser.parse_args().original
    cli = Path(os.environ["DSH_MODULES"]).resolve(strict=True) / "@deepseek-ai/dsh"
    check(json.loads((cli / "package.json").read_text("utf-8"))["version"] == VERSION, "wrong DSH")
    lab = Path(os.environ["CLARIFY_LAB_DIR"]).resolve(strict=True)
    with test_profile(lab) as tmp:
        (tmp / "work").mkdir()
        with patch.dict(os.environ, environment(tmp), clear=True):
            prepare(tmp, original)
            with host(tmp, cli) as url, sync_playwright() as pw:
                args = ["--disable-background-networking", "--proxy-server=http://127.0.0.1:1",
                        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]
                with pw.chromium.launch(headless=True, args=args) as browser:
                    verify(browser, url, tmp / "work", original)
    print(VERSION, "79633ad: stale writes and restores reproduced" if original else "local: ownership protected",
          "normal=1 pending=2 restore=2 prompt_requests=0")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Never echo launcher output, authentication URLs or Playwright request diagnostics.
        lines = [f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__]
        raise SystemExit(f"ownership failed: {type(exc).__name__} at {lines}") from None
