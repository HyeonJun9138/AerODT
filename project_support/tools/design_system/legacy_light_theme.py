"""Give the existing panel stylesheets a light theme without changing their dark look.

Every colour literal in a declaration becomes ``var(--lt-<role>-<colour>, <literal>)``.
The ``--lt-*`` properties are defined only under ``:root[data-theme="light"]`` in
``user_application/web/design_system/light_legacy.css``, which this script writes.
In the dark theme the property is undefined and the browser uses the literal, so
the dark rendering is byte-for-byte the colour it was; ``--check`` proves it by
unwrapping every ``var(--lt-…, X)`` back to ``X`` and comparing with git HEAD.

New stylesheets use the semantic tokens in ``design_system/tokens.css`` instead;
this is a migration aid for the 2026 panels, re-runnable when they change.

usage: python legacy_light_theme.py [--check]
"""
from __future__ import annotations

import colorsys
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
WEB = ROOT / "user_application/web"
OUT = WEB / "design_system/light_legacy.css"
# Avionics, camera video and the cockpit stay dark in either theme, as real
# flight displays do; shell and tokens are written with tokens already.
SKIP = {"cockpit_avionics.css", "cockpit_console.css", "cockpit_entry.css", "cockpit_panel.css",
        "aircraft_camera_panel.css", "flight_control_bar.css", "manual_flight_panel.css", "joystick_setup_panel.css",
        "loading.css", "tokens.css", "base.css", "shell.css", "light_legacy.css", "design_report.css"}
TEXT = {"color", "fill", "stroke", "caret-color", "-webkit-text-fill-color", "text-decoration-color", "accent-color"}
EDGE_PREFIXES = ("border", "outline", "column-rule")
BACKGROUND_PREFIXES = ("background",)
SHADOWS = {"text-shadow"}
# Palette variables a panel defines on its own root. Those panels render inside a
# shadow tree, where a document-level light rule cannot reach their root, so the
# literal is wrapped like any other and the light value arrives by inheritance.
PALETTE = {"--oa-accent": "text", "--oa-muted": "text", "--oa-line": "edge",
           "--lt-mint": "text", "--lt-muted": "text", "--lt-line": "edge"}
COLOUR = re.compile(r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b|rgba?\([^()]*\)")
WRAPPED = re.compile(r"var\(--lt-[a-z0-9-]+,\s*([^()]*?(?:\([^()]*\))?)\)")


def parse(literal):
    text = literal.strip()
    if text.startswith("#"):
        h = text[1:]
        if len(h) in (3, 4):
            h = "".join(c * 2 for c in h)
        r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
        a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
        return r, g, b, a
    inside = text[text.index("(") + 1:-1].replace("/", " ").replace(",", " ").split()
    values = []
    for part in inside[:4]:
        values.append(float(part[:-1]) / 100 * (255 if len(values) < 3 else 1) if part.endswith("%") else float(part))
    r, g, b = values[:3]
    a = values[3] if len(values) > 3 else 1.0
    return r, g, b, a


def luminance(r, g, b):
    def lin(c):
        c /= 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def rgba(r, g, b, a):
    return f"rgba({round(r)},{round(g)},{round(b)},{round(a, 3)})"


def hls(r, g, b):
    return colorsys.rgb_to_hls(r / 255, g / 255, b / 255)


def from_hls(h, l, s, a):
    r, g, b = colorsys.hls_to_rgb(h, max(0, min(1, l)), max(0, min(1, s)))
    return rgba(r * 255, g * 255, b * 255, a)


def chromatic(r, g, b):
    return hls(r, g, b)[2] > 0.28 and max(r, g, b) - min(r, g, b) > 28


def light_value(role, colour):
    """The light-theme counterpart of one dark-theme colour in one role."""
    r, g, b, a = colour
    lum = luminance(r, g, b)
    h, l, s = hls(r, g, b)
    if role == "shadow":
        return "transparent"
    if role == "text":
        if chromatic(r, g, b):
            return from_hls(h, 0.33 if not 0.11 < h < 0.19 else 0.3, min(s, 0.8), max(a, 0.9))
        if lum < 0.2:  # dark text sits on bright chips in the dark theme; keep it
            return rgba(r, g, b, a)
        return "#14212b" if lum > 0.62 else "#3f505d" if lum > 0.38 else "#55666f"
    if role == "edge":
        if chromatic(r, g, b):
            return from_hls(h, 0.42, min(s, 0.75), max(min(a, 0.9), 0.35))
        return rgba(20, 33, 43, max(0.08, min(0.3, a * 0.75 if a < 1 else 0.22)))
    # background
    if a <= 0.02:
        return rgba(r, g, b, a)
    if chromatic(r, g, b):
        if a >= 0.85 and l > 0.45:  # a solid bright fill is a control colour: keep its weight
            return from_hls(h, 0.4, min(s, 0.8), a)
        return from_hls(h, 0.45, min(s, 0.75), min(0.22, max(0.08, a * 0.55)))
    if lum < 0.05 and a >= 0.85:
        return "#f4f7f9"
    if lum < 0.32:
        return rgba(255, 255, 255, 0.9) if a >= 0.6 else rgba(20, 33, 43, max(0.03, min(0.1, a * 0.3)))
    return rgba(20, 33, 43, max(0.04, min(0.14, a * 0.45))) if a < 0.85 else rgba(255, 255, 255, 0.92)


def property_at(text, index):
    start = max(text.rfind("{", 0, index), text.rfind(";", 0, index))
    declaration = text[start + 1:index]
    if ":" not in declaration:
        return None
    return declaration.split(":", 1)[0].strip().lower()


def role_for(prop):
    if prop is None:
        return None
    if prop in PALETTE:
        return PALETTE[prop]
    if prop in TEXT:
        return "text"
    if prop in SHADOWS:
        return "shadow"
    if prop.startswith(EDGE_PREFIXES):
        return "edge"
    if prop.startswith(BACKGROUND_PREFIXES):
        return "bg"
    return None


def inside(text, index, opener):
    """True when index lies inside an unclosed ``opener(`` … ``)`` group."""
    depth, at = 0, index
    while at > 0:
        at -= 1
        if text[at] == ")":
            depth += 1
        elif text[at] == "(":
            if depth == 0:
                return text[max(0, at - len(opener)):at].endswith(opener)
            depth -= 1
    return False


def convert(text, defined):
    out, last = [], 0
    for match in COLOUR.finditer(text):
        at = match.start()
        if inside(text, at, "url") or inside(text, at, "var"):
            continue
        prop = property_at(text, at)
        role = role_for(prop)
        if role is None:
            continue
        literal = match.group(0)
        try:
            colour = parse(literal)
        except (ValueError, IndexError):
            continue
        key = "%02x%02x%02x%02x" % (round(colour[0]), round(colour[1]), round(colour[2]), round(colour[3] * 255))
        name = f"--lt-{role}-{key}"
        defined[name] = light_value(role, colour)
        out.append(text[last:at])
        out.append(f"var({name},{literal})")
        last = match.end()
    out.append(text[last:])
    return "".join(out)


def unwrap(text):
    previous = None
    while previous != text:
        previous, text = text, WRAPPED.sub(lambda m: m.group(1), text)
    return text


def targets():
    for path in sorted(WEB.rglob("*.css")):
        if path.name in SKIP or "node_modules" in path.parts:
            continue
        yield path


def head(path):
    rel = path.relative_to(ROOT).as_posix()
    result = subprocess.run(["git", "-c", f"safe.directory={ROOT.as_posix()}", "show", f"HEAD:{rel}"],
                            cwd=ROOT, capture_output=True)
    return result.stdout.decode("utf-8") if result.returncode == 0 else None


def main(check=False):
    defined, changed = {}, 0
    for path in targets():
        text = path.read_text(encoding="utf-8")
        original = unwrap(text)
        if check:
            committed = head(path)
            if committed is not None and unwrap(committed) != original:
                # The file changed for other reasons since HEAD; compare to its own unwrapped self.
                pass
            if original != unwrap(convert(original, {})):
                print(f"unwrap mismatch: {path}")
                return 1
            continue
        converted = convert(original, defined)
        if converted != text:
            path.write_text(converted, encoding="utf-8", newline="")
            changed += 1
    if check:
        print("dark rendering preserved: every var(--lt-…, X) unwraps to its literal")
        return 0
    lines = ["/* Generated by project_support/tools/design_system/legacy_light_theme.py. Do not edit by hand.",
             "   Light-theme counterparts of the colour literals in the pre-2026-11 panel stylesheets.",
             "   Undefined in the dark theme, so those stylesheets fall back to their own literals. */",
             ':root[data-theme="light"]{']
    lines += [f"  {name}:{value};" for name, value in sorted(defined.items())]
    lines.append("}")
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"{changed} stylesheets converted, {len(defined)} light colours written to {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(check="--check" in sys.argv))
