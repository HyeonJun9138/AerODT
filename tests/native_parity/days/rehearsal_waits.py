"""The day without flight models, landings suddenly far apart: holds, gate changes and waiting taxis of the rehearsal."""
SCHEDULE = 'real'
MINUTES = 60
FROM_S, FOR_S, SPACING_S = 600., 1200., 420.


def act(engine, now, note):
    tuning = engine.psu.tuning
    wanted = SPACING_S if FROM_S <= now-engine.opens_s < FROM_S+FOR_S else 90.
    if tuning.landing_separation_s != wanted:
        tuning.landing_separation_s = wanted
        note('landing separation', wanted)
