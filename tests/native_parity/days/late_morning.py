"""The example day three hours later, flown with advance(): it runs across 09:06, where adding .2 s again and again begins to round the other way.

`advance` puts the end of a call right again when the last addition misses it (scenario_engine.py 989-990). On a day that opens at 06:30
that is never needed within the first two hours, so no other day flies it.
"""
CLOCK = 'advance'
MINUTES = 12
LATER_S = 9000          # opens at 09:00, six minutes before 2**15 s
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')


def clock(second):
    return f'{int(second)//3600:02d}:{int(second)//60 % 60:02d}:{int(second) % 60:02d}'


def given(arguments):
    schedule = arguments['schedule']
    window = dict(schedule['window'], start_s=schedule['window']['start_s']+LATER_S, end_s=schedule['window']['end_s']+LATER_S)
    window.update(start=clock(window['start_s']), end=clock(window['end_s']))
    arguments['schedule'] = dict(
        schedule, window=window,
        aircraft=[dict(row, first_off_block_s=row['first_off_block_s']+LATER_S) for row in schedule['aircraft']],
        flights=[dict(row, **{name: row[name]+LATER_S for name in TIMES if row.get(name) is not None}) for row in schedule['flights']])
    return arguments
