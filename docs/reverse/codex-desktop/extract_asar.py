"""Small ASAR reader for the installed Codex Desktop resources (read-only source)."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

RESOURCES = Path(
    r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.9514.0_x64__2p2nqsd0c76g0\app\resources"
)
OUT = Path(__file__).resolve().parent


def load_header(path: Path):
    with path.open("rb") as f:
        _pickle_size, header_size, _pickle_payload, header_string_size = struct.unpack(
            "<IIII", f.read(16)
        )
        header = json.loads(f.read(header_string_size))
    return header, 8 + header_size


def walk(node, prefix=""):
    for name, entry in node.get("files", {}).items():
        path = prefix + name
        if "files" in entry:
            yield from walk(entry, path + "/")
        else:
            yield path, entry


def extract(archive: str, destination: str, limit: int | None = None):
    path = RESOURCES / archive
    header, base = load_header(path)
    target = OUT / destination
    count = 0
    with path.open("rb") as source:
        for name, entry in walk(header):
            if entry.get("unpacked") or entry.get("link"):
                continue
            out = target / name
            out.parent.mkdir(parents=True, exist_ok=True)
            source.seek(base + int(entry.get("offset", 0)))
            out.write_bytes(source.read(int(entry.get("size", 0))))
            count += 1
            if limit and count >= limit:
                break
    print(f"{archive}: extracted {count} files to {target}")


if __name__ == "__main__":
    archive_name = sys.argv[1] if len(sys.argv) > 1 else "app.asar"
    destination_name = sys.argv[2] if len(sys.argv) > 2 else Path(archive_name).stem
    extract(archive_name, destination_name)
