"""The example day of the repository without flight models: every aircraft walks its planned path.

A day file may set (all of them have the values shown when left out):

    SCHEDULE = 'example'      the day in data/simulation/examples/seoul_uam; 'real' is the operator's day of 107 aircraft
    PHYSICAL = False          True flies the flight models, as the program does
    GROUND_CONTROL = True     the seat that clears taxiing
    OPERATORS = True          the vertiport operators and their reports
    POLICY = None             {'psu': {'name': value}, ...} on top of the default rules
    MINUTES = 10              how long the comparison flies
    CLOCK = 'playback'        'advance' flies with the other clock, which also makes steps shorter than a tick
    TICK_S = .2               what the comparison counts in; .33 with 'advance' ends calls between ticks
    RESET_S = 0               after so many seconds the day is put back to its beginning and flown again

    def given(arguments):               change what the engine is made with
    def act(engine, now, note):         called before every call that moves the day; note(value, ...) is compared too
"""
MINUTES = 10
RECORD_MINUTES = 6
