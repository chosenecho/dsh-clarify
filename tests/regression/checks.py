"""Build and package invariants independent of a running DSH instance."""
import hashlib
import json
import re

import yaml


OUTPUTS = ("client.js",)


def catalog(value, path=""):
    if isinstance(value, dict):
        return {key: item for k, v in value.items()
                for key, item in catalog(v, f"{path}.{k}").items()}
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Missing translation at {path}")
    return {path: sorted(re.findall(r"\{[\w.]+\}", value))}


def artifacts(work):
    return {name: hashlib.sha256((work / name).read_bytes()).hexdigest()
            for name in OUTPUTS if (work / name).is_file()}


def packed_entry(output, package):
    """Select this package from an npm pack array or npm 12's name map."""
    data = json.loads(output)
    if isinstance(data, list) and len(data) == 1:
        data = {package: data[0]}
    if isinstance(data, dict) and len(data) == 1:
        name, entry = next(iter(data.items()))
        if (name == package and isinstance(entry, dict)
                and isinstance(entry.get("filename"), str) and entry.get("name", name) == package
                and isinstance(entry.get("integrity"), str) and re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", entry["integrity"])):
            return entry
    raise ValueError("Unexpected npm pack result shape or package name")


def verify_package(source, installed):
    pkg = json.loads((installed / "package.json").read_bytes())
    identity = pkg["name"]
    patch = pkg["dsh"]["bundle"]["patch"]
    entries = [entry for group in yaml.safe_load((installed / patch).read_bytes())
               for entry in group.get("insert", [])]
    if [(entry["id"], entry["name"]) for entry in entries] != [
            (identity, identity), ("auxiliary-model-together-clarify-rewrite", "@deepseek-ai/dsh-auxiliary-model/slot")
    ]:
        raise ValueError("Invalid Cordis registration")
    task = json.loads((installed / "task.json").read_bytes())
    labels = task.get("label")
    if set(labels or {}) != set("zh en ja es fr de ru pt".split()) or any(
            not isinstance(value, str) or not value.strip() for value in (labels or {}).values()):
        raise ValueError("Missing localized auxiliary task label")
    if set(task) != {"label"} or any("6" not in text for text in labels.values()):
        raise ValueError("Check task disclosure and message limit")
    if "task.json" not in pkg["files"]:
        raise ValueError("Missing auxiliary task locale in package files")
    if pkg["engines"]["dsh"] != "0.4.1-alpha.1":
        raise ValueError("Review host compatibility")
    client = pkg["dsh"]["client"]
    if client["platform"] != "web" or not client["immediately"] or (
            "@deepseek-ai/dsh-client-ui-conversation" not in client["inject"]):
        raise ValueError("Missing composer injection")
    exports = pkg["exports"]
    if exports["."] != "./index.js" or exports["./client"] != "./client.js":
        raise ValueError("Unexpected entry points")
    required_files = {"icon.svg", "README.md", "README.en.md", "LICENSE", "CHANGELOG.md"}
    required_files.update({"docs/I18N.md", "docs/images/choices.png", "docs/images/finish.png"})
    for target in [*exports.values(), patch, *pkg["files"], *sorted(required_files)]:
        originals = [p for p in source.glob(target) if p.is_file()]
        if not originals:
            raise ValueError(f"No source for {target}")
        for path in originals:
            rel = path.relative_to(source)
            if (installed / rel).read_bytes() != path.read_bytes():
                raise ValueError(f"Packaged file differs: {rel}")
    for path in installed.rglob("*"):
        rel = path.relative_to(installed)
        if rel.parts[0] in {"tests", "models", "research", ".github", ".regression", "node_modules"} or (
                path.name.startswith(".env") or path.suffix in {".onnx", ".wav", ".key", ".pem"}):
            raise ValueError(f"Unexpected packaged file: {rel}")
    langs = {p.stem: catalog(json.loads(p.read_bytes())) for p in (installed / "locale").glob("*.json")}
    if set(langs) != set("zh en ja es fr de ru pt".split()) or any(
            meta != langs["en"] or not {".meta.title", ".meta.description"} <= meta.keys()
            for meta in langs.values()):
        raise ValueError("Locale keys or placeholders differ")
