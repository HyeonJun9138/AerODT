"""Native recovery from a pre-existing close pair without teleporting either body."""
import math

import pytest

from communication.python.native_pilot import NativePilotLibrary
from engine.simulation.holding_queue import relative
from engine.simulation.scenario_engine import Phase, Route
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot
from test_settled_return_escape import close_pair
from test_paused_queue_escape import point


@pytest.mark.parametrize('reverse', [False, True])
def test_native_close_pair_diverges_then_both_complete_landing(reverse, record_property):
    library = NativePilotLibrary()
    queue, initial = close_pair()
    if reverse:
        initial.reverse()
    escape, merge = point(60, 240), point(500, 0)
    queue.reservations['A']['rejoin'] = merge
    pilots, samples = {}, {}

    def observations():
        return [dict(owner=k,position=(s['latitude_deg'],s['longitude_deg'],s['altitude_m']),
                     velocity=(*s['velocity_ned_mps'][:2],-s['velocity_ned_mps'][2]))
                for k,s in samples.items()]

    try:
        for observed in initial:
            key, start = observed['owner'], observed['position']
            end = merge if key == 'A' else point(500, 300)
            ground, landed = (*start[:2],300.), (*end[:2],300.)
            phases = [Phase('takeoff','fixture ascent',[ground,start],30,2),
                      Phase('descent','approach',[start,end],120,8),
                      Phase('landing','landing',[end,landed],30,1.2)]
            pilot = FlightPilot(library,Route(key,phases,{},{}),0)
            pilots[key] = pilot
            for _ in range(1200):
                sample = pilot.advance(.25)
                if sample['phase_index'] >= 1:
                    break
            else:
                pytest.fail('fixture ascent did not finish')
            for _ in range(160):
                sample = pilot.advance(.25,start)
            samples[key] = sample
        initial_obs = observations()
        initial_gap = math.hypot(*relative(initial_obs[0]['position'],initial_obs[1]['position'])[:2])
        minimum_gap = initial_gap
        escaped = resumed = None
        landed_at = {}
        for step in range(2000):
            obs = observations()
            commands = {}
            for observed in obs:
                key, position = observed['owner'], observed['position']
                claim = queue.reservations[key]
                if key == 'A':
                    clear = queue.transfer_clear(key,position,merge,obs,120,45,35)
                    if clear or resumed is not None:
                        if resumed is None:
                            resumed = step*.25
                        claim.pop('return_hold',None)
                        command = None
                    else:
                        command = claim.setdefault('return_hold',position)
                elif 'A' in landed_at:
                    command = None
                else:
                    clear = queue.transfer_clear(key,position,escape,obs,120,45,35)
                    command = escape if clear else position
                    claim.update(state='moving' if clear else 'blocked')
                    if math.hypot(*relative(position,escape)[:2]) < 8 and math.hypot(*observed['velocity'][:2]) < 1:
                        claim['state'] = 'holding'
                        if escaped is None:
                            escaped = step*.25
                claim['movement_target'] = command or (merge if key == 'A' else point(500,300))
                commands[key] = command
            for key,pilot in pilots.items():
                samples[key] = pilot.advance(.25,commands[key])
                if samples[key]['done'] and samples[key]['grounded']:
                    landed_at.setdefault(key,step*.25)
            current = observations()
            gap = math.hypot(*relative(current[0]['position'],current[1]['position'])[:2])
            minimum_gap = min(minimum_gap,gap)
            if len(landed_at) == 2:
                break
        record_property('initial_horizontal_gap_m',initial_gap)
        record_property('minimum_horizontal_gap_m',minimum_gap)
        record_property('leader_resumed_s',resumed)
        record_property('follower_escaped_s',escaped)
        record_property('landed_at_s',landed_at)
        assert resumed is not None and resumed < 120
        assert escaped is not None and escaped < 120
        assert minimum_gap >= initial_gap-.5, 'native motion worsened the pre-existing infringement'
        assert len(landed_at) == 2, [(k,s['phase_index'],s['done'],s['grounded']) for k,s in samples.items()]
    finally:
        for pilot in pilots.values():
            pilot.close()
