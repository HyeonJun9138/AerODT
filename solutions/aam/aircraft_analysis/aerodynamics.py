"""The model a design flies with: the formulas, or what AVL has once found for exactly this shape.

Nobody chooses. As soon as AVL has looked at a shape, every flight, tuning and picture of it uses its values
(`aerodynamics` beside the numbers of the design, which native calculations read). The solution belongs to the shape: a new
name, colour or controller setting keeps it, another span loses it. It is never saved with a design; a flight plan takes it
along (solutions/aam/integrated_operations/mission/flight_planning.py), so a plan flies again as it was planned.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/aerodynamics.hpp lays both sides open.
"""
from hashlib import blake2s
import json
import logging

from foundation.native import load
from models.packages.electric_lab.design import report
from solutions.aam.aircraft_design import desain

_native = load("aerodynamics")
log = logging.getLogger(__name__)

SETTINGS = ("response", "damping", "velocity_gain", "tilt_rate")
NO_SHAPE = {"name", "skin", "accent", "body_style", "blade_set", "aerodynamics", *SETTINGS}


def shape_key(d):
    """The same for two designs that AVL cannot tell apart."""
    shape = {name: d[name] for name in sorted(d) if name not in NO_SHAPE}
    return blake2s(json.dumps(shape, allow_nan=False).encode(), digest_size=12).hexdigest()


def settings_of(d):
    return [d[name] for name in SETTINGS]


def with_solution(d, solution):
    return dict(d, aerodynamics=solution) if solution else d


def _flies(d, terms):
    """AVL also balances shapes nobody could fly, the elevator far beyond its stop and the lift ending in drag: native
    calculations refuse such a solution. Asking again would find the same, so it is kept as no balance."""
    try:
        report(with_solution(d, terms))
    except ValueError as error:
        log.info("AVL's balance is refused: %s", error)
        return False
    return True


class LatticeShelf:
    """The solutions of this installation. No name, owner or design is in them."""

    def __init__(self, records):
        self.records = records
        self._seen = {}  # a solution of a shape never changes

    def rows(self, designs):
        """What is known of each shape: {key: {"stamp", "terms", "modes"}}; `terms` is None where AVL found no balance."""
        keys = {shape_key(d) for d in designs if d["area_m2"]}
        unknown = keys.difference(self._seen)
        if unknown:
            self._seen.update(self.records.aerodynamics(unknown, desain.LATTICE))
        return {key: self._seen[key] for key in keys if key in self._seen}

    def solution(self, d):
        """What native calculations take for this shape, None as long as the formulas fly."""
        row = self.rows([d]).get(shape_key(d))
        return dict(row["terms"], stamp=row["stamp"]) if row and row["terms"] else None

    def flown(self, d):
        return with_solution(d, self.solution(d))

    def model(self, d):
        """What a result of a flight was flown with."""
        solution = self.solution(d)
        return dict(source="avl" if solution else "formula", stamp=solution["stamp"] if solution else None)

    def look(self, d):
        """Let AVL look at this shape unless it has. The reason when the formulas have to do."""
        if reason := self.obstacle(d):
            return reason
        if shape_key(d) not in self.rows([d]):
            try:
                found = desain.lattice(d)
            except (ValueError, BlockingIOError, KeyError, TypeError):
                log.warning("AVL gave no solution", exc_info=True)
                return "failed"
            self._keep(d, found if found and _flies(d, found["terms"]) else dict(terms=None, modes=None))
        return self.obstacle(d)

    def obstacle(self, d):
        """Why AVL cannot fly this design, None when it does or has not been asked."""
        if not d["area_m2"]:
            return "no_wing"
        if row := self.rows([d]).get(shape_key(d)):
            return None if row["terms"] else "no_trim"
        if "wing" in report(d)["warnings"]:
            return "no_trim"
        return None if desain.installation() else "no_solver"

    def _keep(self, d, found):
        text = json.dumps(found, sort_keys=True, allow_nan=False)
        self.records.keep_aerodynamics(shape_key(d), blake2s(text.encode(), digest_size=6).hexdigest(), desain.LATTICE, text)

    def lay_open(self, d, rho, reason=None):
        """The block `model` of an examination: both sides, and which of them flies."""
        row = self.rows([d]).get(shape_key(d))
        flies = bool(row and row["terms"])
        return dict(source="avl" if flies else "formula", reason=None if flies else reason or self.obstacle(d),
                    stamp=row["stamp"] if flies else None, shape=shape_key(d),
                    **_native.model(self.flown(d), rho), modes=row["modes"] if flies else None)
