"""Read-only views of the operating source shown in the Twin."""
import asyncio
from fastapi import APIRouter
from fastapi.responses import JSONResponse, Response


def create_operating_context_router(context):
    router=APIRouter(prefix='/api/operations/context');headers={'Cache-Control':'no-store'}
    async def answer(call,*args):
        value=await asyncio.to_thread(call,*args)
        return JSONResponse(value,headers=headers)
    async def panel(*what):
        write=getattr(context,'read_text',None)
        text=await asyncio.to_thread(write,*what) if write else None
        return await answer(context.read,*what) if text is None else Response(text,media_type='application/json',headers=headers)
    @router.get('/status')
    async def status():return await answer(context.status)
    @router.get('/environment')
    async def environment():return await answer(context.environment)
    @router.get('/revision')
    async def revision():return await answer(context.environment_stamp)
    @router.get('/decisions')
    async def decisions():return await answer(context.rule_description)
    @router.get('/profile')
    async def profile():return await answer(context.profile_description)
    @router.get('/vertiports')
    async def vertiports():return await panel('vertiports')
    @router.get('/vertiports/{identifier}')
    async def deck(identifier:str):return await panel('decks',identifier)
    @router.get('/vertiports/{identifier}/schedule')
    async def schedule(identifier:str):return await panel('schedules',identifier)
    @router.get('/pilots')
    async def pilots():return await panel('pilots')
    @router.get('/aircraft/{identifier}')
    async def aircraft(identifier:str):return await panel('aircraft',identifier)
    @router.get('/passengers')
    async def passengers():return await panel('passengers')
    return router
