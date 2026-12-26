"""Crossings of arrivals and departures are checked and gates are given before touchdown: a waiting arrival may hold a departure back.

Only with both rules together does the engine ask whether a waiting arrival goes first (psu_sequencing.py 630-650): with
arrivals and departures taken for separated it hands over no arrival at all, and with the gate given after touchdown an
arrival in the air has no stand, which ends the question. Without operators, as real_early_gates.
"""
SCHEDULE = 'real'
PHYSICAL = True
OPERATORS = False
POLICY = {'psu': {'assign_gate_after_touchdown': False, 'assume_mixed_separated': False, 'assume_distinct_fatos_separated': False}}
MINUTES = 10
