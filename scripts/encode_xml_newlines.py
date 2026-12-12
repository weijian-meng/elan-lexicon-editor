#!/usr/bin/env python3
"""Encode physical line breaks in ELAN XML text without reformatting the file."""

import argparse
import os
from pathlib import Path
import shutil
import tempfile
from xml.parsers import expat


def scan(data, all_fields=False):
    """Find byte ranges in ordinary leaf text. Leave markup and CDATA intact."""
    data.decode("utf-8")
    if b"\0" in data:
        raise ValueError("Expected UTF-8 XML")
    parser = expat.ParserCreate()
    stack = []
    changes = []
    skipped = []

    def reject_doctype(*args):
        raise ValueError("XML with a DOCTYPE is not supported")

    def start(name, attrs):
        if stack:
            stack[-1]["leaf"] = False
        stack.append(dict(line=parser.CurrentLineNumber, leaf=True, breaks=[], cdata=False))

    def characters(value):
        if not stack or "\n" not in value:
            return
        # Expat reports physical newlines separately, with their original byte
        # offset. A decoded &#10; starts with '&' and must not be rewritten.
        pos = parser.CurrentByteIndex
        if data[pos:pos + 1] in (b"\r", b"\n"):
            size = 2 if data.startswith(b"\r\n", pos) else 1
            stack[-1]["breaks"].append((pos, pos + size))

    def end(name):
        field = stack.pop()
        if not field["leaf"] or not field["breaks"]:
            return
        if not all_fields and name.split(":")[-1] != "text":
            return
        if field["cdata"]:
            skipped.append((field["line"], name))
        else:
            changes.append((field["line"], name, field["breaks"]))

    def cdata():
        stack[-1]["cdata"] = True

    parser.StartDoctypeDeclHandler = reject_doctype
    parser.StartElementHandler = start
    parser.CharacterDataHandler = characters
    parser.EndElementHandler = end
    parser.StartCdataSectionHandler = cdata
    parser.Parse(data, True)
    return changes, skipped


def convert(path, all_fields=False, apply=False):
    path = path.resolve(strict=True)
    original = path.read_bytes()
    changes, skipped = scan(original, all_fields)
    for line, name in skipped:
        print(f"Line {line}: skipped <{name}> containing CDATA")
    for line, name, breaks in changes:
        print(f"Line {line}: <{name}> ({len(breaks)} newline(s))")
    count = sum(len(breaks) for _, _, breaks in changes)
    print(f"Found {count} newline(s) in {len(changes)} element(s).")
    if not apply or not changes:
        print("No files changed.")
        return

    output = bytearray()
    cursor = 0
    for _, _, breaks in changes:
        for start, end in breaks:
            output.extend(original[cursor:start])
            output.extend(b"&#10;")
            cursor = end
    output.extend(original[cursor:])
    if scan(bytes(output), all_fields)[0]:
        raise ValueError("Conversion did not pass validation")

    backup = path.with_name(path.name + ".bak")
    temp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    temp_path = Path(temp.name)
    try:
        with temp:
            temp.write(output)
        shutil.copymode(path, temp_path)
        if path.read_bytes() != original:
            raise ValueError("File changed during scan. Run again.")
        with backup.open("xb") as copy:
            copy.write(original)
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)
    print(f"Updated {path}\nBackup: {backup}")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("file", type=Path)
    cli.add_argument("--all-fields", action="store_true", help="Scan all leaf elements instead of only <text>")
    cli.add_argument("--apply", action="store_true", help="Make a .bak backup and replace the original")
    args = cli.parse_args()
    try:
        convert(args.file, args.all_fields, args.apply)
    except (OSError, ValueError, expat.ExpatError) as error:
        cli.exit(1, f"Error: {error}\n")
