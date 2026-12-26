"""Production-size deterministic controller study. One process per saved revision.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/qualification.hpp says what flies and how the settings are chosen.
"""
from foundation.native import load
from models.packages.electric_lab.design import design
from .aerodynamics import with_solution

_native = load("qualification")
COUNT, FINALISTS, RUNS = _native.COUNT, _native.FINALISTS, _native.RUNS
SEARCH, HOLDOUT = _native.SEARCH, _native.HOLDOUT
proposal = _native.proposal
evaluate = _native.evaluate
study = _native.study


def main():
    import json
    import sys
    def send(data):
        print(json.dumps(data,allow_nan=False,default=lambda a:a.item(),separators=(",",":")),flush=True)
    asked = json.load(sys.stdin)
    # What AVL has found stands beside a design, never in it.
    send(dict(result=study(with_solution(design(asked["design"]),asked["aerodynamics"]),send)))


if __name__ == "__main__":
    main()
