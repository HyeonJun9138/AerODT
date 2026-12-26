"""Help for the stories of a day (not an area): a small day out of the example, and moving it."""
import csv
import io

AT = '/api/simulation/scenario'

# How a number is written (274 or 274.0) does not count, but it changes the length of a file and a digest made of its text.
# The files themselves are compared by content in the same story (s.files).
TEXT = 'the echo of how a number is written in the events; the files are compared by content'
ECHO = {'files[*].bytes': (1e-3, TEXT), 'meta.snapshot_id': ('any', TEXT), 'snapshot_id': ('any', TEXT), 'source.bytes': (1e-3, TEXT),
        'source.mtime_ns': ('any', 'the time of the file on the disk'), 'source.file_id': ('any', 'the number of the file on the disk')}
KEPT_FILES = ('recording.json', 'tracks.jsonl', 'events.jsonl', 'diagnostics.jsonl', 'flights.csv', 'holds.json', 'summary.json', 'operations.json', 'operations.index.json')


def kept_files(s, label):
    """What the day has written into its folder."""
    folder = next(s.workspace.rglob('tracks.jsonl')).parent
    s.files(label, folder, *KEPT_FILES, loose=ECHO)


def timetable(root, flights, until='07:20:00', change=None):
    """The first flights of the example day, with the airframes that fly them, as a file of its own."""
    rows = list(csv.DictReader(io.StringIO((root / 'data/simulation/examples/seoul_uam/examples/fpl_all.csv').read_text(encoding='utf-8-sig'))))
    rows = sorted((row for row in rows if row['off_block_time'] < until and row['flight_status'] == 'ready'), key=lambda row: (row['off_block_time'], row['flight_plan_id']))
    chosen = [row['aircraft_id'] for row in rows]
    chosen = set(list(dict.fromkeys(chosen))[:max(2, flights // 2)])
    rows = [row for row in rows if row['aircraft_id'] in chosen][:flights]
    if change:
        rows = [change(index, dict(row)) for index, row in enumerate(rows)]
    out = io.StringIO()
    writer = csv.DictWriter(out, rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode('utf-8-sig')


async def load(s, content, name='작은 날.csv', **options):
    return await s.post(AT, body=content, headers={'x-aerodt-filename': 'small.csv'}, label=name, **options)


async def control(s, action, console='story', **body):
    return await s.post(f'{AT}/control', {'action': action, **body}, headers={'x-aerodt-console': console})
