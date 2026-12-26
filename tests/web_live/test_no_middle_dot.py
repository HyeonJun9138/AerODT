"""No text a person reads on a screen, in a mail or in a file of the program joins words with a middle dot.

A comma stands there, or what a Korean writer would write: 와/과, a colon, brackets. Comments in the code and documents are
not looked at. What stays, stands below with its reason.
"""
import json
from pathlib import Path
import re

import pytest

ROOT = Path(__file__).resolve().parents[2]
PARTS = ("platform", "solutions", "visualization", "configs", "data", "communication", "models", "engine", "foundation",
         "intelligence")
KINDS = {".py", ".js", ".mjs", ".cjs", ".json", ".html", ".css", ".svg", ".cpp", ".hpp", ".h"}
SKIPPED = {"vendor", "third_party", "workspace", "node_modules", "build", "__pycache__", "environment"}
SIGNS = "\u00b7\u30fb\u2027\u2219\u22c5\u318d"
DOT = re.compile(rf"[{SIGNS}]|\\u(?:00b7|30fb|2027|2219|22c5|318d)|\\xb7|&middot;|content:\s*[\"']\\0*b7", re.I)

# Everywhere: a unit is a product, "N·m" and "kg·m²" are its written form.
UNIT = re.compile(rf"\b(?:N|kg){SIGNS[0]}m")
# (end of the file's path, what the line holds, why it stays).
STAYS = (
    ("electric_lab/design.py", r"[\w .", "the name of an aircraft may hold one, a user types it"),
    ("aircraft_analysis/ui/studio.js", r"[\p{L}\p{N}_ .", "the same name, asked for on the page"),
    ("models/demand_ratios.hpp", "\\u00B7", "districts of the received demand file, keys that no screen shows"),
    ("shell/server_notice.js", "'\u00b7\u00b7\u00b7'", "waiting, no words between"),
    ("web/aircraft_dashboard.js", ".split(/ \u00b7 |, /)", "reads the names of older recordings"),
    ("platform/web/app.js", ".split(/ \u00b7 |, /)", "reads the names of older recordings"),
    ("cockpit/cockpit_panel.js", r".split(/\s*[", "reads the phases of older recordings"),
    ("shell/interior_language.js", "BREAKS=", "reads older texts to say them in English"),
    ("shell/interior_language.js", ".replace(/ \u00b7 /g,', ')", "turns the sign into a comma"),
    ("analysis/operations_charts.js", "replace(/\\s*\\u00b7", "turns the sign of older days and schedules into a comma"),
    ("operations/scenario_control.js", r"(?:,| \u00b7)", "knows the name of an older generated day"),
    ("foundation/recorded_text.py", "re.sub(", "turns the sign of older files into a comma"),
    ("web_dashboard/launcher.py", "'로\uadf8인 \\u00b7 AeroDT'", "knows the page of a server of an earlier version"),
)


def without_comments(text, kind):
    """The lines of a file with its comments emptied, as many lines as before."""
    def emptied(found):
        return "\n" * found.group(0).count("\n")
    if kind in {".html", ".svg"}:
        text = re.sub(r"<!--.*?-->", emptied, text, flags=re.S)
    if kind == ".py":
        text = re.sub(r'^[ \t]*"""(?:.*?)"""', emptied, text, flags=re.S | re.M)
        return [re.sub(r"(^|\s)#\s.*$", "", line) for line in text.split("\n")]
    if kind not in {".json", ".html"}:
        text = re.sub(r"(?m)(?:^|(?<=[\s;,{}(]))/\*.*?\*/", emptied, text, flags=re.S)
        return [re.sub(r"(^|\s)//(\s.*)?$", "", line) for line in text.split("\n")]
    return text.split("\n")


def dotted(relative, text):
    for number, line in enumerate(without_comments(text, Path(relative).suffix), 1):
        if not DOT.search(UNIT.sub("", line)):
            continue
        if not any(relative.endswith(end) and held in line for end, held, _ in STAYS):
            yield f"{relative}:{number}: {line.strip()[:120]}"


def sources():
    for part in PARTS:
        waiting = [ROOT / part]
        while waiting:
            for path in waiting.pop().iterdir():
                if path.is_dir():
                    if path.name not in SKIPPED and not path.name.startswith("."):
                        waiting.append(path)
                elif path.suffix in KINDS:
                    yield path


def test_no_text_of_the_program_joins_words_with_a_middle_dot():
    found = []
    for path in sources():
        content = path.read_bytes()
        if path.stat().st_size > 20_000_000 or not DOT.search(content.decode("utf-8", "replace")):
            continue
        found += dotted(path.relative_to(ROOT).as_posix(), content.decode("utf-8"))
    assert not found, "a comma, 와/과, a colon or brackets instead:\n" + "\n".join(found)


def test_what_stays_is_still_there():
    """An exception nobody needs any more goes out of the list."""
    for end, held, _ in STAYS:
        assert any(path.as_posix().endswith(end) and held in path.read_text(encoding="utf-8") for path in sources()), (end, held)


@pytest.mark.parametrize("name, line, wrong", [
    ("a.js", "const a='지상 \u00b7 비\ud589';", True), ("a.js", "x(); // 지상 \u00b7 비\ud589", False), ("a.js", "unit='N\u00b7m'", False),
    ("a.py", "a = '지상\\u00b7비\ud589'", True), ("a.py", "# 지상 \u00b7 비\ud589", False), ("a.css", "a::after{content:'\\b7'}", True),
    ("a.html", "<b>지상&middot;비\ud589</b>", True), ("a.json", '{"a": "지상\u2027비\ud589"}', True)])
def test_the_guard_sees_what_it_is_for(name, line, wrong):
    assert bool(list(dotted(name, line))) is wrong


def test_every_english_twin_belongs_to_a_text_without_the_sign():
    for path in (ROOT / "platform/web/language/en").glob("*.json"):
        for korean, english in json.loads(path.read_text(encoding="utf-8")).items():
            assert not re.search(f"[{SIGNS}]", UNIT.sub("", korean) + UNIT.sub("", english)), (path.name, korean)


def test_an_older_file_without_the_text_is_read_as_before():
    from foundation.recorded_text import with_commas

    assert with_commas("국토지리정보원 \u00b7 정사영상") == "국토지리정보원, 정사영상"
    assert with_commas(None) is None
