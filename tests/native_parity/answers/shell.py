"""The frame of the program: first page, solutions, models, documentation, live stream without a day."""


async def story(s):
    await s.get('/')
    await s.get('/api/health')
    await s.get('/openapi.json')
    for page in ('/docs', '/docs/oauth2-redirect', '/redoc'):
        await s.get(page)
    await s.get('/api/v1/solutions')
    await s.get('/api/visual-assets')
    await s.wait(3)
    await s.get('/api/live/snapshot')
