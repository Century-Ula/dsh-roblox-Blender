#!/usr/bin/env python3
"""Minimal Electron asar reader: list or extract entries by regex.

asar layout:
  [0:4]   uint32 LE  = 4                       (size of the following pickle header)
  [4:8]   uint32 LE  = header_size + 4?
  [8:12]  uint32 LE  = header string byte length
  [12:..] JSON directory tree
  file bytes live at (8 + header_string_offset + entry.offset)
"""
from __future__ import annotations

import json
import re
import struct
import sys
from pathlib import Path

DEFAULT_ASAR = Path(
    r"C:\Users\admin\AppData\Local\Programs\DeepSeek Harness\resources\app.asar"
)


def load_header(asar: Path):
    """Return (header_dict, data_start_offset).

    Layout: [0:4]=4, [4:8]=size of pickle B, [8:12]=string pickle length,
    [12:16]=json byte length, [16:16+len]=JSON, then file payloads.
    Each entry's `offset` is relative to data_start.
    """
    with asar.open("rb") as fh:
        head = fh.read(16)
        json_size = struct.unpack("<I", head[12:16])[0]
        raw = fh.read(json_size)
    return json.loads(raw.decode("utf-8")), 16 + json_size


def walk(node, prefix=""):
    """Yield (path, entry) for every file entry."""
    for name, child in (node.get("files") or {}).items():
        path = f"{prefix}/{name}" if prefix else name
        if "files" in child:
            yield from walk(child, path)
        else:
            yield path, child


def main() -> int:
    asar = Path(sys.argv[1]) if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else DEFAULT_ASAR
    mode = "list"
    pattern = None
    outdir = None
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == "--extract":
            mode = "extract"
            outdir = Path(args[i + 1])
        elif a == "--grep":
            pattern = re.compile(args[i + 1])
        elif a == "--list":
            mode = "list"
    if pattern is None:
        pattern = re.compile(r"dsh/package\.json$")

    header, base = load_header(asar)

    matches = [(p, e) for p, e in walk(header) if pattern.search(p)]
    print(f"# {len(matches)} match(es) in {asar.name}", file=sys.stderr)
    if mode == "list":
        for p, e in matches:
            size = e.get("size", 0)
            print(f"{size:>9}  {p}")
        return 0

    assert outdir is not None
    with asar.open("rb") as fh:
        for p, e in matches:
            if e.get("unpacked"):
                continue
            fh.seek(base + int(e["offset"]))
            data = fh.read(int(e["size"]))
            dest = outdir / p
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
    print(f"extracted {len(matches)} file(s) -> {outdir}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
