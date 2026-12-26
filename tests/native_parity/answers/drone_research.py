"""The research room of the drone: the campus, the runs of the trainings, the models it has, and what it says where a model is missing."""
import json
import shutil

WEIGHT = 3
AT = '/api/v1/drone/urban'
TILES = 'application/vnd.aerodt.wide-traffic-rgb-tiles.v1'


def prepare(root, workspace):
    """The networks of the camera run on the processor, whether this computer has a graphics card or not."""
    import onnxruntime
    onnxruntime.get_available_providers = lambda: ['CPUExecutionProvider']
    weights = root / 'data/workspace/models/drone_urban/pretrained'
    if weights.is_dir():
        shutil.copytree(weights, workspace / 'models/drone_urban/pretrained')


def two_exposures(shift):
    """Four lenses at 45 degrees below the horizon over ground of blocks of grey, twice, `shift` metres apart."""
    import numpy
    side, mask, half = 320, 64, 2 ** .5 / 2
    mounts = [{'direction_frd': [half * x, half * y, half], 'image_up_frd': [half * x, half * y, -half], 'offset_frd_m': [.1 * x, .1 * y, 0]} for x, y in ((1, 0), (0, 1), (-1, 0), (0, -1))]
    ground = numpy.random.default_rng(5).integers(0, 255, (2 * side // 8, 2 * side // 8), numpy.uint8).repeat(8, 0).repeat(8, 1)
    pictures = numpy.stack([ground, numpy.roll(ground, 6, 1)]).tobytes() + b'\xff' * (2 * (2 * mask) ** 2)
    return pictures, {'poses': [[0, 60, 0, 0, 0, 0, 1], [shift, 60, 0, 0, 0, 0, 1 + .3 * (shift > 0)]], 'rig': {'hfov_deg': 150, 'mounts': mounts}, 'flank': 1}


def six_lenses(photo):
    """Six cuts of 448 pixels out of a photo of the campus, as the six cameras would send them: plain, and with alpha."""
    import numpy
    width, height = photo.size
    cuts = [numpy.asarray(photo.crop((x, y, x + 448, y + 448))) for y in (0, height - 448) for x in (0, (width - 448) // 2, width - 448)]
    raw = numpy.stack(cuts)
    return raw.tobytes(), numpy.concatenate([raw, numpy.full((6, 448, 448, 1), 255, numpy.uint8)], axis=3).tobytes()


async def story(s):
    from PIL import Image
    import io
    image = io.BytesIO()
    Image.new('RGB', (640, 640), (90, 120, 160)).save(image, 'JPEG')
    picture = image.getvalue()
    await s.get(f'{AT}/campus')
    runs = (await s.get(f'{AT}/training')).json
    await s.get(f'{AT}/detectors')
    names = [run.get('run_id') for run in runs.get('runs', []) if isinstance(run, dict)][:2] if isinstance(runs, dict) else []
    for name in [*names, 'none']:
        await s.get(f'{AT}/detail/{name}')
        for scene in ('synthetic', 'campus', 'campus_field', 'moon'):
            await s.get(f'{AT}/comparison/{name}?scene={scene}')
    for query in ('kind=none&at=2026-10-11T00:00:00', 'kind=campus&at=x', 'kind=campus'):
        await s.post(f'{AT}/schedule?{query}')
    await s.post(f'{AT}/schedule?kind=campus&at=2026-10-11T00:00:00', client='10.0.0.7', label='from another computer')
    await s.post(f'{AT}/schedule?kind=campus&at=2026-10-11T00:00:00', headers={'origin': 'http://elsewhere'}, label='from elsewhere')
    kind = {'content-type': 'image/jpeg'}
    for address in ('wide-traffic?frame=1', 'wide-traffic?frame=-1', 'wide-traffic', 'wide-traffic?frame=1&height_m=nan', 'mask?frame=1', 'mask?frame=-1', 'mask?frame=1&scene=moon', 'mask?frame=1&lateral=true',
                    'mask?frame=1&axial=true', 'mask?frame=1&native_pass=true'):
        await s.post(f'{AT}/{address}', body=picture, headers=kind)
        await s.post(f'{AT}/{address}', body=picture, headers={**kind, 'origin': 'http://elsewhere'}, label='from elsewhere')
    await s.post(f'{AT}/wide-traffic?frame=1', body=picture, headers={'content-type': 'text/plain'})
    await s.post(f'{AT}/wide-traffic?frame=1', body=b'x' * (2 * 1024 * 1024 + 1), headers=kind, label='too large')
    await s.post(f'{AT}/wide-traffic?frame=1', body=b'x' * 9, headers={'content-type': 'application/vnd.aerodt.wide-traffic-rgba.v1'}, label='too short')
    found = 0
    for name in ('ilgam_lake', 'sanghuh_library'):
        colours, with_alpha = six_lenses(Image.open(s.root / f'data/simulation/drone/campus_photo_references/{name}.jpg').convert('RGB'))
        for height in ('', '&height_m=30', '&height_m=150', '&height_m=1e6'):
            found += len((await s.post(f'{AT}/wide-traffic?frame=7{height}', body=colours, headers={'content-type': TILES}, label=name)).json.get('rows', []))
        await s.post(f'{AT}/wide-traffic?frame=4294967295', body=with_alpha, headers={'content-type': 'application/vnd.aerodt.wide-traffic-rgba.v1'}, label=f'{name} with alpha')
    s.sure(found, 'something found in the pictures')
    stereo = {'content-type': 'application/vnd.aerodt.stereo-atlas.v1'}
    await s.post(f'{AT}/terrain-stereo', body=picture, headers=kind)
    await s.post(f'{AT}/terrain-stereo', body=b'x' * 9, headers=stereo)
    await s.post(f'{AT}/terrain-stereo', body=b'x' * 9, headers={**stereo, 'x-aerodt-stereo': '{}'})
    await s.post(f'{AT}/terrain-stereo', body=b'x' * 1277953, headers=stereo, label='too large')
    for shift in (0, .2, 2., 6.):
        pictures, about = two_exposures(shift)
        await s.post(f'{AT}/terrain-stereo', body=pictures, headers={**stereo, 'x-aerodt-stereo': json.dumps(about)}, label=f'{shift} m apart')
    pose = 'session=s-1&time_s=1.5&heading_deg=90&altitude_m=60&north_m=3&east_m=4'
    for query in (pose, pose + '&start=true&pitch_deg=-20', pose.replace('s-1', 's/1'), pose.replace('90', 'nan'), pose.replace('altitude_m=60', 'altitude_m=x')):
        await s.post(f'{AT}/visual-fix?{query}', body=picture, headers=kind)
    await s.post(f'{AT}/visual-fix?{pose}', body=b'x', headers=kind)
    await s.post(f'{AT}/visual-fix?{pose}', body=picture, headers={'content-type': 'text/plain'})
    await s.post(f'{AT}/visual-fix?{pose}', body=picture, headers={**kind, 'origin': 'http://elsewhere'}, label='from elsewhere')
    await s.delete(f'{AT}/visual-fix?session=s-1')
    await s.delete(f'{AT}/visual-fix?session=s/1')
    for name in ('photoreal', 'visual-fix'):
        await s.get(f'{AT}/{name}')
        await s.post(f'{AT}/{name}', body=picture, headers=kind)
        await s.post(f'{AT}/{name}', body=b'x', headers={'content-type': 'text/plain'})
        await s.post(f'{AT}/{name}', body=picture, headers={**kind, 'origin': 'http://elsewhere'}, label='from elsewhere')
        await s.delete(f'{AT}/{name}', label='only one of the two has it')
