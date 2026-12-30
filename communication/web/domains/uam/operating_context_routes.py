"""Read-only views of the operating source shown in the Twin."""
import asyncio
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator
from fastapi.responses import JSONResponse, Response


Metres = Annotated[float, Field(ge=-2000, le=2000)]
Point = tuple[Metres, Metres]
Seconds = Annotated[float, Field(ge=-86400, le=604800)]
StandPose = tuple[Annotated[float, Field(ge=-180, le=180)],
                  Annotated[float, Field(ge=-90, le=90)],
                  Annotated[float, Field(ge=-360, le=360)]]


class Fittings(BaseModel):
    # Browser-placed furniture only. Neither a physical layout edit nor a command to the day.
    blocks_m: list[tuple[Point, Point, Point, Point]] = Field(max_length=384)
    kiosks_m: list[Point] = Field(max_length=8)


class TerminalMovement(BaseModel):
    flight_id: str = Field(min_length=1, max_length=96)
    direction: Literal["departure", "arrival"]
    time_s: float = Field(ge=0, le=604800)
    passengers: int = Field(strict=True, ge=0, le=32)
    gate: str = Field(default="", max_length=48)
    atd_s: float | None = Field(default=None, ge=0, le=604800)
    ata_s: float | None = Field(default=None, ge=0, le=604800)
    gather_s: Seconds | None = None
    boarding_s: Seconds | None = None
    descent_s: list[Seconds] | None = Field(default=None, max_length=32)
    unloaded_s: Seconds | None = None
    asset: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{1,64}$")
    pose: StandPose | None = None


class TerminalWindow(BaseModel):
    movements: list[TerminalMovement] = Field(max_length=768)
    fittings: Fittings | None = None

    @model_validator(mode="after")
    def check_manifest(self):
        # Each traveller has one track in each direction. A return to the same port
        # legitimately has both a departure and an arrival under the same flight ID.
        keys = {(item.flight_id, item.direction) for item in self.movements}
        if len(keys) != len(self.movements):
            raise ValueError("Repeated terminal movement")
        if sum(item.passengers for item in self.movements) > 6000:
            raise ValueError("Terminal window too large")
        for item in self.movements:
            if item.descent_s is not None and len(item.descent_s) != item.passengers:
                raise ValueError("Missing individual arrival times")
            times = [s for s in (item.gather_s, item.boarding_s, item.atd_s) if s is not None]
            if times != sorted(times):
                raise ValueError("Departure events out of sequence")
        return self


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
    @router.post('/vertiports/{identifier}/terminal')
    async def terminal(identifier: str, window: TerminalWindow):
        # Read-only. A time-shifted watch, a replay and a live scenario may show three different days.
        try:
            result = await asyncio.to_thread(
                context.terminal, identifier, [item.model_dump(exclude_none=True) for item in window.movements],
                window.fittings.model_dump() if window.fittings else None,
            )
        except ValueError as error:
            raise HTTPException(422, "Invalid terminal projection", headers=headers) from error
        if result is None:
            raise HTTPException(404, "No terminal floor", headers=headers)
        return JSONResponse(result, headers=headers)

    @router.get('/pilots')
    async def pilots():return await panel('pilots')
    @router.get('/aircraft/{identifier}')
    async def aircraft(identifier:str):return await panel('aircraft',identifier)
    @router.get('/passengers')
    async def passengers():return await panel('passengers')
    return router
