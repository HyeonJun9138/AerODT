"""Gates given before touchdown, no vertiport operators: pads and stands of waiting arrivals are reviewed every tick.

With operators the Python reference stops with a TypeError as soon as the first review passes the resource check
(arrival_allocation.py 98 and 106), so this rule can only be compared without them.
"""
SCHEDULE = 'real'
PHYSICAL = True
OPERATORS = False
POLICY = {'psu': {'assign_gate_after_touchdown': False}}
MINUTES = 10
