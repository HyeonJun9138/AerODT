"""Read-only operational views shared by Simulation and Physical observations.

The caller owns the engine and serializes reads against its tick. This mixin
never advances it, commands a pilot, or owns a second runtime state.
"""
from copy import deepcopy
import math

from digital_twin.model_library import flight_plan, flight_schedule, passenger_boarding, terminal_board


def _segment_distance(p, a, b):
    dx, dy = b[0]-a[0], b[1]-a[1]
    length = dx*dx+dy*dy
    t = max(0, min(1, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)) if length else 0
    return math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dy)


def marshaller_post(layout, gate, aircraft_radius):
    """Deterministic deck-local post outside swept taxi/stand/pad envelopes."""
    corners = layout.get("platform", {}).get("corners_m", [])
    if len(corners) != 4:
        return None
    # Work in the platform rectangle axes so rotated layouts stay on the deck.
    origin=corners[0]
    u=(corners[1][0]-origin[0], corners[1][1]-origin[1])
    v=(corners[3][0]-origin[0], corners[3][1]-origin[1])
    width,height=math.hypot(*u),math.hypot(*v)
    if min(width,height)<=2:
        return None
    u=tuple(x/width for x in u);v=tuple(x/height for x in v)
    local = passenger_boarding.deck_axes(layout)[0]
    facilities, _ = passenger_boarding.deck_obstacles(layout, local)
    def safe(p):
        delta=(p[0]-origin[0],p[1]-origin[1])
        x=sum(a*b for a,b in zip(delta,u));y=sum(a*b for a,b in zip(delta,v))
        if not (1<=x<=width-1 and 1<=y<=height-1) or passenger_boarding.blocked(local(p), facilities):return False
        rounded=min(float(layout['platform'].get('corner_radius_m',0)),width/2,height/2)
        if rounded>1:
            cx=max(rounded,min(width-rounded,x));cy=max(rounded,min(height-rounded,y))
            if math.hypot(x-cx,y-cy)>rounded-1:return False
        for edge in layout.get('edges',[]):
            points=edge.get('points_m',[])
            clearance=max(aircraft_radius,float(edge.get('width_m',0))/2)+2
            if any(_segment_distance(p,a,b)<clearance for a,b in zip(points,points[1:])):return False
        for kind in ('gates','fatos','chargers','boarding_points'):
            for place in layout.get(kind,[]):
                r=max(aircraft_radius,float(place.get('radius_m',0)))+2 if kind=='gates' else float(place.get('safety_radius_m',place.get('radius_m',2)))+2
                if math.dist(p,place['center_m'])<r:return False
        return True
    center=gate['center_m']
    radius=max(float(gate.get('radius_m',6)),aircraft_radius)+3
    for distance in (radius,radius+4,radius+8):
        for i in range(24):
            angle=i*math.tau/24
            point=(center[0]+distance*math.cos(angle),center[1]+distance*math.sin(angle))
            if safe(point):return point
    return None


class ScenarioObservation:
    _DEPARTURE_PHASES = ("gate_out", "takeoff")
    _ARRIVAL_PHASES = ("landing", "gate_in", "charge")

    def state_for(self, aircraft):
        return self.engine._state(aircraft)

    def flight_detail_for(self, flight_id):
        return self.engine.flight_detail(flight_id)

    def aircraft(self, aircraft_id):
        """One airframe, whether it is flying or standing on a deck."""
        if self.engine is None:
            return None
        found = self.engine.aircraft.get(aircraft_id) or self.engine.aircraft.get(
            str(aircraft_id).split(":", 1)[-1])
        if found is None:
            return None
        state = self.state_for(found)
        detail = self.flight_detail_for(state["flight_id"]) if state["flight_id"] else None
        return {"state": state, "flight": (detail or {}).get("flight"),
                "clearance": (detail or {}).get("clearance"),
                "events": (detail or {}).get("events", []),
                "turnaround_ready_s": round(found.ready_s, 1),
                "completed": found.completed, "remaining": max(0, len(found.flights) - found.next_flight)}


    def passengers(self):
        """Everybody walking to or from an aircraft right now, and their path.

        Only the aircraft actually loading or unloading are in it, so the list
        is a handful even on a busy morning; the display draws the ones it can
        see and leaves the rest as a count.
        """
        if self.engine is None:
            return None
        now, walking, cabins = self.engine.time_s, [], []
        for aircraft in self.engine.aircraft.values():
            flow = self.engine._passenger_flow(aircraft, now)
            cabins.append({"aircraft_id":aircraft.aircraft_id, "on_board":(flow or {}).get("on_board",0)})
            if not flow or flow["phase"] == "aboard":
                continue
            unloading = aircraft.unloading
            schedule = (unloading or {}).get("schedule") if unloading else (
                aircraft.route.boarding if aircraft.route else None)
            if not schedule:
                continue
            walking.append({
                "aircraft_id": aircraft.aircraft_id, "flight_id": flow.get("flight_id")
                or (aircraft.flight or {}).get("flight_id") or (unloading or {}).get("flight_id"),
                "phase": flow["phase"], "vertiport": flow["vertiport"], "stand": flow["stand"],
                "elapsed_s": flow["elapsed_s"], "duration_s": flow["duration_s"],
                "count": flow["count"], "on_board": flow["on_board"],
                # People stand on the deck, not on the ground under it. The
                # engine has already resolved that height for the route, so the
                # display does not sample terrain to place a walk.
                "deck_m": round(self.engine._deck_height(flow["vertiport"]), 2)
                if flow.get("vertiport") else None,
                "walk": {"count": schedule["count"], "path": schedule["path"],
                         "distances_m": schedule["distances_m"], "walk_mps": schedule["walk_mps"],
                         "walk_s": schedule["walk_s"], "enter_s": schedule["enter_s"],
                         "release_s": schedule["release_s"], "duration_s": schedule["duration_s"],
                         "asset_id": schedule["asset_id"], "height_m": schedule["height_m"],
                         "door_side":schedule.get("door_side"),
                         "path_height_offsets_m":schedule.get("path_height_offsets_m"),
                         **{k: schedule[k] for k in ("passenger_routes", "boarding_motion", "walk_height_m", "walk_width_m", "walk_visible", "exterior_limit_m",
                                                      "lounge")
                            if k in schedule},
                         # The crew path is already in crew_schema 2. Older airframes
                         # still need its two timing cues to animate the steps.
                         **({"crew": {k: schedule["crew"][k] for k in ("at_post_s", "hold_s")
                                      if k in schedule["crew"]}} if schedule.get("crew") else {}),
                         "datum": schedule.get("datum"), "alighting": flow["phase"] == "alighting"},
            })
        walking.extend(self._gathering(now))
        parked = []
        busy = {a.ground['equipment'] for a in self.engine.aircraft.values()
                if a.ground and a.ground.get('carrier')}
        for port in self.engine._vertiports:
            layout = self.engine._layout(port)
            for key, (bay, _, heading) in self.engine.carrier_homes(port).items():
                if key in busy:
                    continue
                lat, lon = flight_plan._local_to_global(layout['frame'], bay[1], bay[0])
                parked.append(dict(equipment=key, vertiport=port, latitude=lat, longitude=lon,
                                   heading_deg=heading, deck_m=self.engine._deck_height(port)))
        return {"schema_version": 1, "time_s": round(now, 1),
                "parked_carriers": parked,
                "clock": flight_schedule.clock_text(now), "aircraft": walking, "cabins":cabins,
                "crew": self._ground_crew(now), "crew_schema": 2, "crew_stations": self._crew_keeper.stations(self.engine),
                "crew_asset_id": "kenney_blocky_person_q"}

    # A parked aircraft's next passengers come up in its stand's lounge lift and stand in the queue about ten minutes before
    # the flight can be dispatched (2026-11-23). Display only: the boarding schedule made at dispatch starts from the
    # same places in the queue, and nothing here changes when anybody boards.
    def _gathering(self, now):
        from digital_twin.model_library.passenger_boarding import GATHER_S, gathering
        engine, out = self.engine, []
        paths = self.__dict__.setdefault("_lounge_paths", {})
        for aircraft in engine.aircraft.values():
            g = aircraft.ground
            if (aircraft.phase == "gate_out" and g and g.get("carrier_gate")
                    and (not g.get("carrier") or g["carrier"].phase in ("approach", "engage"))):
                flight = aircraft.flight
            elif aircraft.phase == "parked" and aircraft.flight is None and aircraft.next_flight < len(aircraft.flights):
                flight = engine.flights.get(aircraft.flights[aircraft.next_flight])
            else:
                continue
            if not flight or flight.get("origin") != aircraft.vertiport or not aircraft.stand:
                continue
            expected = max(float(flight.get("off_block_s") or 0.0), float(aircraft.ready_s or 0.0))
            if now < expected - GATHER_S:
                continue
            count = min(int(flight.get("passengers") or 0), int(flight.get("seats") or 0) or 4)
            # Walking paths are read-only, like the boarding schedule. A
            # different party, lounge edit or frame change needs a new path.
            layout = engine._layout(aircraft.vertiport)
            shelter = next((p for p in layout.get("boarding_points", ()) if p["gate"] == aircraft.stand), None)
            geometry = layout.get("frame"), shelter, count
            key = aircraft.vertiport, aircraft.stand
            cached = paths.get(key)
            if cached is None or cached[0] != geometry:
                schedule = gathering(layout, aircraft.stand, count)
                if len(paths) >= 512:
                    paths.clear()
                paths[key] = deepcopy(geometry), schedule
            else:
                schedule = cached[1]
            if not schedule:
                continue
            out.append({"aircraft_id": aircraft.aircraft_id, "flight_id": flight["flight_id"], "phase": "gathering",
                        "vertiport": aircraft.vertiport, "stand": aircraft.stand,
                        # held just short of the boarding's start until the aircraft is actually dispatched
                        "elapsed_s": round(min(now - expected, -0.5), 1), "duration_s": 0.0, "count": count, "on_board": 0,
                        "deck_m": round(engine._deck_height(aircraft.vertiport), 2),
                        "walk": {**schedule, "datum": None}})
        return out

    # The ground crew: each stand's stair hand, marshaller and charging hand, as timelines (ground_crew.py, 2026-11-25).
    def _ground_crew(self, now):
        from user_application.uam_mission.ground_crew import GroundCrew
        keeper = self.__dict__.get("_crew_keeper")
        if keeper is None or keeper.engine is not self.engine:
            keeper = self._crew_keeper = GroundCrew()
            keeper.engine = self.engine
        return keeper.rows(self.engine, now)


    def _movement(self, aircraft, vertiport_id):
        """Where this aircraft is going on this deck's surface, or None.

        The deck's own stages are the two ground runs and the two verticals.
        A gate is where it stands and a pad is where it leaves or arrives, so
        the movement is one of stand -> pad, pad -> stand, or a pad on its own.
        """
        phase, route, flight = aircraft.phase, aircraft.route, aircraft.flight
        if flight is None or route is None:
            return None
        departing = phase in self._DEPARTURE_PHASES
        arriving = phase in self._ARRIVAL_PHASES
        if not departing and not arriving:
            return None
        deck = flight["origin"] if departing else flight["destination"]
        if deck != vertiport_id:
            return None
        end = route.departure if departing else route.arrival
        fato = (end or {}).get("fato") or flight.get(
            "departure_fato" if departing else "arrival_fato")
        if departing:
            stand = aircraft.stand or (end or {}).get("gate") or flight.get("departure_stand") or None
        elif phase == "charge":
            stand = aircraft.stand
        else:
            stand = aircraft.clearance.stand if aircraft.clearance else None
        places = {"gate_out": (stand, fato), "gate_in": (fato, stand),
                  "takeoff": (fato, None), "landing": (None, fato), "charge": (stand, stand)}
        origin, target = places.get(phase, (None, None))
        g = getattr(aircraft, 'ground', None)
        handling = g and g.get('carrier_gate') and (not g.get('carrier') or g['carrier'].phase != 'loaded'
                                                    or aircraft.speed_mps < .01)
        return {"aircraft_id": aircraft.aircraft_id,
                **({"taxiing": False} if handling else {}),
                "flight_id": flight["flight_id"], "phase": phase,
                'instruction':dict(aircraft.instruction),
                'ground_waiting':self.state_for(aircraft)['ground_waiting'],
                'gate_assignment':self.engine._gate_assignment(aircraft),
                "direction": "departure" if departing else "arrival",
                "stand": stand, "fato": fato, "from": origin, "to": target,
                # The surface it is on right now: the pair a taxiway run joins,
                # or the pad it is standing on. The display marks its own layout
                # from this; the engine does not route along the ground itself.
                "on_ground": phase in ("gate_out", "gate_in"),
                "counterpart": flight["destination"] if departing else flight["origin"]}


    def vertiport(self, vertiport_id):
        """What one deck is doing: who is on it, who is coming, who is waiting."""
        if self.engine is None:
            return None
        standing, inbound, outbound, holding = [], [], [], []
        for aircraft in self.engine.aircraft.values():
            state = self.state_for(aircraft)
            if state["phase"] == "parked" and state["vertiport"] == vertiport_id:
                standing.append(state)
            elif state["destination"] == vertiport_id:
                (holding if state["holding"] else inbound).append(state)
            elif state["origin"] == vertiport_id and state["airborne"]:
                outbound.append(state)
        pads = {}
        for (vertiport, fato), timeline in self.engine.psu._pads.items():
            if vertiport == vertiport_id:
                pads[fato] = [{"from_s": round(start, 1), "to_s": round(end, 1),
                               "flight_id": flight, "kind": kind}
                              for start, end, flight, kind in timeline.slots][-8:]
        movements = [found for found in
                     (self._movement(aircraft, vertiport_id) for aircraft in self.engine.aircraft.values())
                     if found is not None]
        report = (self.engine.psu.resource_monitor.report(vertiport_id, self.engine.time_s)
                  if self.engine.psu.resource_monitor is not None else None)
        # What the deck's own board reads, from the day as written plus whatever
        # each of those flights is doing now. It rides on this answer rather than
        # a route of its own: the page already asks for this every few seconds,
        # and a second request for the same deck would say the same thing a
        # moment later, which is how two screens come to disagree.
        live = {}
        for aircraft in self.engine.aircraft.values():
            state = self.state_for(aircraft)
            if state.get("flight_id"):
                live[state["flight_id"]] = state
        return {"vertiport_id": vertiport_id, "clock": flight_schedule.clock_text(self.engine.time_s),
                "board": terminal_board.board(self.engine.flights, live, vertiport_id, self.engine.time_s),
                # The pad bookings below are in the day's own seconds, so the
                # display needs the same clock to say which of them is now.
                "time_s": round(self.engine.time_s, 1),
                "standing": standing, "inbound": inbound, "outbound": outbound, "holding": holding,
                "movements": movements,
                "carriers": self.engine.carrier_status(vertiport_id),
                "deck_m": self.engine._deck_height(vertiport_id) if self.engine._layout(vertiport_id) else None,
                "pads": pads,
                "stands": {stand: flight for (place, stand), flight
                           in self.engine.psu._stands.by_stand.items() if place == vertiport_id},
                "stand_reservations": {stand:flight for (place,stand),flight
                           in self.engine.psu._stands.reserved.items() if place==vertiport_id},
                "resource_report": report.as_dict() if report else None}


    def vertiport_summary(self):
        """Every deck at once: what is on it, coming to it and waiting for it.

        The per-deck view answers one vertiport at a time, which is right for its
        operator and wrong for the PSU, who is watching all of them. Asking for
        eighteen decks every few seconds to build this in the browser would be
        eighteen requests for one screen; this is the same answer in one.
        """
        if self.engine is None:
            return None
        decks = {}
        traffic, arrivals = [], []

        def row(vertiport_id):
            return decks.setdefault(vertiport_id, {"vertiport_id": vertiport_id, "standing": 0,
                                                   "inbound": 0, "outbound": 0, "holding": 0,
                                                   "moving": 0, "stands_taken": [], "pads_busy": []})

        for aircraft in self.engine.aircraft.values():
            state = self.state_for(aircraft)
            # The PSU also watches departures that have no arrival clearance yet.
            # Keep the two projections on the same tick without sending flight
            # histories, guidance or the full pilot/energy telemetry for the fleet.
            instruction = state.get("instruction") or {}
            pending = None
            if (not aircraft.flight and state["phase"] == "parked" and instruction.get("action") == "departure_wait"
                    and aircraft.next_flight < len(aircraft.flights)):
                candidate = self.engine.flights.get(aircraft.flights[aircraft.next_flight])
                # A future off-block time is a schedule, not a departure queue.
                if candidate and candidate["off_block_s"] <= self.engine.time_s:
                    pending = candidate
            if aircraft.flight or pending:
                track = {key: state[key] for key in (
                    "aircraft_id", "flight_id", "phase", "origin", "destination", "vertiport",
                    "latitude_deg", "longitude_deg", "heading_deg", "altitude_m", "battery_pct",
                    "ground_waiting", "carrier_pending", "carrier_wait_s", "hold_seconds", "engine", "pilot_failed",
                ) if key in state}
                if pending:
                    track.update(flight_id=pending["flight_id"], destination=pending["destination"],
                                 off_block_s=pending["off_block_s"])
                clearance = state.get("clearance")
                if aircraft.flight and clearance and clearance.get("released_s") is None:
                    arrivals.append(dict(clearance, aircraft_id=aircraft.aircraft_id, phase=state["phase"],
                                         ground_waiting=state.get("ground_waiting", False), instruction=instruction))
                else:
                    track["instruction"] = {key: instruction[key] for key in (
                        "action", "reason", "clearance", "clearance_reason", "traffic_id", "blocked_by",
                        "wait_seconds", "entry_s", "ready_s", "holding_slot", "holding_target",
                    ) if key in instruction}
                traffic.append(track)
            if state["phase"] == "parked" and state["vertiport"]:
                found = row(state["vertiport"])
                found["standing"] += 1
            elif state["destination"]:
                found = row(state["destination"])
                found["holding" if state["holding"] else "inbound"] += 1
            elif state["origin"] and state["airborne"]:
                row(state["origin"])["outbound"] += 1
            # Whichever deck's surface it is on is also that deck's business.
            for place in (aircraft.flight or {}).get("origin"), (aircraft.flight or {}).get("destination"):
                if place and self._movement(aircraft, place):
                    row(place)["moving"] += 1
        for (vertiport,stand),_aircraft in self.engine.psu._stands.by_stand.items():
            row(vertiport)['stands_taken'].append(stand)
        now = self.engine.time_s
        for (vertiport, fato), timeline in self.engine.psu._pads.items():
            if any(start <= now < end for start, end, _flight, _kind in timeline.slots):
                row(vertiport)["pads_busy"].append(fato)
        for found in decks.values():
            found["stands_taken"] = sorted(set(found["stands_taken"]))
            found["pads_busy"] = sorted(set(found["pads_busy"]))
        return {"clock": flight_schedule.clock_text(self.engine.time_s),
                "time_s": self.engine.time_s,
                "traffic": traffic, "arrivals": arrivals,
                "vertiports": [decks[key] for key in sorted(decks)]}


    def pilot_operations(self):
        if self.engine is None:
            return {"schema_version": 1, "loaded": False, "aircraft": []}
        return {"schema_version": 1, "loaded": True, "state": self.state,
                "time_s": self.engine.time_s, "clock": flight_schedule.clock_text(self.engine.time_s),
                "aircraft": [self.state_for(a) for a in self.engine.aircraft.values()
                             if a.flight is not None],
                "policy": self.engine.policy['pilot']}


