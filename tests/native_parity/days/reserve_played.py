"""The rules of the arrivals that run low in a day somebody plays on the screen: `reserve_played-1` to `reserve_played-4`.

Only the plan and the rules, so session_day.py can fly it too:
    session_day.py reserve_played-1 --only opened running_low flown_by_hand put_away --minutes 45 --same-values
Without predictions, in the fourth one, nobody is sure to get another pad: leave out `running_low` there.
"""
NUMBER = globals().get('NUMBER', 1)  # day.py puts it here before this file runs
SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 30
POLICY = {1: {'psu': {'arrival_sequence_policy': 'reserve', 'entry_spacing_s': 90., 'approach_capacity': 6.}},
          2: {'psu': {'entry_spacing_s': 60., 'departure_fato_reserve_ratio': 0.}, 'pilot': {'arrival_request_lead_s': 900.}},
          3: {'psu': {'assume_mixed_separated': False, 'assume_distinct_fatos_separated': False}},
          4: {'psu': {'predictive_arrivals': False}, 'pilot': {'traffic_horizontal_m': 180.}}}[NUMBER]
