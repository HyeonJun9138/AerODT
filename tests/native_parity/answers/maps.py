"""What the globe asks for: heights of the ground from three packages, pictures of the ground, buildings; without a key and without the network."""
WEIGHT = 3
# The package of heights a user may add; the one of the river side stands in for it.
SETTINGS = {'local_dem_directory': 'data/workspace/terrain/conditioned_urban_riverside_20260921/package'}
AT = '/api/visualization'


def tile_of(lon, lat, level):
    n = 2 ** level
    return int((lon + 180) / 180 * n), int((90 - lat) / 180 * n)


async def story(s):
    for name in ('local', 'conditioned', 'bare_earth'):
        at = f'{AT}/terrain/{name}'
        about = (await s.get(at)).json
        await s.get(at, headers={'origin': 'http://elsewhere'}, label='from elsewhere')
        version, top = about.get('version', 'none'), about.get('max_level', 12)
        places = [(126.9780, 37.5665), (127.0276, 37.4979), (126.9341, 37.5284), (127.1025, 37.5126), (129.3114, 35.5384), (140., 10.)]
        for lon, lat in places:
            for level in {0, 6, 10, max(top - 1, 0), top}:
                x, y = tile_of(lon, lat, level)
                await s.get(f'{at}/{level}/{x}/{y}?v={version}')
        for wrong in ('0/0/0?v=old', '99/0/0', '3/900/0', '-1/0/0', 'a/b/c'):
            await s.get(f'{at}/{wrong}')
        tiles = [tile_of(lon, lat, top) for lon, lat in places[:4]]
        pairs = ','.join(f'{x}.{y}' for x, y in tiles)
        for query in (f'v={version}&xy={pairs}', f'v={version}&xy={tiles[0][0]}.{tiles[0][1]}', f'v={version}&xy=', f'v=old&xy={pairs}', f'v={version}&xy={pairs},{pairs}', f'v={version}&xy=99999.99999'):
            await s.get(f'{at}/samples/1?{query}')
        cells = [f'{x}.{y}.{column}.{row}' for x, y in tiles for column, row in ((0, 0), (31, 17), (63, 63), (5, 40))]
        for query in (f'v={version}&xy={",".join(cells)}', f'v={version}&xy={cells[1]}', f'v={version}&xy={cells[0]},{cells[0]}', f'v={version}&xy=1.1.1', 'v=old&xy=1.1.1.1', f'v={version}&xy={",".join(cells * 5)}'):
            await s.get(f'{at}/cells/1?{query}')
    at = f'{AT}/imagery/orthophoto'
    about = (await s.get(at)).json
    await s.get(at, headers={'origin': 'http://elsewhere'}, label='from elsewhere')
    for address in ('15/27940/12693', '0/0/0', '99/1/1', '15/27940/12693?v=old', f'15/27940/12693?v={about.get("version", "none")}', 'a/1/1'):
        await s.get(f'{at}/{address}')
    at = f'{AT}/vworld'
    for address in ('tiles/Satellite/12/1587/3492.jpeg', 'tiles/Base/12/1587/3492.png', 'tiles/None/12/1/1.png', 'tiles/Satellite/40/1/1.jpeg', 'tiles/Satellite/x/1/1.jpeg', 'buildings/27940/12693', 'buildings/x/1',
                    '3d-index/1270/375.json', '3d-index/9999999/1.json', '3d-index/1270/375.json?codec=none', '3d/none.b3dm', '3d/../secret', '3d/tileset.json?texture=none'):
        await s.get(f'{at}/{address}')
        await s.get(f'{at}/{address}', headers={'origin': 'http://elsewhere'}, label='from elsewhere')
    # with a key these two hold it, so they are asked in a workspace without one: what the page is told then
    for kind in ('buildings', 'terrain'):
        await s.get(f'{AT}/{kind}/endpoint')
        await s.get(f'{AT}/{kind}/endpoint', headers={'origin': 'http://elsewhere'}, label='from elsewhere')
