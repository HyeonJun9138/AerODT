"""dynamic/utils/module.py of the VDT delivery (`parameter,value` files) and the tables it reads with pandas."""
import math
from pathlib import Path
import runpy

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
STRICT_NUMBERS = True
NAMES = ('kv', 'kt', 'resistance', 'soc', 'R0', 'a name', 'x', '파라미터')
WORDS = ('', ' ', 'abc', 'table_CT.csv', 'EMRAX348', '35S24P', 'nan', '-inf', 'Infinity', '1e400', '-1e-400', '1.2.3', '+5', '.5',
         '5.', '-0', '0x10', '한글', 'a, b', 'say "so"', '\t12\t', '1e5', '1E-3', 'True')


def number(rng):
    return VDT['as_text'](rng, rng.choice((rng.uniform(-10, 10), rng.uniform(-1, 1) * 10 ** rng.randint(-12, 12), rng.randint(-9, 9))))


def parameters(rng):
    rows = [['parameter', 'value', 'unit', 'description', 'note'][:rng.randint(1, 5)]]
    for _ in range(rng.randint(0, 9)):
        name = rng.choice(NAMES)
        row = [rng.choice((name, name, f' {name} ')), rng.choice((number(rng), number(rng), rng.choice(WORDS))), 'm', 'words, and more']
        rows.append(row[:rng.choice((1, 2, 2, 3, 4, 4))] if rng.random() < 0.9 else [])
    return VDT['dressed'](rng, rows if rng.random() < 0.98 else [])


def table(rng):
    names = rng.sample(('soc', 'ocv', 'R0', 'RTh', 'CTh', ' soc'), rng.randint(1, 5))
    rows = [names]
    for _ in range(rng.randint(0, 9)):
        row = [number(rng) if rng.random() < 0.95 else rng.choice(('', 'nan', 'NA', 'null', 'None', 'inf')) for _ in names]
        # Not one row more than the title from the start: pandas would take the first column for an index then.
        rows.append(row)
        if rng.random() < 0.05:
            rows.append(rng.choice(([], [' '] if len(names) > 1 else [], row[:-1] if len(names) > 1 else row, [*row, '1'])))
    if rng.random() < 0.05 and len(rows) > 1:
        rng.choice(rows[1:])[0:1] = ['a word']
    # A blank line in a file of bare carriage returns is a row for pandas when the next one starts with a comma.
    return VDT['dressed'](rng, rows if rng.random() < 0.98 else [], ('\n', '\r\n'))


def cases(rng, count):
    for kind in ('PMSM', 'BLDC'):
        for part in ('motor', 'inverter', 'propeller', 'converter', 'battery'):
            yield 'parameters', VDT['delivered'](kind, part)
        for part in ('ocv', 'VocTb', 'circuit'):
            yield 'table', VDT['delivered'](kind, part)
    while True:
        yield ('parameters', parameters(rng)) if rng.random() < 0.6 else ('table', table(rng))


def attempt(call, *arguments):
    try:
        return call(*arguments)
    except Exception as error:
        return VDT['refusal'](error)


def read_parameters(text):
    twin = VDT['native']('vdt_data_tables')
    if twin:
        held = twin.ParameterTable.from_csv(text)
        rows = held.all()
        asked = held.number, held.number_or, held.finite_or, held.positive, held.text
    else:
        motor = VDT['delivery']('physic.propulsion.bldc').BLDC()
        motor.load_db(str(VDT['written']('parameters.csv', text)))
        rows = db = motor.db

        def needed(name):
            return db[name] * 1.0 if type(db[name]) is str else db[name]  # as every formula of the delivery

        clean = VDT['delivery']('physic.propulsion.pmsm').PMSM._sanitize_positive
        asked = (needed, lambda name, other: needed(name) if name in db else other, motor._db_float,
                 lambda name: clean(db.get(name)), lambda name: str(db[name]))
    answers = [(attempt(asked[0], name), attempt(asked[1], name, 2.5), attempt(asked[2], name, -1.5), attempt(asked[3], name),
                attempt(asked[4], name)) for name in (*rows, 'not there')]
    return rows, answers


def read_table(text):
    twin = VDT['native']('vdt_data_tables')
    if twin:
        held = twin.DataTable.from_csv(text)
        names, count, column = held.names, held.row_count, held.numbers
    else:
        import io
        import pandas
        frame = pandas.read_csv(io.BytesIO(text))
        names, count = list(frame.columns), len(frame)

        def column(name):
            return [float(value) for value in frame[name].tolist()]  # one word in it, and the whole column is text
    return names, count, [attempt(column, name) if count else [] for name in names], attempt(column, 'not there')


def run(case):
    kind, text = case
    try:
        answer = read_parameters(text) if kind == 'parameters' else read_table(text)
    except Exception as error:
        return VDT['refusal'](error)
    return answer
