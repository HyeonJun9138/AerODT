"""Reserve the NAV guidance line even with all four neighbours and the hold controls present."""

from pathlib import Path
from urllib.parse import urlsplit

import pytest

ROOT = Path(__file__).resolve().parents[2]
PAGE = """<!doctype html><html lang="ko" data-theme="dark"><head>
<meta charset="utf-8">
<link rel="stylesheet" href="/platform/web/design_system/tokens.css">
<link rel="stylesheet" href="/platform/web/design_system/base.css">
<link rel="stylesheet" href="/platform/web/styles.css">
<link rel="stylesheet" href="/platform/web/cockpit_avionics.css">
<link rel="stylesheet" href="/platform/web/cockpit_console.css"></head>
<body><script type="module">
import {CockpitPanel} from '/solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {CockpitConsole} from '/solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
const p = new CockpitPanel({document}), keys = new CockpitConsole({document});
p.navAutopilot.append(keys.autopilotButton, keys.holdAltitudeButton, keys.holdPositionButton);
document.body.append(p.root);
p.open();
window.panel = p;
</script></body></html>"""


@pytest.fixture(scope="module")
def nav_page():
    playwright = pytest.importorskip("playwright.sync_api")
    with playwright.sync_playwright() as pw:
        for options in ({}, {"channel": "chrome"}, {"channel": "msedge"}):
            try:
                browser = pw.chromium.launch(**options)
                break
            except playwright.Error:
                continue
        else:
            pytest.skip("A Chromium browser is required")
        page = browser.new_page(viewport={"width": 1920, "height": 1080})

        def serve(route):
            path = urlsplit(route.request.url).path
            if path == "/":
                return route.fulfill(content_type="text/html; charset=utf-8", body=PAGE)
            file = ROOT / (path.replace("/visualization/", "/visualization/web/", 1).lstrip("/"))
            types = {".js": "text/javascript", ".css": "text/css"}
            if file.suffix not in types or not file.is_file() or not file.resolve().is_relative_to(ROOT):
                return route.fulfill(status=404, body="")
            return route.fulfill(content_type=types[file.suffix], body=file.read_bytes())

        page.route("**/*", serve)
        page.goto("http://example.test/")
        page.wait_for_function("!!window.panel")
        yield page
        browser.close()


MEASURE = """([controls, ground, count]) => {
  const p = window.panel, air = {entity_id:'own', latitude_deg:37, longitude_deg:127,
    altitude_m:100, heading_deg:204, orientation_source:'attitude'};
  const nearby = Array.from({length:count}, (_,i)=>({entity_id:'AAL'+i,
    latitude_deg:37.4+i*.02, longitude_deg:127, altitude_m:11000-i*100}));
  const mission = {origin_name:'마곡',origin_id:'VP015',destination:'성수',destination_id:'VP009',
    route_points:[air,{latitude_deg:36.8,longitude_deg:126.9}],
    surface:{name:'마곡',gate:'G1',fato:'F1',planned:true}};
  p.groundMode=ground;
  p.lastPaint=-Infinity;
  p.update({entity:air,mission,nearby},performance.now());
  for(const key of p.navAutopilot.children)key.hidden=!controls;
  if(ground)p.navStatus.textContent='노랑: 배정 경로, 이동 허가 대기, 주황: 점유';
  const col=p.guidanceText.parentElement, guides=p.guidanceText, status=p.navStatus;
  const lines=[...col.children].filter(n=>n.offsetHeight>0);
  return {word:guides.textContent, h:guides.offsetHeight, need:guides.scrollHeight,
    clipped:lines.filter(n=>n.scrollWidth>n.clientWidth+1 || n.scrollHeight>n.clientHeight+1).map(n=>n.className),
    contacts:p.trafficRows.filter(r=>r.offsetHeight>0).length,
    end:status.getBoundingClientRect().bottom-col.getBoundingClientRect().bottom,
    controls:p.navAutopilot.offsetHeight};
}"""


@pytest.mark.parametrize("controls", [True, False])
@pytest.mark.parametrize("ground", [True, False])
@pytest.mark.parametrize("count", [4, 0])
def test_nav_keeps_the_course_and_traffic_readable(nav_page, controls, ground, count):
    layout = nav_page.evaluate(MEASURE, [controls, ground, count])
    assert "XTK" in layout["word"], layout
    assert layout["h"] >= max(20, layout["need"]), layout
    assert layout["contacts"] == count, layout
    assert not layout["clipped"] and layout["end"] <= .5, layout
    assert (layout["controls"] > 0) == controls, layout


def test_projected_displays_keep_native_text_and_the_buttons_work_while_dimmed(nav_page):
    result = nav_page.evaluate("""() => {
      const n = panel.screens.nav, key = n.querySelector('[data-action=brightness-nav]');
      const before = getComputedStyle(n).filter;
      const selected = key.getBoundingClientRect();
      const widths = [n, panel.guidanceText].map(e => e.clientWidth);
      const at = () => document.elementFromPoint(selected.x + selected.width/2, selected.y + selected.height/2);
      at().click();
      const shade = getComputedStyle(n,'::before');
      const output = [before, getComputedStyle(n).filter, Number(shade.opacity), shade.pointerEvents,
        key.contains(at()), widths, [n, panel.guidanceText].map(e => e.clientWidth)];
      key.click();key.click();
      return output;
    }""")
    assert result[:5] == ["none", "none", .25, "none", True], result
    assert result[5] == result[6]


def test_inactive_hold_controls_use_a_dimmer_ink_without_a_blurry_opacity_layer(nav_page):
    nav_page.evaluate(MEASURE, [True, False, 4])
    inactive, active = nav_page.evaluate("""() => {
      const key = panel.navAutopilot.firstElementChild, original = key.disabled;
      key.style.transition = "none";
      const ink = () => [getComputedStyle(key).opacity, getComputedStyle(key).color];
      key.disabled = true;
      const off = ink();
      key.disabled = false;
      const on = ink();
      key.disabled = original;
      key.style.removeProperty("transition");
      return [off, on];
    }""")
    assert inactive[0] == active[0] == "1"
    assert inactive[1] != active[1]


def test_long_course_and_north_up_fit_the_nav_column(nav_page):
    nav_page.evaluate(MEASURE, [True, False, 4])
    result = nav_page.evaluate("""() => {
      const p=panel, controls=p.groundButton.parentNode, line=p.guidanceText;
      p.groundButton.textContent='AIR / show ground';
      p.rangeButton.textContent='500 m';
      p.orientationButton.textContent='NORTH UP';
      line.textContent='PLAN 204° XTK 0 m ON PATH';
      const spare = () => line.clientWidth - line.scrollWidth;
      const native = spare();
      line.style.fontFamily='sans-serif';
      const fallback = spare();
      line.style.removeProperty('font-family');
      return [controls.clientWidth-controls.scrollWidth, native, fallback];
    }""")
    assert min(result) >= 0, result
