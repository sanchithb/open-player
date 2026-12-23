"""Check plan.md's internal references (used by CI: .github/workflows/repo-hygiene.yml).

Usage:
  python3 tools/scripts/check_plan.py check plan.md

Checks: no leftover planning markers; balanced code fences; every §S reference and range
resolves to a heading; bare § references to Part I/II resolve; every platform, backend and
global phase ID that is mentioned is defined; R1 paper rows and "Appendix R" references
exist; JSON and JSONC examples parse. Exit code 0 when no problem is found.
"""
import json
import re
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")

TRACKS = ["ANDROIDTV", "ANDROID", "TVWEB", "WEBOS", "WEB", "TIZEN", "APPLE", "LINUX",
          "WINDOWS", "ROKU", "HARMONY", "XPF", "BE"]
SECTION = "\u00a7"
DASH = "\u2013"


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read().replace("\r\n", "\n")


def line_of(text, pos):
    return text.count("\n", 0, pos) + 1


def strip_jsonc(src):
    out, i, n, in_str = [], 0, len(src), False
    while i < n:
        c = src[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if c == '"':
                in_str = False
            i += 1
            continue
        if c == '"':
            in_str = True
            out.append(c)
            i += 1
        elif src.startswith("//", i):
            end = src.find("\n", i)
            i = n if end < 0 else end
        elif src.startswith("/*", i):
            end = src.find("*/", i + 2)
            i = n if end < 0 else end + 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def check(path):
    text = read(path)
    problems, notes = [], []

    if "@@" in text:
        problems.append("planning marker '@@' still present")

    fences = re.findall(r"^```", text, re.M)
    if len(fences) % 2:
        problems.append("unbalanced code fences (%d fence lines)" % len(fences))

    s_ids, num_ids, r_ids = set(), set(), set()
    for line in text.split("\n"):
        m = re.match(r"#{1,6}\s+S(\d+(?:\.\d+)?)[.\s]", line)
        if m:
            s_ids.add(m.group(1))
        m = re.match(r"#{1,6}\s+(\d+(?:\.\d+)?)[.\s]", line)
        if m:
            num_ids.add(m.group(1))
        m = re.match(r"#{1,6}\s+R(\d)\.", line)
        if m:
            r_ids.add(m.group(1))

    counts = {}

    def ref(kind, ident, ok, pos):
        counts[kind] = counts.get(kind, 0) + 1
        if not ok:
            problems.append("line %d: unresolved %s %s" % (line_of(text, pos), kind, ident))

    # Part III references, including ranges such as S18.1-S18.5
    pat = SECTION + r"S(\d+(?:\.\d+)?)(\s*[" + DASH + r"-]\s*S?(\d+(?:\.\d+)?))?"
    for m in re.finditer(pat, text):
        for g in (m.group(1), m.group(3)):
            if g:
                ref("spec section", "S" + g, g in s_ids, m.start())

    # Part I/II references; larger numbers are legal citations (e.g. 47 CFR 79.103)
    for m in re.finditer(SECTION + r"(\d+(?:\.\d+)*)", text):
        num = m.group(1)
        if int(num.split(".")[0]) <= 9:
            ref("architecture section", num, num in num_ids, m.start())

    # Platform and backend phase IDs
    alt = "|".join(TRACKS)
    defined = set(re.findall(r"^\|\s*((?:%s)-\d+)\s*\|" % alt, text, re.M))
    for m in re.finditer(r"\b(TVWEB|XPF)-1 to \1-9\b", text):
        defined.update("%s-%d" % (m.group(1), k) for k in range(1, 10))
    for m in re.finditer(r"\b((?:%s)-\d+)(?:\.\d+)?\b" % alt, text):
        ref("phase", m.group(1), m.group(1) in defined, m.start())

    # Global phases and their tasks
    g_def = set(re.findall(r"^#{2,3}\s+(G\d)\b", text, re.M))
    g_def |= set(re.findall(r"^\|\s*(G\d\.\d+)\s*\|", text, re.M))
    g_def |= set(re.findall(r"^\d+\.\s+(?:\*\*)?(G\d\.\d+)\b", text, re.M))
    for m in re.finditer(r"(?<![\w.])(G\d(?:\.\d+)?)\b", text):
        ref("global phase", m.group(1), m.group(1) in g_def, m.start())

    # Research-paper rows (R1 #n) and appendix sections
    r1 = re.search(r"^## R1\..*?(?=^## R2\.)", text, re.M | re.S)
    rows = {int(x) for x in re.findall(r"^\|\s*(\d+)\s*\|", r1.group(0), re.M)} if r1 else set()
    for m in re.finditer(r"R1 (#\d+(?:,\s*#\d+)*)", text):
        for num in re.findall(r"#(\d+)", m.group(1)):
            ref("paper", "R1 #" + num, int(num) in rows, m.start())
    for m in re.finditer(r"Appendix R(\d)\b", text):
        ref("appendix", "R" + m.group(1), m.group(1) in r_ids, m.start())

    # JSON and JSONC examples
    json_ok = 0
    for m in re.finditer(r"^```(jsonc?)[ \t]*\n(.*?)^```", text, re.M | re.S):
        lang, body = m.group(1), m.group(2)
        src = strip_jsonc(body) if lang == "jsonc" else body
        where = "line %d: %s example" % (line_of(text, m.start()), lang)
        try:
            json.loads(src)
            json_ok += 1
        except ValueError as err:
            try:
                json.loads("{" + src + "}")
                json_ok += 1
                notes.append(where + " is a fragment (parses once wrapped in braces)")
            except ValueError:
                problems.append("%s does not parse: %s" % (where, err))

    mermaid = [(line_of(text, m.start()), m.group(1).strip().split("\n")[0])
               for m in re.finditer(r"^```mermaid[ \t]*\n(.*?)^```", text, re.M | re.S)]

    print("lines:", text.count("\n") + 1)
    print("headings: %d spec sections, %d architecture sections, appendix R%s"
          % (len(s_ids), len(num_ids), ",R".join(sorted(r_ids))))
    for kind in sorted(counts):
        print("references checked (%s): %d" % (kind, counts[kind]))
    print("phase IDs defined: %d platform/backend, %d global" % (len(defined), len(g_def)))
    print("R1 rows:", sorted(rows))
    print("JSON/JSONC examples that parse:", json_ok)
    for line, kind in mermaid:
        print("mermaid block at line %d: %s" % (line, kind))
    for note in notes:
        print("note:", note)
    if problems:
        print("PROBLEMS (%d):" % len(problems))
        for p in problems:
            print("  " + p)
        return 1
    print("PROBLEMS: none")
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "check":
        sys.exit(check(sys.argv[2]))
    print(__doc__)
    sys.exit(2)
