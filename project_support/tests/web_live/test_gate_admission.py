"""Departure admission must preserve parking capacity under actual delays."""
from copy import deepcopy

from digital_twin.simulation import psu_sequencing as psu
from test_psu_sequencing import sequencer


def flight(identifier, origin, destination, off=0):
    return dict(flight_id=identifier, origin=origin, destination=destination, off_block_s=off)


def bundle(identifier, candidates, capacity, demand):
    return psu.PsuSequencer.departure_bundle(
        identifier, candidates=candidates, capacity=capacity, demand=demand)


def test_single_departure_counts_committed_inbound_aircraft_against_destination():
    candidates = [flight('AB', 'A', 'B')]
    assert bundle('AB', candidates, {'A': 2, 'B': 2}, {'A': 2, 'B': 1}) == ('AB',)
    # One parked aircraft plus one already flying to B fills both future gates.
    assert bundle('AB', candidates, {'A': 2, 'B': 2}, {'A': 2, 'B': 2}) == ()


def test_all_full_two_port_exchange_is_admitted_without_inventing_an_empty_gate():
    candidates = [flight('AB', 'A', 'B'), flight('BA', 'B', 'A')]
    capacity, demand = {'A': 8, 'B': 8}, {'A': 8, 'B': 8}
    before = deepcopy((candidates, capacity, demand))
    assert bundle('AB', candidates, capacity, demand) == ('AB', 'BA')
    assert (candidates, capacity, demand) == before


def test_all_full_three_port_exchange():
    candidates = [flight('AB', 'A', 'B'), flight('BC', 'B', 'C'), flight('CA', 'C', 'A')]
    assert bundle('AB', candidates, dict.fromkeys('ABC', 8), dict.fromkeys('ABC', 8)) == (
        'AB', 'BC', 'CA')


def test_full_destination_can_exchange_along_a_chain_ending_in_spare_capacity():
    candidates = [flight('AB', 'A', 'B'), flight('BC', 'B', 'C')]
    assert bundle('AB', candidates, dict.fromkeys('ABC', 8), {'A': 8, 'B': 8, 'C': 7}) == (
        'AB', 'BC')


def test_finished_aircraft_do_not_supply_speculative_departures():
    # Finished residents have no ready outgoing candidate, regardless of plans
    # elsewhere in the day. A single departure into a full port stays at GATE.
    assert bundle('AB', [flight('AB', 'A', 'B')], {'A': 8, 'B': 8}, {'A': 8, 'B': 8}) == ()


def test_failed_or_not_ready_candidate_removed_by_engine_cannot_close_exchange():
    candidates = [flight('AB', 'A', 'B'), flight('BC', 'B', 'C')]
    assert bundle('AB', candidates, dict.fromkeys('ABC', 8), dict.fromkeys('ABC', 8)) == ()
    assert bundle('CA', candidates, dict.fromkeys('ABC', 8), dict.fromkeys('ABC', 8)) == ()


def test_breadth_first_choice_is_deterministic_then_oldest_then_flight_id():
    candidates = [flight('AB', 'A', 'B'), flight('BD', 'B', 'D', 20),
                  flight('BC', 'B', 'C', 10), flight('BE', 'B', 'E', 10)]
    capacity, demand = dict.fromkeys('ABCDE', 8), {'A': 8, 'B': 8, 'C': 7, 'D': 7, 'E': 7}
    assert bundle('AB', candidates, capacity, demand) == ('AB', 'BC')
    assert bundle('AB', reversed(candidates), capacity, demand) == ('AB', 'BC')
    # A shorter executable chain comes before a longer one, even when the
    # first member of the longer alternative has waited longer.
    demand['C'] = 8
    candidates.append(flight('CE', 'C', 'E', 0))
    assert bundle('AB', candidates, capacity, demand) == ('AB', 'BE')


def test_other_cycle_does_not_repeat_a_port_or_release_the_start_destination():
    candidates = [flight('AB', 'A', 'B'), flight('BC', 'B', 'C'), flight('CB', 'C', 'B')]
    assert bundle('AB', candidates, dict.fromkeys('ABC', 8), dict.fromkeys('ABC', 8)) == ()


def test_converging_exchange_paths_keep_the_first_flight_and_require_a_whole_stand():
    candidates = [flight('AB','A','B'), flight('BC1','B','C',1), flight('BC2','B','C',2),
                  flight('BD','B','D',3), flight('CE','C','E'), flight('DE','D','E'),
                  flight('EF','E','F')]
    capacity = dict.fromkeys('ABCDEF', 8)
    demand = dict.fromkeys(capacity, 8)
    demand['F'] = 7.25
    assert bundle('AB', candidates, capacity, demand) == ()
    demand['F'] = 7
    assert bundle('AB', reversed(candidates), capacity, demand) == ('AB','BC1','CE','EF')


def test_admission_has_no_arbitrary_chain_length_cutoff():
    ports = [f'P{i}' for i in range(20)]
    candidates = [flight(f'F{i}', port, ports[(i + 1) % len(ports)])
                  for i, port in enumerate(ports)]
    assert bundle('F0', candidates, dict.fromkeys(ports, 1), dict.fromkeys(ports, 1)) == tuple(
        f'F{i}' for i in range(20))


def test_unknown_capacity_and_negative_or_empty_origin_demand_are_not_admitted():
    candidates = [flight('AB', 'A', 'B')]
    assert bundle('AB', candidates, {'A': 8}, {'A': 8}) == ()
    for count in (-1, 0):
        assert bundle('AB', candidates, {'A': 8, 'B': 8}, {'A': count, 'B': 7}) == ()
    assert bundle('AB', candidates, {'A': 8, 'B': 8}, {'A': 8, 'B': -1}) == ()


def test_overfull_origin_may_reduce_demand_but_overfull_destination_is_not_admitted():
    candidates = [flight('AB', 'A', 'B'), flight('BA', 'B', 'A')]
    capacity = {'A': 8, 'B': 8, 'UNRELATED': 1}
    assert bundle('AB', candidates, capacity, {'A': 10, 'B': 7, 'UNRELATED': 5}) == ('AB',)
    assert bundle('BA', candidates, capacity, {'A': 10, 'B': 7}) == ()
    assert bundle('AB', candidates, capacity, {'A': 10, 'B': 8}) == ()


def test_self_return_has_no_net_capacity_cost_but_does_not_repair_overfull_port():
    candidates = [flight('AA', 'A', 'A')]
    assert bundle('AA', candidates, {'A': 8}, {'A': 8}) == ('AA',)
    assert bundle('AA', candidates, {'A': 8}, {'A': 9}) == ()


def test_failed_bundle_preparation_releases_only_unused_departure_booking():
    service = sequencer()
    clearance = service.request_departure(
        flight_id='AB', vertiport='A', fato='F1', earliest_s=100, now_s=90)
    other = service.request_departure(
        flight_id='OTHER', vertiport='A', fato='F1', earliest_s=300, now_s=90)
    assert service.defer_departure('AB', '교환 출발 준비 대기')
    assert clearance.state == psu.HOLDING and clearance.reason == '교환 출발 준비 대기'
    assert clearance.used_s is None and clearance.released_s is None
    assert [slot[2] for slot in service.pad('A', 'F1').slots] == ['OTHER']
    assert service.clearance('AB', psu.DEPARTURE) is clearance
    assert other.cleared_s == 300
    retried = service.request_departure(
        flight_id='AB', vertiport='A', fato='F1', earliest_s=110, now_s=100)
    assert retried is clearance and retried.cleared_s == 110
    assert len([slot for slot in service.pad('A', 'F1').slots if slot[2] == 'AB']) == 1


def test_started_or_completed_departure_cannot_be_rolled_back():
    service = sequencer()
    assert not service.defer_departure('MISSING', '대기')
    clearance = service.request_departure(
        flight_id='AB', vertiport='A', fato='F1', earliest_s=100, now_s=90)
    service.mark_used('AB', psu.DEPARTURE, 100)
    before = deepcopy((clearance.as_dict(), service.pad('A', 'F1').slots,
                       service.pad('A', 'F1').observed))
    assert not service.defer_departure('AB', '대기')
    assert (clearance.as_dict(), service.pad('A', 'F1').slots,
            service.pad('A', 'F1').observed) == before
    service.complete('AB', psu.DEPARTURE, 150)
    completed = deepcopy(clearance.as_dict())
    assert not service.defer_departure('AB', '대기')
    assert clearance.as_dict() == completed


def test_deferring_departure_preserves_same_flight_arrival_booking():
    service = sequencer()
    service.request_departure(
        flight_id='ROUNDTRIP', vertiport='A', fato='F1', earliest_s=100, now_s=90)
    arrival = service.request_arrival(
        flight_id='ROUNDTRIP', vertiport='A', fato='F1', stand='G1', earliest_s=600, now_s=90)
    before = deepcopy(arrival.as_dict())
    assert service.defer_departure('ROUNDTRIP', '준비 대기')
    assert arrival.as_dict() == before
    assert [slot[3] for slot in service.pad('A', 'F1').slots] == [psu.ARRIVAL]
