"""A VoloCity flight stays where the Python version flew it, before the plant was moved to C++.

The C++ adds products plainly, from left to right, while the Python left it to BLAS and LAPACK, whose last bits depend on
the processor. So the flights are not the same bit for bit: over this one they were at most 6.4e-9 m, 1.3e-8 deg and
1.6e-6 N per rotor apart. The numbers below are the original's (Python 3.12, numpy 2.5, 24 December 2026).
"""
import pytest

from engine.dynamics.multirotor.runtime import MultirotorRuntime

STEP_S, STEPS_PER_S = .04, 25
# seconds into the flight: north, east, altitude (m), roll, pitch, heading (deg), state of charge (%)
ORIGINAL = {
    12: (0.02494754576545311, 0.030003147112224272, 29.100711789461744,
         0.4050238252994522, 0.7251586613102996, 29.99704777988882, 99.47810806491944),
    24: (94.22922540875163, 31.085934990445065, 35.49306588189986,
         -1.273057488770392, -10.212290063853237, 30.01233160352356, 99.01452157274629),
    35: (290.43521350568477, 95.37639713748936, 35.45507722775919,
         1.738769579017131, -5.045493508267152, 29.99888887756452, 98.55121996017382),
    41: (399.6316040624069, 105.50360586643808, 35.46173457863712,
         -2.621615560119786, 8.645027064472703, 74.6169770886712, 98.31701281123443),
    50: (563.1373397269259, 14.466055132223357, 35.51555862917543,
         0.032132337377142356, 1.7168389144777398, 146.95925817993856, 97.94726063313026),
    65: (675.7743002414286, -73.1211005274285, 35.437542859160764,
         -0.7681402342394045, 0.14646554291060318, 150.02745195430063, 97.37990225152956),
    90: (676.1468157132953, -73.14021080338755, 0.0,
         0.011953970279306286, 0.010520852542213343, 149.95255274673744, 96.67747488088435),
}


def _command(seconds):
    """North, east, climb (m/s) and turn (deg/s): up, out in a turn, back to a hover, down."""
    if seconds < 12:
        return 0., 0., 3., 0.
    if seconds < 35:
        return 18., 6., 0., 0.
    if seconds < 50:
        return 18., -14., 0., 8.
    return (0., 0., 0., 0.) if seconds < 65 else (0., 0., -2., 0.)


def test_the_flight_is_the_original_one():
    with MultirotorRuntime('volocity', heading_deg=30., wind_ned_mps=(6., -4., 0.), wind_profile='veer') as runtime:
        for second in range(90):
            if second == 40:
                runtime.set_failed_rotors([3])
            for step in range(second*STEPS_PER_S, (second + 1)*STEPS_PER_S):
                seen = runtime.step(*_command(step*STEP_S), STEP_S)
            if second + 1 in ORIGINAL:
                flown = [seen[name] for name in ('north_m', 'east_m', 'altitude_m', 'roll_deg', 'pitch_deg', 'heading_deg')]
                flown.append(seen['multirotor']['battery']['soc_pct'])
                assert flown == pytest.approx(ORIGINAL[second + 1], rel=0, abs=1e-6), f'after {second + 1} s'
