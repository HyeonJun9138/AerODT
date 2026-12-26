"""Interpret provider values here, not inside transport or rendering. Read and checked in C++: bindings and src/state_estimation.cpp."""
from foundation.native import load

read_observations = load('state_estimation').read_observations


def aircraft_observations(record):
    """The usable rows of a record of a provider, one dict after another."""
    yield from read_observations(record.format, record.payload).rows()
