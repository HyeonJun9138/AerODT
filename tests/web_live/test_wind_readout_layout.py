"""The weather and wind panel of a flight, laid out by a real browser while the server's own turbulence blows."""

from math import atan2, cos, degrees, hypot, radians, sin
from pathlib import Path

import pytest

from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import TurbulentWind

ROOT = Path(__file__).resolve().parents[2]
MOUNTS = {"/static/": ROOT / "platform/web", "/platform/web/": ROOT / "platform/web", "/solutions/": ROOT / "solutions",
          "/visualization/": ROOT / "visualization/web"}
TYPES = {".js": "text/javascript", ".css": "text/css"}
PAGE = """<!doctype html><html data-theme="dark"><head>
<link rel="stylesheet" href="/static/design_system/tokens.css">
<link rel="stylesheet" href="/static/design_system/base.css">
<link rel="stylesheet" href="/static/shell/app_sidebar.css">
<link rel="stylesheet" href="/solutions/aam/flight_simulation/ui/drone_studio.css"></head>
<body style="margin:0"><div class="drs-studio" style="display:flex;width:100vw;height:100vh"><div class="drs-stage"></div></div>
<script type="module">
import {weatherReadout} from '/platform/web/shell/weather_card.js';
window.readout = weatherReadout(document, () => {});
document.querySelector('.drs-stage').append(readout.button);
</script></body></html>"""
SHOW = """([rows, sticks, language, figures]) => {
  document.querySelector('.drs-studio').dataset.sticks = String(sticks);
  const box = readout.button, sizes = new Set(), sky = {name: language === 'en' ? 'Day' : '낮', visibility: '60 km'};
  box.style.fontVariantNumeric = figures;
  let outside = 0;
  for (const row of rows) {
    readout.update(row, sky, '', language, false);
    const b = box.getBoundingClientRect();
    sizes.add(b.width.toFixed(1) + 'x' + b.height.toFixed(1));
    for (const part of box.querySelectorAll('strong, span')) {
      const p = part.getBoundingClientRect();
      if (p.width) outside = Math.max(outside, p.right - b.right, b.left - p.left);
    }
  }
  return {sizes: [...sizes], outside};
}"""


def reading(north, east, down, profile):
    return dict(profile=profile, ned_mps=[north, east, down], speed_mps=hypot(north, east),
                from_deg=degrees(atan2(-east, -north)) % 360, up_mps=-down)


def gusts(speed, bearing, intensity, seed):
    base = (-speed * cos(radians(bearing)), -speed * sin(radians(bearing)), 0.0)
    field = TurbulentWind(base, intensity, seed)
    return [reading(*field.at_height(tick * 0.08, 60.0), "turbulence") for tick in range(1500)]


@pytest.fixture(scope="module")
def panel():
    playwright = pytest.importorskip("playwright.sync_api")
    with playwright.sync_playwright() as pw:
        engine = next((b for b in (pw.webkit, pw.chromium) if Path(b.executable_path).is_file()), None)
        if not engine:
            pytest.skip("Requires a Playwright WebKit or Chromium browser")
        browser = engine.launch()
        page = browser.new_page()

        def serve(route):
            path = route.request.url.split("example.test", 1)[1].split("?")[0]
            mount = next((name for name in MOUNTS if path.startswith(name)), None)
            if mount is None:
                return route.fulfill(content_type="text/html; charset=utf-8", body=PAGE)
            file = MOUNTS[mount] / path[len(mount):]
            if not file.is_file():
                return route.fulfill(status=404, body="")
            return route.fulfill(content_type=TYPES.get(file.suffix, "application/octet-stream"), body=file.read_bytes())

        page.route("**/*", serve)
        page.goto("http://example.test/")
        page.wait_for_function("window.readout")
        yield page
        browser.close()


# The unfolded and the folded phone, a phone on its side, a narrow window and a desktop.
@pytest.mark.parametrize("width, height, sticks", [(867, 617, True), (669, 817, True), (382, 626, True),
                                                   (844, 338, True), (640, 700, False), (1440, 848, False)])
@pytest.mark.parametrize("language", ["ko", "en"])
# A phone's own Korean font need not have digits of one width.
@pytest.mark.parametrize("figures", ["tabular-nums", "proportional-nums"])
def test_turbulence_never_resizes_the_wind_panel(panel, width, height, sticks, language, figures):
    panel.set_viewport_size({"width": width, "height": height})
    winds = gusts(3, 270, "moderate", 0) + gusts(9, 300, "severe", 23) + gusts(15, 225, "severe", 5) + gusts(0, 270, "light", 3)
    assert max(abs(wind["up_mps"]) for wind in winds) > 5 and max(wind["speed_mps"] for wind in winds) > 20
    shown = panel.evaluate(SHOW, [winds, sticks, language, figures])
    assert len(shown["sizes"]) == 1, shown["sizes"]
    assert shown["outside"] <= 0.5


@pytest.mark.parametrize("profile", ["gust", "veer"])
def test_gusts_never_resize_the_wind_panel(panel, profile):
    panel.set_viewport_size({"width": 382, "height": 626})
    winds = [reading(-speed * cos(radians(bearing)), -speed * sin(radians(bearing)), down if profile == "veer" else 0, profile)
             for speed in (3.0, 9.4, 10.6, 22.5) for bearing in range(0, 360, 5) for down in (-2.4, 0, 0.6)]
    shown = panel.evaluate(SHOW, [winds, True, "ko", "tabular-nums"])
    assert len(shown["sizes"]) == 1, shown["sizes"]


def test_a_steady_wind_keeps_no_empty_room(panel):
    panel.set_viewport_size({"width": 1440, "height": 848})
    panel.evaluate(SHOW, [[reading(0, 3, 0, "steady")], False, "ko", "tabular-nums"])
    spare = panel.evaluate("""() => [...document.querySelectorAll('.drs-air-line > strong')].map(part => {
      const words = document.createRange(); words.selectNodeContents(part);
      return part.getBoundingClientRect().width - words.getBoundingClientRect().width;
    })""")
    assert spare and max(spare) <= 0.5
