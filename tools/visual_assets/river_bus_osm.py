"""Cuts what the river buses need out of the OpenStreetMap extract: the ways the ships take and the outlines of their piers.

    python river_bus_osm.py <south-korea.osm.pbf> river_bus_sites.json

Needs osmium. The result is small and lies in the repository, so build_river_bus.py runs without the extract.
"""
import json
import sys

WAYS = {'magok_yeouido': 1490035963, 'yeouido_fork': 1441742054, 'fork_jamsil': 1527378114,
        'by_oksu': 1527378115, 'by_apgujeong': 1527717246}
PIERS = {'magok': 1418419406, 'mangwon': 1418419420, 'yeouido': 1441742055, 'apgujeong': 1418419409,
         'oksu': 1418419418, 'seoulsup': 1458956838, 'ttukseom': 1418419412, 'jamsil': 1418419415}


def main(source, target):
    import osmium
    wanted, found = {number: name for name, number in (WAYS | PIERS).items()}, {}
    for way in osmium.FileProcessor(source, osmium.osm.NODE | osmium.osm.WAY).with_locations():
        if way.is_way() and way.id in wanted:
            found[wanted[way.id]] = [[round(n.lon, 6), round(n.lat, 6)] for n in way.nodes if n.location.valid()]
    write(found, target)


def write(found, target):
    lines = ',\n'.join(f'  {json.dumps(name)}: {json.dumps(found[name], separators=(",", ":"))}' for name in WAYS | PIERS)
    with open(target, 'w', encoding='utf-8', newline='\n') as file:
        file.write('{\n' + lines + '\n}\n')


if __name__ == '__main__':
    main(*sys.argv[1:3])
