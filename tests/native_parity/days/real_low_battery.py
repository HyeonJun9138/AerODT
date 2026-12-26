"""A small fleet that starts the day with little in the batteries, a pilot policy as the program passes it, no predicted arrivals."""
SCHEDULE = 'real'
PHYSICAL = True
POLICY = {'psu': {'predictive_arrivals': False}}
MINUTES = 60
FLEET = 24


def given(arguments):
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = [row['aircraft_id'] for row in first]
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    arguments['initial_soc'] = {name: (35., 55., 80.)[place % 3] for place, name in enumerate(names)}
    return arguments
