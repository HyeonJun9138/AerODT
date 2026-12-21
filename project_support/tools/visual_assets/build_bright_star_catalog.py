"""Build the small renderer catalogue from NASA HEASARC's BSC5P TDAT archive."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path


SOURCE = 'https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_bsc5p.tdat.gz'
CATALOGUE = 'https://heasarc.gsfc.nasa.gov/W3Browse/all/bsc5p.html'
CREDIT = 'Bright Star Catalog, 5th Revised Edition (Hoffleit & Warren), via NASA HEASARC'
LIMIT = 6.1
# The HEASARC table documents these HR entries as non-stellar objects.
NON_STELLAR = {92, 95, 182, 1057, 1841, 2472, 2496, 3515, 3671, 6309, 6515, 7189, 7539, 8296}
OUTPUT = Path(__file__).resolve().parents[3] / 'digital_twin/visualization/web/bright_star_catalog.json'


def selected_stars(archive):
    contents = gzip.decompress(archive).decode('ascii')
    header, data = contents.split('<DATA>', 1)
    columns = next(line.split('=', 1)[1].split() for line in header.splitlines()
                   if line.startswith('line[1] ='))
    stars = []
    for line in data.splitlines():
        if not line or line.startswith('<'):
            continue
        row = dict(zip(columns, line.split('|')))
        if int(row['hr']) in NON_STELLAR or not (row['ra'] and row['dec'] and row['vmag']):
            continue
        magnitude = float(row['vmag'])
        if magnitude > LIMIT:
            continue
        ra, dec = round(float(row['ra']) % 360, 4) % 360, round(float(row['dec']), 4)
        colour = round(float(row['bv_color']), 2) if row['bv_color'] else .55
        stars.append([ra, dec, round(magnitude, 2), colour])
    return sorted(stars, key=lambda row: (row[2], row[0], row[1]))


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=SOURCE)
    parser.add_argument('source', type=Path, help='heasarc_bsc5p.tdat.gz')
    parser.add_argument('--output', type=Path, default=OUTPUT)
    options = parser.parse_args()
    archive = options.source.read_bytes()
    stars = selected_stars(archive)
    if not 0 < len(stars) <= 8192:
        raise ValueError(f'Unexpected catalogue size: {len(stars)}')
    metadata = {'schema': 1, 'credit': CREDIT, 'catalogue_url': CATALOGUE, 'source_url': SOURCE,
                'source_sha256': hashlib.sha256(archive).hexdigest(), 'frame': 'J2000',
                'magnitude_limit': LIMIT, 'columns': ['ra_deg', 'dec_deg', 'vmag', 'b_minus_v']}
    header = json.dumps(metadata, ensure_ascii=False, indent=2).removesuffix('\n}')
    rows = ',\n'.join('    ' + json.dumps(row, separators=(',', ':')) for row in stars)
    options.output.write_text(f'{header},\n  "stars": [\n{rows}\n  ]\n}}\n', encoding='utf-8', newline='\n')
    print(f'{len(stars)} stars -> {options.output.name}')


if __name__ == '__main__':
    main()
