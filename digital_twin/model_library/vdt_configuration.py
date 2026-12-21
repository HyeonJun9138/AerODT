"""VehicleTwin's numeric KP-2 model configuration, read from the versioned aircraft package."""

from copy import deepcopy
from functools import lru_cache
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import shutil
import xml.etree.ElementTree as ET

from digital_twin.model_library.vdt_kp2 import PACKAGE, PROFILES, Table


# XML paths and input units. All baseline values come from the selected aircraft.
FIELDS = {
    "mass": ("airframe", "mass_balance/emptywt", "공허 질량", "kg", 0.01, 100000),
    "area": ("airframe", "metrics/wingarea", "날개 면적", "m²", 0.001, 1000),
    "kv": ("motor", "kv", "속도 상수", "rpm/V", 0.001, 10000),
    "kt": ("motor", "kt", "토크 상수", "N·m/A", 0.0001, 100),
    "winding_r": ("motor", "resistance", "권선 저항", "Ω", 0.000001, 10),
    "peak_current": ("motor", "current_peak", "피크 전류", "A", 0.01, 5000),
    "inverter_current": ("inverter", "CurrentMax", "인버터 최대 전류", "A", 0.01, 5000),
    "inverter_voltage": ("inverter", "VoltageMax", "인버터 최대 전압", "V", 0.01, 2000),
    "inverter_r": ("inverter", "Resistance", "인버터 저항", "Ω", 0.000001, 10),
    "prop_ixx": ("propeller", "ixx", "회전 관성", "kg·m²", 0.000001, 100),
    "soc": ("battery", "soc", "초기 충전율", "0–1", 0, 1),
    "capacity": ("battery", "cell/capacity", "셀 용량", "Ah", 0.01, 1000),
    "cell_r": ("battery", "cell/resistance", "셀 내부 저항", "Ω", 0.000001, 1),
    "cutoff": ("battery", "cell/cutoffvoltage", "셀 차단 전압", "V", 0.1, 5),
}
COMPONENT_PATHS = {"motor": "propulsion/engine", "propeller": "propulsion/engine/thruster", "battery": "propulsion/battery"}
MAX_CELLS = 100000


def _aircraft(model):
    if not isinstance(model, str) or model not in PROFILES:
        raise ValueError("KP-2 기체를 선택하세요.")
    return Path("aircraft") / model / (model + ".xml")


def _documents(model):
    files = {"airframe": _aircraft(model)}
    aircraft = ET.parse(PACKAGE / files["airframe"]).getroot()
    roots = {"airframe": aircraft}
    for group, path in COMPONENT_PATHS.items():
        files[group] = Path("engine") / (aircraft.find(path).get("file") + ".xml")
        roots[group] = ET.parse(PACKAGE / files[group]).getroot()
    return files, roots


def _coefficients(aircraft):
    return {f.get("name").rsplit("/", 1)[-1]: f for f in aircraft.findall("aerodynamics/function")}


def _field_nodes(roots, group, path):
    if group == "inverter":
        return roots["airframe"].findall("propulsion/engine/esc/" + path)
    return [roots[group].find(path)]


def _grid(node):
    if node.tag == "value":
        return {"rows": [], "columns": [], "values": [[float(node.text)]]}
    table = Table(node)
    return {"rows": table.grid, "columns": table.cols, "values": table.values}


def _aero_node(function):
    table = function.find("table")
    return table if table is not None else function.find("value")


@lru_cache(maxsize=2)
def describe_model(model):
    files, roots = _documents(model)
    aircraft = roots["airframe"]
    fields = {key: dict(group="motor" if group == "inverter" else group, label=label, unit=unit, min=lo, max=hi,
                        value=float(_field_nodes(roots, group, path)[0].text))
              for key, (group, path, label, unit, lo, hi) in FIELDS.items()}
    functions = _coefficients(aircraft)
    aero = {key: _grid(_aero_node(fn)) for key, fn in functions.items()}
    axes = {key: {axis.get("lookup", "row"): axis.text.strip() for axis in fn.findall("table/independentVar")}
            for key, fn in functions.items()}
    prop = roots["propeller"]
    equipment = {node.get("name"): _grid(node) for node in prop.findall("table") if node.get("name") in ("C_THRUST", "C_POWER")}
    equipment["V_oc"] = _grid(roots["battery"].find("cell/table"))
    return dict(model=model, package=PACKAGE.name, name=PROFILES[model]["name"], fields=fields,
                files={key: path.as_posix() for key, path in files.items()},
                sensors=[node.get("file") for node in aircraft.findall("system") if node.get("file")],
                span_m=float(aircraft.findtext("metrics/wingspan")), chord_m=float(aircraft.findtext("metrics/chord")),
                inertia_kg_m2={axis: float(aircraft.findtext("mass_balance/" + axis)) for axis in ("ixx","iyy","izz","ixy","ixz","iyz")},
                inverter=aircraft.find("propulsion/engine/esc").get("file"), rotors=len(aircraft.findall("propulsion/engine")),
                equipment=equipment, axes=axes,
                aerodb=dict(format="aerodt.aerodb.v1", name=PROFILES[model]["name"], coefficients=aero))


def _number(value, lo, hi):
    if type(value) not in (float, int) or not lo <= value <= hi or not math.isfinite(value):
        raise ValueError(f"숫자 범위를 확인하세요 ({lo:g} ~ {hi:g}).")
    return value


def _validate_db(db, reference):
    if (not isinstance(db, dict) or set(db) != {"format", "name", "coefficients"} or db["format"] != "aerodt.aerodb.v1"
            or not isinstance(db["name"], str) or not 1 <= len(db["name"].strip()) <= 80):
        raise ValueError("이름과 형식이 있는 AeroDB v1 JSON 파일이 필요합니다.")
    grids = db["coefficients"]
    if not isinstance(grids, dict) or grids.keys() != reference.keys():
        raise ValueError("AeroDB의 기본 공력·조종면·감쇠 계수 목록을 확인하세요.")
    total = 0
    for key, grid in grids.items():
        if not isinstance(grid, dict) or set(grid) != {"rows", "columns", "values"}:
            raise ValueError(f"{key} 격자 형식을 확인하세요.")
        for axis in ("rows", "columns"):
            ticks = grid[axis]
            if (not isinstance(ticks, list) or (not reference[key][axis] and len(ticks) != 0)
                    or (reference[key][axis] and not 2 <= len(ticks) <= 361)):
                raise ValueError(f"{key} 축의 차원과 길이를 확인하세요.")
            for tick in ticks:
                _number(tick, -180, 180)
            if any(a >= b for a, b in zip(ticks, ticks[1:])):
                raise ValueError(f"{key} 축의 각도는 오름차순이어야 합니다.")
        height, width = max(1, len(grid["rows"])), max(1, len(grid["columns"]))
        total += height * width
        if total > MAX_CELLS or not isinstance(grid["values"], list) or len(grid["values"]) != height:
            raise ValueError(f"{key} 격자 크기를 확인하세요.")
        for row in grid["values"]:
            if not isinstance(row, list) or len(row) != width:
                raise ValueError(f"{key} 열 개수를 확인하세요.")
            for value in row:
                _number(value, -10000, 10000)


def resolve_setup(model, raw=None):
    """Check a recipe and resolve both the preview and the materialized package from it."""
    _aircraft(model)
    base = describe_model(model)
    if raw is None:
        raw = {"version": 1, "model": model}
    if (not isinstance(raw, dict) or type(raw.get("version")) is not int or raw["version"] != 1 or raw.get("model") != model
            or raw.keys() - {"version", "model", "aero", "values", "edits", "aerodb"}):
        raise ValueError("선택한 기체와 구성 파일의 기체 및 버전을 확인하세요.")
    source = raw.get("aero", model)
    _aircraft(source)
    db = describe_model(source)["aerodb"]
    if "aerodb" in raw:
        _validate_db(raw["aerodb"], db["coefficients"])
        db = raw["aerodb"]
    values, edits = raw.get("values", {}), raw.get("edits", {})
    if not isinstance(values, dict) or values.keys() - FIELDS.keys() or not isinstance(edits, dict):
        raise ValueError("구성의 항목 이름을 확인하세요.")
    for key, value in values.items():
        _number(value, *FIELDS[key][-2:])
    tables = {**db["coefficients"], **base["equipment"]}
    if edits.keys() - tables.keys():
        raise ValueError("계수표 이름을 확인하세요.")
    for key, changes in edits.items():
        if not isinstance(changes, dict):
            raise ValueError(f"{key} 변경값의 형식을 확인하세요.")
        grid = tables[key]
        if len(changes) > len(grid["values"]) * len(grid["values"][0]):
            raise ValueError(f"{key} 변경값이 격자 크기를 초과합니다.")
        for cell, value in changes.items():
            if not isinstance(cell, str) or not re.fullmatch(r"(0|[1-9][0-9]{0,2}),(0|[1-9][0-9]{0,2})", cell):
                raise ValueError(f"{key} 셀 위치를 확인하세요.")
            row, col = map(int, cell.split(","))
            if row >= len(grid["values"]) or col >= len(grid["values"][row]):
                raise ValueError(f"{key} 셀이 선택한 표 범위를 벗어났습니다.")
            _number(value, -10000, 10000)
        if changes:
            grid = tables[key] = deepcopy(grid)
            for cell, value in changes.items():
                row, col = map(int, cell.split(","))
                grid["values"][row][col] = value
    if tables["C_THRUST"]["values"][0][0] <= 0:
        raise ValueError("정지 상태 프로펠러 추력계수는 양수여야 합니다.")
    recipe = dict(version=1, model=model, aero=source, values=values, edits=edits)
    if "aerodb" in raw:
        recipe["aerodb"] = db
    encoded = json.dumps(recipe, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    receipt = dict(revision=sha256(PACKAGE.name.encode() + b"\0" + encoded).hexdigest(), model=model,
                   package=PACKAGE.name, aero_name=db["name"], aero_source=source,
                   mass_kg=values.get("mass", base["fields"]["mass"]["value"]),
                   field_edits=len(values), cell_edits=sum(map(len, edits.values())), imported="aerodb" in recipe)
    return recipe, tables, receipt


def _write_grid(node, grid):
    if node.tag == "value":
        node.text = str(grid["values"][0][0])
        return
    lines = [" ".join(map(str, grid["columns"]))] if grid["columns"] else []
    lines.extend(" ".join(map(str, [tick, *row])) for tick, row in zip(grid["rows"], grid["values"]))
    node.find("tableData").text = "\n" + "\n".join(lines) + "\n"


def materialize(resolved, directory):
    """Default runs read the original files. Custom runs own an independent set of numeric XML inputs."""
    recipe, tables, _ = resolved
    model, source = recipe["model"], recipe["aero"]
    swap = source != model or "aerodb" in recipe
    if not swap and not recipe["values"] and not recipe["edits"]:
        return PACKAGE
    files, roots = _documents(model)
    for key, value in recipe["values"].items():
        group, path = FIELDS[key][:2]
        for node in _field_nodes(roots, group, path):
            node.text = str(value)
    for key, fn in _coefficients(roots["airframe"]).items():
        if swap or key in recipe["edits"]:
            _write_grid(_aero_node(fn), tables[key])
    for key in ("C_THRUST", "C_POWER", "V_oc"):
        if key in recipe["edits"]:
            node = roots["battery"].find("cell/table") if key == "V_oc" else roots["propeller"].find(f"table[@name='{key}']")
            _write_grid(node, tables[key])
    directory.mkdir(parents=True, exist_ok=False)
    shutil.copytree(PACKAGE / "systems", directory / "systems")
    for group, path in files.items():
        target = directory / path
        target.parent.mkdir(parents=True, exist_ok=True)
        ET.ElementTree(roots[group]).write(target, encoding="utf-8", xml_declaration=True)
    return directory
