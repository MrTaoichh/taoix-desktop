"""Normalize the raw captures and extract browsable prompt/artefact views."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read_text_any(path: Path) -> str:
    raw = path.read_bytes()
    if raw.startswith(b"\xff\xfe"):
        return raw.decode("utf-16")
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig")
    return raw.decode("utf-8")


def write_json(path: Path, value) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def main() -> None:
    # Prompt dumps. The first dump was for the catalog-default model (gpt-6.3-astra);
    # the second passes the user's configured model explicitly.
    if (ROOT / "prompt-input.default.json").exists():
        old_default = json.loads(read_text_any(ROOT / "prompt-input.default.json"))
        old_min = json.loads(read_text_any(ROOT / "prompt-input.min.json"))
        # Both dumps contain identical prompt text. Only item ids and create_time differ.
        assert [
            [c.get("text") for c in item.get("content", [])]
            for item in old_default
            if item.get("type") == "message"
        ] == [
            [c.get("text") for c in item.get("content", [])]
            for item in old_min
            if item.get("type") == "message"
        ]
    else:
        old_default = json.loads(read_text_any(ROOT / "prompt-input.gpt-6.3-astra.json"))
    write_json(ROOT / "prompt-input.gpt-6.3-astra.json", old_default)
    (ROOT / "base_instructions.gpt-6.3-astra.md").write_text(
        old_default[1]["content"][0]["text"], encoding="utf-8", newline="\n"
    )

    sol = json.loads(read_text_any(ROOT / "prompt-input.gpt-6.2-sol.json"))
    write_json(ROOT / "prompt-input.gpt-6.2-sol.json", sol)
    (ROOT / "base_instructions.gpt-6.2-sol.md").write_text(
        sol[1]["content"][0]["text"], encoding="utf-8", newline="\n"
    )
    write_json(ROOT / "native_tools.json", sol[0]["tools"])

    for obsolete in (
        "prompt-input.default.json",
        "prompt-input.min.json",
        "prompt-input.default.err",
        "prompt-input.min.err",
        "base_instructions.md",
        "additional_tools.preview.json",
    ):
        target = ROOT / obsolete
        if target.exists():
            target.unlink()

    # Model prompts, summary table and policy components.
    models = json.loads(read_text_any(ROOT / "models.bundled.json"))
    prompt_dir = ROOT / "model-prompts"
    prompt_dir.mkdir(exist_ok=True)
    rows = [
        "| slug | display name | context | default effort | efforts | multi-agent | visibility | base prompt chars |",
        "| --- | --- | ---: | --- | --- | --- | --- | ---: |",
    ]
    for model in models["models"]:
        slug = model["slug"]
        efforts = ", ".join(x["effort"] for x in model.get("supported_reasoning_levels") or [])
        text = model.get("base_instructions") or ""
        (prompt_dir / f"{slug}.md").write_text(text, encoding="utf-8", newline="\n")
        rows.append(
            "| {slug} | {name} | {ctx} | {effort} | {efforts} | {ma} | {vis} | {chars} |".format(
                slug=slug,
                name=model.get("display_name", ""),
                ctx=model.get("context_window", ""),
                effort=model.get("default_reasoning_level", ""),
                efforts=efforts,
                ma=model.get("multi_agent_version") or "",
                vis=model.get("visibility", ""),
                chars=len(text),
            )
        )
    rows += [
        "",
        "Policy components per model (`model_messages`) are in `models.bundled.json`.",
        "They include `instructions_template`, `persistent_instructions`, `collaboration_modes`,",
        "`auto_review`, `guardian_v2`, `token_budget`, and `confirmation_policies` where present.",
        "",
    ]
    (ROOT / "model-catalog-summary.md").write_text("\n".join(rows), encoding="utf-8", newline="\n")

    # Feature flag listing.
    features = read_text_any(ROOT / "features.txt").replace("\r\n", "\n").splitlines()
    cleaned = [line for line in features if line.strip()]
    (ROOT / "features.txt").write_text("\n".join(cleaned) + "\n", encoding="utf-8", newline="\n")
    enabled = sum(1 for line in cleaned if line.split()[-1] == "true")
    print(f"feature flags: {len(cleaned)} total, {enabled} enabled")

    # Protocol method index.
    schema = ROOT / "app-server-schema"
    out = ["# Codex app-server protocol methods (experimental)", ""]
    for filename, title in (
        ("ClientRequest.json", "Client -> server requests"),
        ("ServerRequest.json", "Server -> client requests"),
        ("ClientNotification.json", "Client -> server notifications"),
        ("ServerNotification.json", "Server -> client notifications"),
    ):
        data = json.loads(read_text_any(schema / filename))
        methods = []
        for variant in data.get("oneOf", []):
            method = variant.get("properties", {}).get("method", {})
            value = method.get("const")
            if value is None and isinstance(method.get("enum"), list):
                value = method["enum"][0]
            if value:
                methods.append(value)
        methods = sorted(set(methods))
        out += [f"## {title} ({len(methods)})", ""]
        out += [f"- `{m}`" for m in methods]
        out.append("")
    (ROOT / "protocol-methods.txt").write_text("\n".join(out) + "\n", encoding="utf-8", newline="\n")

    # Human-readable summary of the fresh local-provider capture.
    request = json.loads(read_text_any(ROOT / "captured_request.json"))
    headers = json.loads(read_text_any(ROOT / "captured_request_headers.json"))
    meta = json.loads(read_text_any(ROOT / "captured_request_meta.json"))
    lines = [
        "# Captured wire request summary",
        "",
        f"{meta['method']} {meta['path']}  ({meta['request_bytes']} bytes)",
        "",
        "## Request headers",
        "",
    ]
    for key, value in headers.items():
        if key.lower() == "authorization":
            value = value[:14] + "...masked"
        lines.append(f"- `{key}: {value}`")
    lines += ["", "## Top-level JSON fields", ""]
    for key, value in request.items():
        if key == "input":
            lines.append(
                f"- `input`: {len(value)} items "
                f"({', '.join(item.get('type', '?') + '/' + str(item.get('role', '-')) for item in value)})"
            )
        else:
            rendered = json.dumps(value, ensure_ascii=False)
            lines.append(f"- `{key}`: `{rendered[:480]}`")
    lines += ["", "## Input item sizes (JSON characters)", ""]
    for index, item in enumerate(request["input"]):
        role = item.get("role", "-")
        size = len(json.dumps(item, ensure_ascii=False))
        snippet = ""
        if item.get("type") == "message":
            snippet = item["content"][0].get("text", "").splitlines()[0][:100]
        lines.append(f"{index}. `{item.get('type')}` role=`{role}` size={size} {snippet}")
    lines.append("")
    (ROOT / "capture_summary.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")

    # Normalize the other console-redirect captures to UTF-8/LF.
    for old_name, new_name in (
        ("binary_url_scan.out", "binary_url_scan.txt"),
        ("binary_terms.out", "binary_terms.txt"),
        ("binary_config_terms.out", "binary_config_terms.txt"),
    ):
        source = ROOT / old_name
        if source.exists():
            text = read_text_any(source).replace("\r\n", "\n").replace("\r", "\n")
            (ROOT / new_name).write_text(text, encoding="utf-8", newline="\n")
            if old_name != new_name:
                source.unlink()
    for err_name in ("features.err", "models.bundled.err"):
        p = ROOT / err_name
        if p.exists() and not p.read_text(encoding="utf-8", errors="ignore").strip(" \r\n\0"):
            p.unlink()
    stale = ROOT / "capture_summary.txt"
    if stale.exists():
        stale.unlink()


if __name__ == "__main__":
    main()
