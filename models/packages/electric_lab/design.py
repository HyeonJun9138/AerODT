"""Versioned parametric electric aircraft. SI units. Geometry in forward, right, up about the body midpoint.

Calculated in C++: include/aerodt/models/electric_lab/design.hpp says what a design is and what follows from its numbers. Here
family.json is read, and the wording of what a designer typed is looked at.
"""
from functools import lru_cache
import json
from pathlib import Path
import re

from foundation.native import load

_native = load("design")
G, RHO = _native.G, _native.RHO
VISUAL_PARTS = _native.VISUAL_PARTS
air_density = _native.air_density
geometry = _native.geometry
coefficients = _native.coefficients
power_limits = _native.power_limits
report = _native.report


@lru_cache(maxsize=1)
def family():
    return json.loads(Path(__file__).with_name("family.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def rules():
    """The family as native calculations take it."""
    return _native.DesignFamily(family())


def design(raw):
    if not isinstance(raw, dict):
        raise ValueError("기체 설계값을 확인하세요.")
    book = family()
    if set(raw).difference(book["limits"], VISUAL_PARTS, {"name", "airframe", "skin", "accent", "shell"}):
        raise ValueError("알 수 없는 설계 항목입니다.")
    if not isinstance(raw.get("airframe"), str) or raw["airframe"] not in book["layouts"]:
        raise ValueError("비행 형태를 선택하세요.")
    if not isinstance(raw.get("name"), str) or not re.fullmatch(r"[\w .·+\-]{1,32}", raw["name"].strip()):
        raise ValueError("기체명은 한글, 영문, 숫자, 공백, . + - _ 등 32자 이내로 입력하세요.")
    drawn = {**book["defaults"], **raw, "name": raw["name"].strip()}
    for k in ("skin", "accent"):
        c = drawn.get(k)
        if not isinstance(c, str) or not re.fullmatch("#[0-9a-fA-F]{6}", c):
            raise ValueError("도장 색상을 확인하세요.")
        drawn[k] = c.lower()
    return rules().checked(drawn)


def presets():
    return [{**p, "design": design(p["design"])} for p in family()["presets"]]
