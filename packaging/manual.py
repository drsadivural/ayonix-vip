#!/usr/bin/env python3
"""The user manual as one HTML page (docs/customer/USER-MANUAL.md), styled for
reading and printing, with a table of contents. Only the Markdown the manual
uses: headings, paragraphs, lists (with code blocks inside), tables, fenced
code, bold, inline code and links. The standard library only.

    python3 packaging/manual.py docs/customer/USER-MANUAL.md out/User-Manual.html [--version 1.2.0]
"""
from __future__ import annotations

import argparse
import html
import re
from pathlib import Path

STYLE = """
:root { --ink: #0f1b2d; --muted: #52607a; --rule: #d9dfe8; --brand: #1d5fd1; --code: #f3f5f9; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: var(--ink); font: 15px/1.6 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 40px 24px 80px; }
h1 { font-size: 30px; margin: 0 0 6px; letter-spacing: -0.01em; }
.version { color: var(--muted); margin: 0 0 28px; }
h2 { font-size: 21px; margin: 40px 0 10px; padding-top: 12px; border-top: 1px solid var(--rule); }
h3 { font-size: 17px; margin: 26px 0 8px; }
p, li { max-width: 72ch; }
a { color: var(--brand); }
code { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--code); padding: 1px 5px; border-radius: 4px; }
pre { background: var(--code); padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 12px 0 18px; font-size: 14px; }
th, td { border: 1px solid var(--rule); padding: 7px 10px; text-align: left; vertical-align: top; }
th { background: #f6f8fb; }
nav.toc { background: #f6f8fb; border: 1px solid var(--rule); border-radius: 8px; padding: 14px 20px; margin: 0 0 24px; }
nav.toc ul { margin: 6px 0 0; padding-left: 0; list-style: none; }
nav.toc li { margin: 2px 0; }
@page { size: A4; margin: 18mm 16mm; }
@media print { * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } main { padding: 0; } nav.toc { break-after: page; } h2 { break-after: avoid; } pre, table { break-inside: avoid; } }
"""


def inline(text: str) -> str:
    out, last = [], 0
    for m in re.finditer(r"`([^`]+)`", text):
        out.append(_emphasis(html.escape(text[last:m.start()])))
        out.append(f"<code>{html.escape(m.group(1))}</code>")
        last = m.end()
    out.append(_emphasis(html.escape(text[last:])))
    return "".join(out)


def _emphasis(escaped: str) -> str:
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", escaped)
    return re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", r'<a href="\2">\1</a>', escaped)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def convert(md: str) -> tuple[str, str, list[tuple[str, str]]]:
    lines = md.splitlines()
    body: list[str] = []
    toc: list[tuple[str, str]] = []
    title = "User Manual"
    i = 0
    para: list[str] = []

    def flush() -> None:
        if para:
            body.append(f"<p>{inline(' '.join(s.strip() for s in para))}</p>")
            para.clear()

    while i < len(lines):
        line = lines[i]
        if line.startswith("```"):
            flush()
            j = i + 1
            code = []
            while j < len(lines) and not lines[j].startswith("```"):
                code.append(lines[j])
                j += 1
            body.append(f"<pre><code>{html.escape(chr(10).join(code))}</code></pre>")
            i = j + 1
            continue
        m = re.match(r"^(#{1,3}) (.+)$", line)
        if m:
            flush()
            level, text = len(m.group(1)), m.group(2).strip()
            if level == 1:
                title = text
                i += 1
                continue
            anchor = slug(text)
            if level == 2:
                toc.append((anchor, text))
            body.append(f'<h{level} id="{anchor}">{inline(text)}</h{level}>')
            i += 1
            continue
        if line.startswith("|"):
            flush()
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                    rows.append(cells)
                i += 1
            head, rest = rows[0], rows[1:]
            empty_head = all(not c for c in head)
            out = ["<table>"]
            if not empty_head:
                out.append("<thead><tr>" + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead>")
            out.append("<tbody>")
            for r in (rest if not empty_head else rest):
                out.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>")
            out.append("</tbody></table>")
            body.append("".join(out))
            continue
        lm = re.match(r"^(\d+\.|-) (.*)$", line)
        if lm:
            flush()
            ordered = lm.group(1) != "-"
            items: list[list[str]] = []
            while i < len(lines):
                cur = lines[i]
                im = re.match(r"^(\d+\.|-) (.*)$", cur)
                if im and ((im.group(1) != "-") == ordered):
                    items.append([im.group(2)])
                    i += 1
                elif cur.startswith("   ") or cur.startswith("  ") and items and cur.strip():
                    items[-1].append(cur.strip() if not cur.strip().startswith("```") else cur.strip())
                    i += 1
                elif not cur.strip() and i + 1 < len(lines) and re.match(r"^(\s{2,}\S|(\d+\.|-) )", lines[i + 1] or ""):
                    items[-1].append("")
                    i += 1
                else:
                    break
            tag = "ol" if ordered else "ul"
            out = [f"<{tag}>"]
            for item in items:
                parts, text, k = [], [], 0
                while k < len(item):
                    if item[k].startswith("```"):
                        if text:
                            parts.append(f"<p>{inline(' '.join(t for t in text if t))}</p>" if len(parts) or any(not t for t in text) else inline(' '.join(t for t in text if t)))
                            text = []
                        k += 1
                        code = []
                        while k < len(item) and not item[k].startswith("```"):
                            code.append(item[k])
                            k += 1
                        parts.append(f"<pre><code>{html.escape(chr(10).join(code))}</code></pre>")
                        k += 1
                        continue
                    if item[k] == "" and text:
                        parts.append(f"<p>{inline(' '.join(text))}</p>")
                        text = []
                    elif item[k]:
                        text.append(item[k])
                    k += 1
                if text:
                    parts.append(inline(" ".join(text)) if not parts else f"<p>{inline(' '.join(text))}</p>")
                out.append(f"<li>{''.join(parts)}</li>")
            out.append(f"</{tag}>")
            body.append("".join(out))
            continue
        if not line.strip():
            flush()
            i += 1
            continue
        para.append(line)
        i += 1
    flush()
    return title, "\n".join(body), toc


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("out")
    ap.add_argument("--version", default="")
    a = ap.parse_args()
    title, body, toc = convert(Path(a.source).read_text(encoding="utf-8"))
    contents = "".join(f'<li><a href="#{anchor}">{inline(text)}</a></li>' for anchor, text in toc)
    version = f'<p class="version">Version {html.escape(a.version)}</p>' if a.version else ""
    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<style>{STYLE}</style>
</head>
<body>
<main>
<h1>{inline(title)}</h1>
{version}
<nav class="toc"><strong>Contents</strong><ul>{contents}</ul></nav>
{body}
</main>
</body>
</html>
"""
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(page, encoding="utf-8")


if __name__ == "__main__":
    main()
