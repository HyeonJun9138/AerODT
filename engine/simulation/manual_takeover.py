"""One airframe of a scheduled day, flown by a person instead of the model.

Its place comes from whoever holds the stick, and its permissions have to be asked for. Everything else stays: the aircraft
keeps its flight, its stand and its place in the sequence, and the others see it where it is. A person can also leave without a
permission or fly through a hold. Nothing is prevented: it is said to the pilot and written down.

Written in C++: manual_takeover.hpp, and hand_leg.hpp for what `aircraft.external` holds. The messages of the pilot get their
number from `new_message_id` here: a comparison puts its own into this module.
"""
from engine.contracts.pilot_psu import new_message_id
from foundation.native import load

_native = load('manual_takeover')
PHASE_MANUAL, PHASE_MANUAL_GROUND = _native.PHASE_MANUAL, _native.PHASE_MANUAL_GROUND
OFFER_WINDOW_S, INITIAL_DEPARTURE_PRIORITY_S = _native.OFFER_WINDOW_S, _native.INITIAL_DEPARTURE_PRIORITY_S

_flight_of, next_flight = _native._flight_of, _native.next_flight
candidates, models = _native.candidates, _native.models
hand_over, continue_flight, release = _native.hand_over, _native.continue_flight, _native.release
assignment, place = _native.assignment, _native.place
prepare_initial_departure, initial_departure_owner = _native.prepare_initial_departure, _native.initial_departure_owner

request_departure, advance_request = _native.request_departure, _native.advance_request
request_arrival, request_hold, request = _native.request_arrival, _native.request_hold, _native.request
advisory, check = _native.advisory, _native.check
