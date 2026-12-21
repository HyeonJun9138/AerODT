"""Air MUMT (전투기–무인 편대기 유무인 협업): the models an air teaming run is made of.

Visualization fidelity, with a little physics where the scenarios are about sensors and
jamming (each module's docstring states its formulas and constants):

- kinematics: point-mass flight within turn, climb and speed limits; routes, orbits, formation
  slots and pursuit.
- jamming: radar detection range under stand-off and self-protection noise jamming (with
  burn-through), datalink quality under jamming, GNSS jamming (J/S) and INS drift.
- geolocation: direction finding by the swarm, least-squares fix with its error radius.
- auction: task allocation rounds among the unmanned aircraft.
- terrain_masking: terrain lines of sight, horizon tables and the A* masked ingress plan.
- weapons: the weapon catalog, a shot's flyout and its probability of kill.
- scenario: reading a scenario and the phase machine.

The run that owns the state (digital_twin/runtime/mumt_air) is not here.
"""
