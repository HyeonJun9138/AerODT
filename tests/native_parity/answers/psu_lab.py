"""PSU lab: rulebooks answering every clash of a day of point traffic, stored studies."""
WEIGHT = 5
AT = '/api/v1/psu-lab'


async def story(s):
    options = (await s.get(f'{AT}/options')).json
    names = [row['id'] for row in options.get('networks', [])]
    for name in names[:3] or ['demo']:
        await s.get(f'{AT}/networks/{name}')
    await s.get(f'{AT}/networks/nowhere')
    books = [row['rulebook'] for row in options['rulebook']['templates']]
    for book in books:
        for traffic in ({'daily_flights': 200}, {'daily_flights': 1200, 'seed': 5}):
            await s.post(f'{AT}/analyze', {'rulebook': book, 'traffic': traffic}, label=f'{book["name"]} {traffic["daily_flights"]}')
    for name in names[1:3]:
        await s.post(f'{AT}/analyze', {'rulebook': books[0], 'network': name, 'traffic': {'daily_flights': 250}}, label=name)
    # rules with every kind of answer
    mixed = {**books[0], 'name': '섞음', 'situations': {**books[0]['situations'],
             'in_trail': {'rules': [{'id': 'slow', 'when': [{'field': 'needed_s', 'op': '<', 'value': 40}], 'then': {'action': 'slow_down', 'limit': 20}}], 'otherwise': {'action': 'air_hold', 'limit': 600}},
             'arrival_fato': {'rules': [], 'otherwise': {'action': 'divert'}}}}
    await s.post(f'{AT}/analyze', {'rulebook': mixed, 'traffic': {'daily_flights': 900}}, label='mixed')
    for body in ({'rulebook': {'situations': {'late': {'otherwise': {'action': 'divert'}}}}}, {'rulebook': books[0], 'traffic': {'daily_flights': 0}},
                 {'rulebook': books[0], 'network': 'nowhere'}, {'rulebook': 'none'}, []):
        await s.post(f'{AT}/analyze', body)
    await s.post(f'{AT}/analyze', body=b'{')
    await s.get(f'{AT}/studies')
    await s.post(f'{AT}/studies', {'rulebook': books[0], 'traffic': {'daily_flights': 800}})
    await s.post(f'{AT}/studies', {'rulebook': 3})
    await s.wait(75)
    await s.put(f'{AT}/studies/PL001', {'rulebook': {**books[-1], 'name': '새 규칙'}, 'traffic': {'daily_flights': 400}})
    await s.put(f'{AT}/studies/PL404', {'rulebook': books[0]})
    await s.get(f'{AT}/studies/PL001')
    await s.get(f'{AT}/studies/PL404')
    await s.get(f'{AT}/studies')
    await s.delete(f'{AT}/studies/PL001')
    await s.delete(f'{AT}/studies/PL001')
