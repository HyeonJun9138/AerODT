"""One planned flight: plans at normal and limiting values, flown, its states and predictions, its export, thrown away."""
WEIGHT = 5
AT = '/api/simulation'
WEATHER = {'version': 1, 'temperature_c': 18, 'pressure_hpa': 1002, 'wind_north_mps': 4, 'wind_east_mps': -3, 'rain_mm_h': 2, 'snow_water_mm_h': 0}


async def story(s):
    options = (await s.get(f'{AT}/plans/options')).json
    ports = [row['id'] for row in options['vertiports']]
    pair = None
    for origin, destination in ((ports[0], ports[1]), (ports[0], ports[12]), (ports[7], ports[2]), (ports[14], ports[4])):
        answer = await s.post(f'{AT}/plans/preview', {'from_vertiport': origin, 'to_vertiport': destination, 'passengers': 2})
        if answer.status == 200 and (pair is None or answer.json['plan']['totals']['duration_s'] < pair[2]):
            pair = origin, destination, answer.json['plan']['totals']['duration_s']
    base = {'from_vertiport': pair[0], 'to_vertiport': pair[1], 'passengers': 2}
    models = [row['id'] for row in options.get('visual_models', options.get('models', []))]
    for model in models:
        await s.post(f'{AT}/plans/preview', {**base, 'visual_asset_id': model}, label=model)
    for change in ({'passengers': 0}, {'battery_start_pct': 100, 'charge_target_pct': 100}, {'battery_start_pct': 0}, {'battery_start_pct': 101}, {'passengers': 99},
                   {'passengers': 'two'}, {'seat_capacity': 6, 'passengers': 6}, {'seat_capacity': 0}, {'flight_weather': WEATHER}, {'flight_weather': {'version': 2}},
                   {'from_gate': 'G1', 'to_gate': 'G2'}, {'from_gate': 'G99'}, {'to_vertiport': pair[0]}, {'to_vertiport': 'nowhere'}, {'visual_asset_id': 'none'}):
        await s.post(f'{AT}/plans/preview', {**base, **change})
    await s.post(f'{AT}/plans/preview', [])
    await s.post(f'{AT}/plans/preview', body=b'{')
    kept = (await s.post(f'{AT}/plans', base)).json
    await s.get(f'{AT}/plans/{kept.get("plan_id") or kept.get("id")}')
    await s.get(f'{AT}/plans/none')
    await s.post(f'{AT}/plans', {'passengers': 1})
    await s.get(f'{AT}/runs')
    runs = []
    for body in ({**base, 'rate_hz': 4}, {**base, 'rate_hz': 1, 'visual_asset_id': models[-1] if models else None, 'flight_weather': WEATHER}, {**base, 'rate_hz': 0}, {**base, 'rate_hz': 1000}, {**base, 'passengers': -1}):
        answer = await s.post(f'{AT}/runs', body)
        if answer.status == 201:
            runs.append((answer.json.get('run') or answer.json).get('id') or answer.json['run']['run_id'])
    await s.post(f'{AT}/runs', body=b'x')
    await s.get(f'{AT}/runs', label='flown')
    for run in runs[:2]:
        await s.get(f'{AT}/runs/{run}')
        await s.get(f'{AT}/runs/{run}/states')
        await s.get(f'{AT}/runs/{run}/states?since=100&until=130')
        for seconds in (0, 45, 200, 420, 1e6):
            await s.get(f'{AT}/runs/{run}/prediction?seconds={seconds}')
        await s.post(f'{AT}/runs/{run}/prediction', {'seconds': 210., 'epoch': 1})
        # with the heights the map has at the points of the plan, as the page sends them
        flown = (await s.get(f'{AT}/runs/{run}', keep=False)).json
        plan = flown.get('plan') or (flown.get('run') or {}).get('plan')
        points = [point for leg in plan['legs'] for point in leg.get('path', [])]
        for seconds in (45., 210., 420.):
            shown = await s.post(f'{AT}/runs/{run}/prediction', {'seconds': seconds, 'epoch': 2, 'heights': [(point[2] if len(point) > 2 else 0) + 31.5 + index % 3 for index, point in enumerate(points)]}, label='with heights')
        s.sure(shown.status == 200, 'a prediction with the heights of the map')
        for wrong in ({'seconds': 2, 'epoch': -1}, {'seconds': 2, 'heights': [120]}, {'seconds': 'x'}, {'other': 1}):
            await s.post(f'{AT}/runs/{run}/prediction', wrong)
    # every model that may be chosen for the way ahead, the one that is not installed too
    for change in ({'model': 'uam_route_mlp_comparison'}, {'model': 'uam_route_mlp_short'}, {'model': 'nothing'}, {'model': 'constant_velocity_v1'}, {'model': 'coordinated_turn_v1'}, {'model': 'uam_mission_kinematic_v1'}, {'seconds': 120}, {'enabled': False}, {'enabled': True}):
        await s.put('/api/library/sources', {'sources': {'uam_prediction': change}})
        await s.get(f'{AT}/runs/{runs[0]}/prediction?seconds=300', label=f'with {change}')
    await s.get('/api/library/exports/flight_run')
    await s.get(f'{AT}/runs/none/prediction?seconds=3')
    await s.get(f'{AT}/runs/none/prediction?seconds=-3')
    await s.post(f'{AT}/runs/none/prediction', {'seconds': 1})
    await s.get(f'{AT}/runs/none')
    await s.get(f'{AT}/runs/none/states')
    for run in runs[:1] * 2:
        await s.delete(f'{AT}/runs/{run}')
    await s.get(f'{AT}/runs', label='at the end')
