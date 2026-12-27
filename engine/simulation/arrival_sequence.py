"""Compare feasible touchdown sequences for one FATO using current arrival observations.

`plan_arrivals(queue, observations, pad, now, buffer_s, tuning, *, occupied_until=None)` keeps grants and uncontested
openings and compares alternatives only among pending arrivals (`arrival_sequence.hpp`).

`ReservePriority` keeps which arrivals land first because their charge runs low (`reserve_priority.hpp`).
"""
from foundation.native import load

plan_arrivals = load('arrival_sequence').plan_arrivals
ReservePriority = load('reserve_priority').ReservePriority
