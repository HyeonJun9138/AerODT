"""Every crossing of an arrival and a departure is checked instead of being taken for separated."""
SCHEDULE = 'real'
PHYSICAL = True
POLICY = {'psu': {'assume_mixed_separated': False, 'assume_distinct_fatos_separated': False}}
MINUTES = 10
