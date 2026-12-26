"""Finished entities of the twin in one object: a sequence of TwinEntity that also has its text for the live stream.

The fleet of a scheduled day arrives like this. Its Python objects are made when somebody first looks at one of them;
what only passes the entities on (the world, the stream, the past of the risk calculation) never asks for them.
"""
from foundation.native import load

LiveEntities = load('live_entities').LiveEntities
