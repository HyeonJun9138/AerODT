"""models/flight_schedule.py: the file of a day read, the day summed up and its aircraft placed."""
import csv
import io
import json
from pathlib import Path
from types import SimpleNamespace

# The text of a day decides its id and what a screen shows, so 4 and 4.0 are not the same here.
STRICT_NUMBERS = True
COMPARE_INPUTS = False  # `run` hands back what a call may have changed

REQUIRED = ("flight_plan_id", "aircraft_id", "seat_capacity", "passenger_count", "origin_vertiport_id", "destination_vertiport_id",
            "departure_stand_id", "departure_fato_id", "arrival_stand_id", "arrival_fato_id", "off_block_time", "flight_status")
OPTIONAL = ("scenario_id", "scenario_date", "aircraft_type_id", "aircraft_asset_id", "passenger_load_factor", "origin_vertiport_name",
            "destination_vertiport_name", "demand_hour", "departure_handoff_time", "touchdown_time", "in_block_time",
            "turnaround_complete_time", "lift_off_time", "airborne_time_sec", "block_time_sec", "off_block_to_departure_handoff_sec",
            "departure_handoff_to_touchdown_sec", "touchdown_to_in_block_sec", "departure_resource_wait_sec",
            "arrival_resource_wait_sec", "route_path", "route_waypoint_count", "required_departure_soc_pct")
CLOCKS = ("off_block_time", "lift_off_time", "departure_handoff_time", "touchdown_time", "in_block_time", "turnaround_complete_time")
NUMBERS = ("seat_capacity", "passenger_count", "demand_hour", "airborne_time_sec", "block_time_sec", "departure_resource_wait_sec",
           "arrival_resource_wait_sec", "route_waypoint_count", "required_departure_soc_pct")
PORTS = ("VP001", "VP002", "VP003", "VP010", "여의도", "V-é")
ASSETS = {2: ("projectairsim_airtaxi", "volocity", "x_57"), 4: ("kp2a", "joby_s4", "nasa_lift_cruise"), 6: ("amvlab_evtol",)}

ODD_CLOCKS = ("", " ", "07:30", "7:3", "7:30:00", "07:30:60", "07:60:00", "48:00", "47:59:59", "47:59", " +6: 0_0 ", "-1:00", "-0:30", "7:-1", "7:0:-1",
              "\u0660\u0667:\u0663\u0660", "07:30:00.5", "7:30:0:0", "7", ":", "::", "07:3a", "it's", "it's:\"5\"", "\t08:00\t", "\x1c08:00",
              "08:\x1f00", "\u300008:00\u2003", "08\xa0:00", "0x1:00", "1e1:00", "1__0:00", "_1:00", "1_:00", "\uff10\uff18:\uff10\uff10",
              "9" * 30 + ":00", "0" * 40 + "7:00", "9" * 5000 + ":00", "24:00:00", "00:00", "\x0008:00", "08:00\x00", "+ 6:00", "++6:00",
              "\x8508:00", "08:00\u200b", "\ufeff08:00", "8 :0 0", "\u0967\u0968:\u0969\u096a", "08:\U0001d7ce5", "a\nb:00", "\x7f:1",
              "\u00b2:00", "\u2168:00", "08:00\u2028", "x\u2028y:1", "\U0001f600:00", "\\:1", "\ue000:1", "\u0378:00")
ODD_NUMBERS = ("", " ", "4", "4.0", "4.9", "-1", "0", "0.0", "0.5", "-0.5", "nan", "inf", "-inf", "1e2", "1_0", " 4 ", "\u0664", "x", "4,5",
               "1e400", "-1e400", "1e-400", ".5", "5.", ".", "+4", "--4", "0x10", "1e", "infinity", "NaN", "4_", "_4", "1__0", "4\u00a0",
               "\x1c4", "\x1f6\x1c", "\u20074", "100", "100.1", "1e-9", "99.99999", "-3", "1_000.5", "1_0e1_0", "1._5", "1_.5", "1e_5",
               "1.5e+3", "1.5E-3", "e5", "+.5e1", "infinit", "+inf", "-nan", "+ 4", "4 4", "4\x00", "\u0661\u0662.\u0665",
               "3.5", "2.5", "1e15", "123456789012345678", "0.1", "1/2", "\uff14", "\u00bd", "0" * 400 + "4", "1" + "0" * 400, "4e0",
               "0.1e1", "1e+", "-.5", "-", "+", "4e-1_0", "1e5_", "-0", "-0.0", "\U0001d7d2", "\u30005\u3000", "7e", "6.7", "nan(1)", "4d", "4f", "1e0x")
NAMES = ("", " ", "서울", " 강남 역 ", "a,b", 'say "hi"', "line\nbreak", "cr\r\nlf", "\ufeffx", "\x00", "tab\tname", "é", "\U0001f681", " x ")
STATUS = ("ready", "", " ", " ready ", "cancelled", "arrival_unresolved", "READY", "보류")
EXTRAS = ("note", "", "  ", " remark ", "비고", "note", "a,b", "\ufeffid")
JSON_TEXTS = ('[]', '["a"]', '["a","b"]', '["a", ""]', '["a", " "]', '["a", 1]', 'null', 'true', '1', '"a"', '{}', '{"a": ["b"]}', '[', ']', '[1',
              '["a",', '["a" "b"]', '["a",]', '["a","b"] x', '["a","b"]]', "['a','b']", '["a\\', '["a\\x"]', '["a\\u12"]', '["a\\u12g4","b"]',
              '["\\ud800","b"]', '["\\ud83d\\ude81","b"]', '["\\ud800\\u0041","b"]', '["\\ud800\\u00zz","b"]', '["a\x01b","c"]', '["a\nb","c"]',
              '["a","b"', '[NaN, 1]', '[Infinity,-Infinity]', '[-]', '[-1.5e3, 0.5E-2]', '[1.]', '[01]', '[1e5, 1e]', '{"a"}', '{"a":}', '{"a":1,}',
              '{a:1}', '{"a":1 "b":2}', '{"a" 1}', '{', '{"', '{"a":1', '[true, false, null]', '[tru]', '[nul', 'NaN', 'nan', '\ufeff["a","b"]',
              '[ "a" , "b" ]', '[\t"a"\r\n,\n"b"]', '["a"\u00a0,"b"]', '[{"x":[1,2,{"y":"z"}]}, "b"]', '["\\/\\b\\f\\n\\r\\t\\"\\\\", "b"]',
              '["' + 'x' * 300 + '", "가나다"', '["가", "나" "다"]', '["\U0001f681","가" 1]', '-', '-Infinity', '-Infinit', '[-0, -0.0]', '"', '"\\', '"\\u',
              '"\\ud800\\', '"\\ud800\\u', '"\\ud800\\u1234', '"\\ud800\\udc00"', '"\\ud800\\udc0"', '"\\u1234"', '["a",\n  "b",\n  oops]',
              '[1' + '0' * 30 + ']', '["a", 1e999]', '[[["a"]]]', '["a","b"]\x0b', '["a","b"]\x00', '[\x00]', '["a\x7fb","c"]')
FUZZ = '[]{}",:\\u0041bfnrt/ \t\n\r-+.0129eEtruefalsnNaIityd8가\x00\x1f\U0001f681\u00a0\'x'


def cases(rng, count):
    # The recorded answers are those of the first cases, so one of each kind comes first and what takes long comes last.
    yield from (('flown', *call) for call in captured())  # real_day.py --call models.flight_schedule:initial_state ...
    yield from fixed()
    made = made_up(rng)
    for _ in range(300):
        yield next(made)
    yield from odd_cells()
    yield from large_files()
    yield from made


def made_up(rng):
    while True:
        what = rng.random()
        if what < .16:
            yield 'read', day_text(rng), options(rng)
        elif what < .22:
            yield 'mutilated', mutilated(rng, day_text(rng, rows=rng.randrange(1, 5))), options(rng)
        elif what < .27:
            yield 'aam', day_text(rng, assets=True), dict(options(rng), vertiports=decks(rng))
        elif what < .40:
            column = rng.choice((*CLOCKS, *NUMBERS))
            odd = ODD_CLOCKS if column in CLOCKS and rng.random() < .9 else ODD_NUMBERS
            text = rng.choice(odd)
            if rng.random() < .4:
                text = twisted(rng, text or '7', '0123456789:._+- eEinfa\u0660\u0669\uff19\u2009\x1c\x85\u200b\'"\\\x00가')
            yield 'cell', column, text
        elif what < .52:
            text = rng.choice(JSON_TEXTS)
            if rng.random() < .8:
                for _ in range(rng.randrange(1, 4)):
                    text = twisted(rng, text, FUZZ)
            yield 'route', text, rng.choice(('', '', '2', '2.0', '3', 'x', str(rng.randrange(0, 6))))
        elif what < .57:
            yield 'clock_seconds', rng.choice((rng.choice(ODD_CLOCKS), f'{rng.randrange(0, 50)}:{rng.randrange(0, 61):02d}:{rng.randrange(0, 61):02d}'))
        elif what < .63:
            yield 'clock_text', rng.choice((rng.randrange(-90000, 400000), rng.uniform(-90000, 200000), rng.randrange(0, 90000) + .5 - 1e-11,
                                            rng.randrange(0, 90000) + .5, rng.randrange(-9000, 0) + .5, rng.randrange(0, 90000) + .49999994, 1e15 + .5))
        elif what < .66:
            yield 'seat_class', rng.choice((rng.randrange(-3, 12), rng.uniform(-1, 9), str(rng.randrange(0, 9)), rng.random() < .5))
        elif what < .73:
            yield 'fleet', [record(rng, index) for index in range(rng.randrange(0, 14))]
        elif what < .79:
            rows = [record(rng, index) for index in range(rng.randrange(0, 9))]
            if rng.random() < .3:
                rows = [dict(row, off_block_s=row['off_block_s'] + rng.choice((0., .5))) for row in rows]
            yield 'window', rows
        elif what < .85:
            yield 'summary', hand_made(rng)
        elif what < .97:
            yield 'initial_state', hand_made(rng), stands(rng)
        else:
            yield 'day_record', *whole_day(rng)


def run(case):
    what, *given = case
    from models import flight_schedule
    if what in ('read', 'mutilated', 'aam'):
        return flight_schedule.read_schedule(given[0], **given[1])
    if what == 'cell':  # one flight with one odd cell
        row = dict(PLAIN, **{given[0]: given[1]})
        found = flight_schedule.read_schedule(written([row], tuple(row)))
        for flight in found['flights']:  # an hour like -1e40 is the last whole number there is
            flight['demand_hour'] = max(-2 ** 63, min(2 ** 63 - 1, flight['demand_hour']))
        return found
    if what == 'route':
        row = dict(PLAIN, route_path=given[0], route_waypoint_count=given[1])
        return flight_schedule.read_schedule(written([row], tuple(row)))
    if what == 'large':
        return flight_schedule.read_schedule(given[0] * given[1])
    if what == 'long':
        row = dict(PLAIN, note='가' * given[0])
        found = flight_schedule.read_schedule(written([row], tuple(row)))
        return len(found['flights'][0]['extra']['note'])
    if what == 'many':
        rows = [dict(PLAIN, flight_plan_id=f'F{index}') for index in range(given[0])]
        found = flight_schedule.read_schedule(written(rows, tuple(PLAIN)))
        return len(found['flights']), found['content_sha256'], found['window'], len(found['aircraft'])
    if what == 'example':
        text = Path(given[0]).read_text(encoding='utf-8')
        found = flight_schedule.read_schedule(text)
        return found, flight_schedule.summary(found), flight_schedule.initial_state(found)
    if what == 'wide':  # so many columns of so many names that nobody knows, every third with a blank in front of it
        columns, names = given
        head = [*PLAIN, *(' ' * (index % 3 // 2) + f'n{index % names}' for index in range(columns))]
        return flight_schedule.read_schedule('\n'.join(map(','.join, (head, [*PLAIN.values(), *map(str, range(columns))]))))
    if what == 'day_record':  # as C++ holds the day and writes it out again; in the reference a day is the dict it was
        day, given_as = given
        return flight_schedule._native.day_record(given_as) if hasattr(flight_schedule, '_native') else day
    if what == 'names':
        return {name: getattr(flight_schedule, name) for name in (
            'SCHEMA_VERSION', 'REQUIRED_COLUMNS', 'OPTIONAL_COLUMNS', 'TIME_COLUMNS', 'UNRESOLVED_STATUS', 'READY_STATUS', 'SEAT_CLASSES',
            'SEAT_CLASS_BY_SEATS', 'LARGEST_SEAT_CLASS', 'MAX_FLIGHTS', 'MAX_BYTES', 'DAY_SECONDS', 'ROLLOVER_SECONDS')}
    if what == 'same_class':
        return flight_schedule.seat_class(4) is flight_schedule.SEAT_CLASS_BY_SEATS[4], flight_schedule.LARGEST_SEAT_CLASS is flight_schedule.SEAT_CLASSES[-1]
    if what == 'fleet_twice':  # a generator is read once
        return flight_schedule.fleet(iter(given[0]))
    if what == 'flown':
        what, arguments, named = given
        given = rebuild(arguments)
        return getattr(flight_schedule, what)(*given, **rebuild(named)), given
    answer = getattr(flight_schedule, what)(*given)
    if what == 'window' and any(isinstance(row['off_block_s'], float) for row in given[0]):
        # Seconds that are whole come back as a whole number, also those of a row that says 25200.0.
        answer = {name: int(value) if value and isinstance(value, float) and value.is_integer() else value for name, value in answer.items()}
    return answer, given


# ---- a file ------------------------------------------------------------------------------------------------------

PLAIN = dict(flight_plan_id='F1', aircraft_id='A1', seat_capacity='4', passenger_count='3', origin_vertiport_id='VP001',
             destination_vertiport_id='VP002', departure_stand_id='G1', departure_fato_id='F1', arrival_stand_id='G2', arrival_fato_id='F2',
             off_block_time='07:00:00', lift_off_time='07:03:00', departure_handoff_time='07:04:00', touchdown_time='07:12:00',
             in_block_time='07:15:00', turnaround_complete_time='07:27:00', flight_status='ready')


def written(rows, columns, end='\r\n', quoting=csv.QUOTE_MINIMAL):
    out = io.StringIO(newline='')
    writer = csv.writer(out, lineterminator=end, quoting=quoting)
    writer.writerow(columns)
    for row in rows:
        writer.writerow([row.get(name, '') for name in columns])
    return out.getvalue()


def clock(seconds):
    """As a schedule writes it: past midnight the hours begin again."""
    return f'{seconds // 3600 % 24:02d}:{seconds % 3600 // 60:02d}:{seconds % 60:02d}'


def day_text(rng, rows=None, assets=False):
    columns = [*REQUIRED, *(name for name in OPTIONAL if rng.random() < (.95 if name in CLOCKS else .6)),
               *(rng.sample(EXTRAS, rng.randrange(0, 4)) if rng.random() < .3 else ())]
    if assets and 'aircraft_asset_id' not in columns:
        columns.append('aircraft_asset_id')
    if rng.random() < .5:
        rng.shuffle(columns)
    if rng.random() < .1:
        columns.insert(rng.randrange(0, len(columns)), rng.choice((*REQUIRED, *OPTIONAL)))
    if rng.random() < .03:
        columns.remove(rng.choice(REQUIRED))
    trouble = rng.choice((0, 0, .01, .03, .15))
    tails = []
    for index in range(rng.randrange(1, 6)):
        seats = rng.choice((2, 4, 4, 6))
        tails.append(dict(name=f'A{index}', seats=seats, at=rng.choice(PORTS), stand=f'G{rng.randrange(1, 5)}',
                          free=rng.randrange(6, 26) * 3600 + rng.randrange(0, 3600), asset=rng.choice(ASSETS[seats])))
    found = []
    for index in range(rows or rng.choice((1, 3, 8, 20))):
        tail = rng.choice(tails)
        away = rng.choice([name for name in PORTS if name != tail['at']])
        off = tail['free'] + rng.randrange(0, 900)
        marks = [off]
        for low, high in ((60, 300), (20, 80), (200, 900), (100, 300), (600, 900)):
            marks.append(marks[-1] + rng.randrange(low, high))
        stand = f'G{rng.randrange(1, 9)}'
        path = [f'fato:{tail["at"]}:F1', *(f'지점 {rng.randrange(1, 30)}' for _ in range(rng.randrange(0, 5))), f'fato:{away}:F2']
        row = dict(zip(CLOCKS, map(clock, marks)),
                   flight_plan_id=f'KP-{index:03d}', aircraft_id=tail['name'], seat_capacity=str(tail['seats']),
                   passenger_count=str(rng.randrange(0, tail['seats'] + 1)), origin_vertiport_id=tail['at'], destination_vertiport_id=away,
                   departure_stand_id=tail['stand'], departure_fato_id=f'F{rng.randrange(1, 4)}', arrival_stand_id=stand,
                   arrival_fato_id=f'F{rng.randrange(1, 4)}', flight_status=rng.choice(('ready',) * 8 + STATUS),
                   scenario_id=rng.choice(('', 'day-1')), scenario_date=rng.choice(('', '2026-12-24', ' 2026-12-25 ')),
                   aircraft_type_id=rng.choice(('', 'a4', 'kp', '  ')), aircraft_asset_id=tail['asset'] if assets and rng.random() < .8 else '',
                   passenger_load_factor=str(round(rng.random(), 4)), origin_vertiport_name=rng.choice(NAMES),
                   destination_vertiport_name=rng.choice(NAMES), demand_hour=str(marks[0] // 3600),
                   airborne_time_sec=str(marks[3] - marks[1]), block_time_sec=f'{marks[4] - marks[0]}.0',
                   departure_resource_wait_sec=rng.choice(('', '0', '12.5', '30')), arrival_resource_wait_sec=rng.choice(('', '0.0', '7')),
                   route_path=rng.choice(('', '', json.dumps(path, ensure_ascii=rng.random() < .3))),
                   route_waypoint_count=rng.choice(('', str(len(path)))), required_departure_soc_pct=rng.choice(('', '', '41.25', '96')))
        for name in columns:
            row.setdefault(name, rng.choice(NAMES))
            if rng.random() < trouble:
                row[name] = odd_cell(rng, name)
        found.append(row)
        if row['aircraft_id'] == tail['name']:
            tail.update(at=away, stand=stand, free=marks[5])
        if rng.random() < .02:
            tail['seats'] = rng.choice((2, 4, 6, 8))
    end = rng.choice(('\r\n', '\n'))
    text = written(found, columns, end, rng.choice((csv.QUOTE_MINIMAL, csv.QUOTE_MINIMAL, csv.QUOTE_ALL)))
    if rng.random() < .1:
        text = '\ufeff' * rng.randrange(1, 3) + text
    if rng.random() < .1:
        text = text.rstrip('\r\n')
    if rng.random() < .1:
        text = text.replace(end, end * 2, rng.randrange(1, 4))
    if rng.random() < .05:
        lines = text.split(end)
        lines[-2] = ','.join(lines[-2].split(',')[:rng.randrange(1, len(columns))])  # cells missing at the end
        text = end.join(lines)
    if rng.random() < .05:
        text = text.rstrip('\r\n') + ',more,"and more"' + end  # cells too many
    return text.encode('utf-8') if rng.random() < .15 else text


def odd_cell(rng, name):
    if name in CLOCKS:
        return rng.choice(ODD_CLOCKS)
    if name in NUMBERS:
        return rng.choice(ODD_NUMBERS)
    if name == 'route_path':
        return rng.choice(JSON_TEXTS)
    if name == 'flight_status':
        return rng.choice(STATUS)
    if name in ('origin_vertiport_id', 'destination_vertiport_id'):
        return rng.choice((*PORTS, '', ' ', ' VP001 ', 'VP999'))
    if name == 'flight_plan_id':
        return rng.choice(('', '  ', 'KP-000', ' KP-001 ', 'x'))
    if name == 'aircraft_id':
        return rng.choice(('', ' ', 'A0', ' A1 '))
    if name == 'aircraft_asset_id':
        return rng.choice(('', ' ', 'kp2a', 'unknown', ' joby_s4 ', 'amvlab_evtol'))
    return rng.choice(NAMES)


def twisted(rng, text, letters):
    at = rng.randrange(0, len(text) + 1)
    kind = rng.random()
    if kind < .4:
        return text[:at] + rng.choice(letters) + text[at:]
    if kind < .7:
        return text[:at] + text[at + 1:]
    if kind < .9:
        return text[:at] + rng.choice(letters) + text[at + 1:]
    return text[:at]


def mutilated(rng, text):
    if isinstance(text, bytes):
        at = rng.randrange(0, len(text))
        return text[:at] + bytes(rng.randrange(0, 256) for _ in range(rng.randrange(1, 4))) + text[at + rng.randrange(0, 3):]
    for _ in range(rng.randrange(1, 5)):
        text = twisted(rng, text, '"",,\n\r\n \x00\ufeffa1\x0b\x0c\u2028\x85\x1e')
    return text


def options(rng):
    given = {}
    kind = rng.random()
    if kind < .3:
        given['vertiports'] = [dict(id=name) for name in PORTS]
    elif kind < .4:
        given['vertiports'] = [SimpleNamespace(id=name) for name in rng.choice((PORTS, PORTS[:4]))]
    elif kind < .45:
        given['vertiports'] = [dict(id=name) for name in PORTS[:3]] + [{}, dict(id=''), dict(id=None), dict(id=7), SimpleNamespace(name='x')]
    elif kind < .5:
        given['vertiports'] = rng.choice((None, [], (), [{}], [dict(id=0)]))
    if rng.random() < .2:
        given['name'] = rng.choice(('', None, '하루', 'day,1'))
    if rng.random() < .2:
        given['schedule_id'] = rng.choice(('', None, 'S-1'))
    return given


def decks(rng):
    """Decks with their markings: most are large enough."""
    found = []
    for name in PORTS:
        size = rng.choice((8., 12., 14., 16., 18.))
        layout = dict(vehicle_d_m=size, dimensions=dict(vehicle_d_m=rng.choice((size, None, 0))) if rng.random() < .7 else None,
                      gates=[dict(id=f'G{index}', radius_m=round(size * .6, rng.choice((1, 2, 3)))) for index in range(1, rng.choice((3, 9, 9, 9)))],
                      fatos=[dict(id=f'F{index}', radius_m=round(size * .75, 2), tlof_radius_m=round(size * .415, 2)) for index in range(1, 4)])
        for part in ('vehicle_d_m', 'dimensions', 'gates', 'fatos'):
            if rng.random() < .1:
                del layout[part]
        if rng.random() < .05:
            layout = None
        found.append(rng.choice((dict(id=name, layout=layout),) * 9 + (dict(id=name),)))
    return found


# ---- records -----------------------------------------------------------------------------------------------------

def record(rng, index):
    """A flight as the reader gives it, or as a planner makes one."""
    off = rng.choice((25200, 25200, rng.randrange(20000, 90000)))
    marks = [off + 180, off + 240, off + 700, off + 860, off + 1500]
    row = dict(flight_id=f'F{rng.randrange(0, 40):02d}-{index}', aircraft_id=f'A{rng.randrange(0, 5)}', scenario_id='', date='', type_id=rng.choice(('a4', '')),
               seats=rng.choice((2, 4, 4, 6, 8)), seat_class=rng.choice((2, 4, 6)), asset_id=rng.choice(('kp2a', 'joby_s4', '', None)),
               passengers=rng.randrange(0, 5), load_factor=.5, origin=rng.choice(PORTS), destination=rng.choice(PORTS),
               departure_stand=rng.choice(('G1', 'G2', '')), off_block_s=off,
               **{name: rng.choice((mark, mark, mark, None)) for name, mark in
                  zip(('lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s'), marks)},
               resolved=rng.random() < .8, route_path=rng.choice((None, None, [], ['a', 'b'])), route_error=rng.choice((None, None, '', 'F: wrong')))
    if rng.random() < .3:
        row['provisional_waypoints'] = rng.choice(([], ['지점 2']))
    if rng.random() < .1:
        del row['asset_id']
    if rng.random() < .1:
        del row[rng.choice(('route_path', 'route_error'))]
    return row


def hand_made(rng):
    """A day as other modules change it: more aircraft, no flights left, exclusions written into it."""
    flights = [record(rng, index) for index in range(rng.choice((0, 1, 4, 12, 70)))]
    aircraft = []
    for index in range(rng.choice((1, 3, 8, 14))):
        aircraft.append(dict(aircraft_id=f'A{index}', type_id='a4', seats=4, seat_class=4, asset_id=rng.choice(('kp2a', 'joby_s4')), label='4인승',
                             home=rng.choice(PORTS[:rng.randrange(1, 4)]), stand=rng.choice(('G1', 'G2', 'G3', 'G12', '', None, 'Gate-7', '한1', '12', 'é3')),
                             first_off_block_s=rng.choice((25200, rng.randrange(20000, 90000))), flights=[f'F{n}' for n in range(rng.randrange(0, 4))]))
    day = dict(schema_version=1, schedule_id='abc', name='', date=rng.choice(('', '2026-12-24')), flights=flights, aircraft=aircraft,
               vertiports=list(PORTS), window=dict(start_s=25200, end_s=80000, seconds=54800, start='07:00:00', end='22:13:20'))
    if rng.random() < .3:
        day['fleet_policy'] = rng.choice(('aam_mix', 'aam_mix', 'other'))
        if day['fleet_policy'] == 'aam_mix':
            held = {row['aircraft_id'] for row in aircraft}
            day['flights'] = flights = [row for row in flights if row['aircraft_id'] in held]
    if rng.random() < .3:
        day['planning_exclusions'] = rng.choice(([], [dict(code='final_stand_capacity', flight_id='F1', required=3, capacity=2)], None))
    if rng.random() < .7:
        day['problem_count'] = rng.randrange(0, 400)
    if rng.random() < .05:
        del day[rng.choice(('schedule_id', 'date', 'aircraft', 'vertiports', 'window', 'flights'))]
    return day


TEXTS = ('flight_id', 'aircraft_id', 'scenario_id', 'date', 'type_id', 'asset_id', 'origin', 'destination', 'origin_name', 'destination_name',
         'departure_stand', 'departure_fato', 'arrival_stand', 'arrival_fato', 'label', 'home', 'stand', 'schedule_id', 'name', 'content_sha256')
MISSING = dict(dict.fromkeys(TEXTS, ''), demand_hour=-1, status='ready', resolved=True, seats=0, passengers=0, load_factor=0., planned_departure_wait_s=0.,
               planned_arrival_wait_s=0., problem_count=0, extra={}, first_off_block_s=0, **dict.fromkeys((
                   'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s', 'airborne_seconds', 'block_seconds', 'route_path', 'route_error')))
CLOCK_NAMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s', 'first_off_block_s', 'start_s', 'end_s', 'seconds')
FOREIGN = ('flight_weather', 'note', 'n', 'deep', '비고')


def whole_day(rng):
    """A day with everything the program ever puts into one, and the same day as somebody else may hand it over."""
    text = lambda: rng.choice(('', 'F1', 'G12', ' x ', '여의도', 'a,"b"', 'K\x00P', 'V' * 40))
    many = lambda: [text() for _ in range(rng.choice((0, 1, 3)))]
    moment = lambda: rng.choice((0, 25200, rng.randrange(0, 200000), rng.uniform(0, 200000), 25200.5))
    perhaps = lambda value: rng.choice((None, value, value))

    def noted(record):
        for name in FOREIGN:
            if rng.random() < .1:
                record[name] = rng.choice((None, 7, 7., True, '', text(), [], {}, {'a': [1, 2., None, False, {'b': [text()]}]}))
        return record

    def way():
        whole = dict(route_id=text(), rank=rng.randrange(1, 4), nodes=many(), points=[[37.5 + rng.random(), 127. + rng.random()] for _ in range(3)],
                     distance_m=rng.choice((0., 11.1, 250.)), clear_distance_m=rng.choice((0., 9.25)), blocked_by=many())
        return {name: value for name, value in whole.items() if name in ('nodes', 'points', 'distance_m') or rng.random() < .7}

    flights = []
    for _ in range(rng.choice((0, 1, 3, 9))):
        row = dict(flight_id=text(), aircraft_id=text(), scenario_id=text(), date=text(), type_id=text(), seats=rng.choice((2, 4, 6)), seat_class=rng.choice((2, 4, 6)),
                   asset_id=text(), passengers=rng.randrange(0, 7), load_factor=rng.choice((0., .75, 1., rng.random())), origin=text(), destination=text(),
                   origin_name=text(), destination_name=text(), departure_stand=text(), departure_fato=text(), arrival_stand=text(), arrival_fato=text(),
                   off_block_s=moment(), **{name: perhaps(moment()) for name in CLOCK_NAMES[1:6]}, airborne_seconds=perhaps(rng.choice((540., .5))),
                   block_seconds=perhaps(900.), planned_departure_wait_s=rng.choice((0., 12.5)), planned_arrival_wait_s=rng.choice((0., 7.)),
                   demand_hour=rng.choice((-1, 0, 7, 30)), status=rng.choice(('ready', 'arrival_unresolved', '보류')), resolved=rng.random() < .8,
                   route_path=perhaps(many()), route_error=perhaps(text()), extra=rng.choice(({}, {'note': 'x', '': ' a '})))
        for name, value in (('required_departure_soc_pct', rng.choice((41.25, 100., 5e-324))), ('ferry', True), ('provisional_waypoints', many()),
                            ('_departure_ground_route', way())):
            if rng.random() < .3:
                row[name] = value
        flights.append(noted(row))
    aircraft = [noted(dict(dict(aircraft_id=text(), type_id=text(), seats=rng.choice((2, 4, 6)), seat_class=rng.choice((2, 4, 6)), asset_id=text(), label=text(),
                                home=text(), stand=text(), first_off_block_s=moment(), flights=many()), **rng.choice(({}, {}, dict(size_changes=['F2'])))))
                for _ in range(rng.choice((0, 1, 4)))]
    opens, closes = moment(), moment()
    day = dict(schema_version=1, schedule_id=text(), name=text(), date=text(), scenario_id=text(), content_sha256=text(),
               **rng.choice(({}, dict(fleet_policy='aam_mix'))), flights=flights, aircraft=aircraft, vertiports=many(),
               window=dict(start_s=opens, end_s=closes, seconds=closes - opens or 0., start=text(), end=text()), problems=many(), problem_count=rng.randrange(0, 400),
               **rng.choice(({}, dict(planning_exclusions=[dict(code='final_stand_capacity', flight_id=text(), aircraft_id=text(), origin=text(), destination=text(),
                                                                required=3, capacity=2) for _ in range(rng.randrange(1, 3))]))))
    noted(day)

    def scattered(record):
        """Its names in another order, except those nobody knows among themselves. What is as if it were missing may be missing."""
        names = [name for name, value in record.items() if name not in FOREIGN
                 and not (name in MISSING and value == MISSING[name] and rng.random() < .4)]
        rng.shuffle(names)
        at = 0
        for name in (name for name in record if name in FOREIGN):
            at = rng.randrange(at, len(names) + 1)
            names.insert(at, name)
            at += 1
        found = {}
        for name in names:
            value = record[name]
            if name in ('flights', 'aircraft') and value and isinstance(value[0], dict):
                value = [scattered(row) for row in value]
            elif name == 'window':
                value = scattered(value)
            elif name in TEXTS and value == '' and rng.random() < .3:
                value = None
            elif name in CLOCK_NAMES and type(value) is int and rng.random() < .3:
                value = float(value)
            found[name] = value
        return found

    return day, scattered(day) if rng.random() < .8 else day


def stands(rng):
    kind = rng.random()
    if kind < .4:
        return None
    many = rng.choice((1, 3, 9, 20))
    names = [f'G{index}' for index in range(1, many + 1)]
    if rng.random() < .4:
        rng.shuffle(names)
    return {port: list(names) if rng.random() < .8 else tuple(names) for port in PORTS if rng.random() < .97}


# ---- made by hand --------------------------------------------------------------------------------------------------

def fixed():
    yield 'names',
    yield 'same_class',
    yield 'example', 'data/simulation/examples/seoul_uam/examples/fpl_all.csv'
    for text in ('', '  \n', '\ufeff', '\n', '\nflight_plan_id', 'a', ',', '"', '\r', None, b'', b'\xff\xfe', 5, b'\xef\xbb\xbf'):
        yield 'read', text, {}
    for length in (131071, 131072, 131073):
        yield 'long', length
    head = ','.join(REQUIRED)
    line = 'F{0},A1,4,3,VP001,VP002,G1,F1,G2,F2,07:00,ready'
    yield 'read', head, {}
    yield 'read', head + '\n', {}
    yield 'read', head + '\n\n\r\n' + line.format(1), {}
    yield 'read', head + '\n' + line.format(1) + '\r' + line.format(2), {}
    yield 'read', head + '\n' + line.format(1) + '\r\r\n' + line.format(2), {}
    yield 'read', head + '\n"' + line.format(1) + '\n' + line.format(2), {}
    yield 'read', head + '\n' + line.format(1) + '\n' + line.format(1) + '\n' + line.format(2) + ',x,y\n' + line.format(3)[:-12], {}
    yield 'read', head.replace('flight_status', ' flight_status ') + '\n' + line.format(1), {}
    yield 'read', 'x,' + head + '\n1,' + line.format(1), {}
    for cells in range(1, len(REQUIRED)):  # a line that ends too early
        yield 'read', head + '\n' + ','.join(line.format(1).split(',')[:cells]) + '\n' + line.format(2), {}
    full = dict(PLAIN, aircraft_type_id='a4', origin_vertiport_name='가', destination_vertiport_name='나', demand_hour='7', airborne_time_sec='540',
                block_time_sec='900', departure_resource_wait_sec='5', arrival_resource_wait_sec='6', route_path='["a","b"]', route_waypoint_count='2',
                scenario_id='s', scenario_date='2026-12-24', aircraft_asset_id='kp2a', note='x')
    for name in full:  # each column once as the cell that is not there
        columns = [*(key for key in full if key != name), name]
        yield 'read', ','.join(columns) + '\n' + written([full], columns[:-1]).splitlines()[1], {}
    # half a day back is a mistake, a second more is midnight
    for back in ('06:00:01', '06:00:00', '05:59:59'):
        yield 'read', written([dict(PLAIN, off_block_time='18:00:00', lift_off_time='', departure_handoff_time=back, touchdown_time='')], tuple(PLAIN)), {}
    yield 'read', written([dict(PLAIN, aircraft_asset_id='kp2a', seat_capacity='4.7')], (*PLAIN, 'aircraft_asset_id')), {}
    # names that are the same once blanks are taken off: the one named last counts
    yield 'read', head + ',note, note,note\n' + line.format(1) + ',1,2,3\n' + line.format(2) + ',1,2\n' + line.format(3) + ',1', {}
    yield 'read', head + ',,  ,\n' + line.format(1) + ',1,2,3', {}
    yield 'read', head + '\n' + '\n'.join('"F{0}""q""",A{0},9,12,VP001,VP002,G1,F1,G2,F2,07:0{0},ready'.format(index) for index in range(5)), {}
    # more problems than are shown, and a sentence of its own in front of them
    yield 'read', head + '\n' + '\n'.join('F{0},A1,8,9,VP001,VP002,G1,F1,G2,F2,07:00,ready'.format(index) for index in range(230)), {}
    yield 'read', head + '\n' + '\n'.join(',A1,8,9,VP001,VP002,G1,F1,G2,F2,07:00,ready' for index in range(3)), {}
    text = '\ud800'
    yield 'read', head + ',note\n' + line.format(text) + ',' + text, {}
    yield 'read', text * 3, {}
    for row in (dict(PLAIN, aircraft_asset_id='kp2a'), dict(PLAIN, aircraft_asset_id='nothing'), dict(PLAIN, aircraft_asset_id='joby_s4', seat_capacity='6')):
        yield 'read', written([row], tuple(row)), {}
    first, second = dict(PLAIN, aircraft_asset_id='kp2a'), dict(PLAIN, flight_plan_id='F2', off_block_time='09:00', aircraft_asset_id='joby_s4')
    yield 'read', written([first, second], tuple(first)), {}
    yield 'read', written([first, dict(second, aircraft_asset_id='')], tuple(first)), {}
    yield 'read', written([first, dict(second, aircraft_asset_id='', seat_capacity='6')], tuple(first)), {}
    for depth in (10, 200):
        yield 'route', '[' * depth + ']' * depth, ''
    for count in ('2', '3', ' 2 ', '2.0', '2.5', '0', '-2', 'x', '2_', 'nan', 'inf'):  # names and their number
        yield 'route', '["a", " b "]', count
    yield 'route', json.dumps(['a'] * 4096), '4096'
    yield 'route', json.dumps(['a'] * 4097), ''
    yield 'route', '[1' + '0' * 4300 + ']', ''
    yield 'route', '[-' + '1' * 5000 + ', "x"', ''
    for value in (None, 0, 0., False, b'', [], (), {}, 5, 1.5, True, ['07:00']):  # what says nothing is a blank, anything else a mistake
        yield 'clock_seconds', value
    for value in (None, float('nan'), float('inf'), '5', True, 0, -1, 1e17, 86399.99999996, -.5, -.50000004):
        yield 'clock_text', value
    for value in (None, 'x', '4', ' 6 ', 4.9, True, 10 ** 30, -10 ** 30, float('nan'), '1_0', [], 0):
        yield 'seat_class', value
    day = dict(flight_id='F1', aircraft_id='A1', type_id='a4', seats=4, origin='VP001', departure_stand='G1', off_block_s=25200, turnaround_s=None,
               in_block_s=None, touchdown_s=None)
    yield 'window', []
    yield 'window', [day]
    yield 'fleet', []
    for name in day:
        rest = {key: value for key, value in day.items() if key != name}
        yield 'window', [day, rest]
        yield 'fleet', [rest]
        yield 'fleet', [day, rest]
    yield 'fleet_twice', [day, dict(day, flight_id='F0'), dict(day, flight_id='F2', seats=6)]
    lost = [dict(flight_id=f'F{index:02d}', aircraft_id='A0', seats=4, seat_class=4, passengers=1, origin='VP001', resolved=False) for index in range(60)]
    yield 'summary', dict(schedule_id='x', date='', flights=lost, aircraft=[], vertiports=['VP001'], window=dict(start_s=0))
    # nobody left a stand free
    crowd = [dict(aircraft_id=f'A{index:03d}', type_id='a4', seats=4, seat_class=4, asset_id='kp2a', home='V', stand='G1', first_off_block_s=index, flights=[])
             for index in range(204)]
    frame = dict(schedule_id='x', aircraft=crowd, window=dict(start_s=0, end_s=9, start='00:00:00', end='00:00:09'))
    yield 'initial_state', frame, None
    yield 'initial_state', frame, {'V': [f'S{index}' for index in range(204)]}
    yield 'initial_state', frame, {'V': [f'S{index}' for index in range(203)]}
    yield 'initial_state', frame, {}
    yield 'initial_state', dict(frame, aircraft=[dict(crowd[0], aircraft_id='B', stand='X1'), *crowd]), None  # one of them on a stand of another name
    yield 'initial_state', dict(frame, aircraft=[]), None
    # An id with a NUL, where a C string ends, and one with half a character, in what is said about a row and about a file.
    for name in ('K\x00P', 'K\ud800P'):
        yield 'initial_state', dict(frame, aircraft=[dict(crowd[0], home=name, aircraft_id=name)]), {}
        named = dict(PLAIN, flight_plan_id=name, aircraft_id=name)
        nowhere = dict(named, destination_vertiport_id='VP001')
        yield 'read', written([nowhere], tuple(PLAIN)), {}
        yield 'read', written([nowhere, PLAIN], tuple(PLAIN)), {}
        yield 'read', written([dict(named, off_block_time=name), PLAIN], tuple(PLAIN)), {}
        yield 'read', written([dict(named, route_path=name)], (*PLAIN, 'route_path')), {}
        for column, cell in (('required_departure_soc_pct', '0'), ('aircraft_asset_id', name), ('aircraft_asset_id', 'amvlab_evtol')):
            yield 'read', written([dict(named, **{column: cell})], (*PLAIN, column)), {}
        yield 'aam', written([dict(named, aircraft_asset_id='kp2a')], (*PLAIN, 'aircraft_asset_id')), dict(
            vertiports=[dict(id='VP001', layout=dict(vehicle_d_m=1.)), dict(id='VP002')])
    yield 'initial_state', dict(frame, aircraft=[]), {}


def odd_cells():
    for text in ODD_CLOCKS:
        yield 'clock_seconds', text
        yield 'cell', 'touchdown_time', text
        yield 'cell', 'off_block_time', text
    for text in ODD_NUMBERS:
        for column in NUMBERS:
            yield 'cell', column, text
    for text in JSON_TEXTS:
        yield 'route', text, ''


def large_files():
    yield 'large', 'x', (32 << 20) + 1
    yield 'large', '가', (32 << 20) // 3 + 1
    yield 'large', b'x', (32 << 20) + 1
    yield 'large', b'\xef\xbb\xbf', (32 << 20) // 3 + 1  # too large only as long as the mark in front is counted
    yield 'large', ' ', (32 << 20) + 1
    for letter, times in (('x', 32 << 20), ('가', (32 << 20) // 3), (b'x', 32 << 20)):  # as large as it may be: read, and refused as a table
        yield 'large', letter, times
    yield 'many', 20000
    yield 'many', 20001
    for columns, names in ((3000, 3000), (3000, 40), (20000, 9000)):
        yield 'wide', columns, names
    yield 'read', ','.join(f'"a{index}": {index}' for index in range(20000)), {}  # another file altogether, all in one line
