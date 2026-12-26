"""Design reports and the files of the library, before and after something was made."""
import base64
import io

WEIGHT = 5
AT = '/api/simulation/design-reports'


def picture():
    from PIL import Image, ImageDraw
    output = io.BytesIO()
    image = Image.new('RGB', (800, 600), 'white')
    ImageDraw.Draw(image).rectangle((100, 100, 700, 500), fill='#687987')
    image.save(output, 'PNG')
    return base64.b64encode(output.getvalue()).decode()


async def story(s):
    catalog = (await s.get(f'{AT}/catalog')).json
    ports = [row['id'] for row in (await s.get('/api/simulation/vertiports', keep=False)).json['vertiports']]
    for selection in ({'kind': 'combined'}, {'kind': 'routes'}, {'kind': 'vertiports', 'port_ids': ports[:2]}, {'port_ids': []}, {'port_ids': [ports[0], ports[0]]},
                      {'port_ids': ['missing']}, {'kind': 'unknown'}, {'title': 'bad\x00title'}, {'title': 'x' * 101}):
        await s.post(f'{AT}/snapshot', selection)
    for selection, images in (({'kind': 'vertiports', 'title': '두 곳', 'port_ids': ports[:2]}, True), ({'kind': 'routes', 'title': '=항로', 'port_ids': ports[2:4]}, False)):
        taken = (await s.post(f'{AT}/snapshot', selection)).json
        made = await s.post(f'{AT}/build', {**selection, 'revision': taken['revision'], 'images': {port: picture() for port in selection['port_ids']} if images else {}})
        if made.status == 200:
            await s.get(made.json['word_url'], label='Word file')
            await s.get(made.json['assets_url'], label='all files')
    await s.post(f'{AT}/build', {'kind': 'combined', 'revision': '0' * 64})
    await s.post(f'{AT}/build', {'kind': 'combined', 'revision': 'short'})
    await s.post(f'{AT}/build', {**selection, 'revision': taken['revision'], 'images': {ports[2]: 'bm90IGEgcGljdHVyZQ=='}})
    await s.post(f'{AT}/build', body=b'not-json')
    await s.get(f'{AT}/{"0" * 32}/word')
    offered = (await s.get('/api/library/exports')).json
    for row in offered.get('exports', offered.get('items', [])):
        await s.get(f'/api/library/exports/{row["id"]}')
    await s.get('/api/library/exports/nothing')
