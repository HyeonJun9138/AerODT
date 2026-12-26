"""What stands and moves on the deck, as simple shapes a ray can hit. Calculated in C++: src/scene.cpp."""
from foundation.native import load

_native = load('scene')
ON_DECK_M, OBSTACLE_M, LABELS = _native.ON_DECK_M, _native.OBSTACLE_M, _native.LABELS
Part = _native.Part
SceneObject = _native.SceneObject
DeckScene = _native.DeckScene
structure_object = _native.structure_object
person = _native.person
ground_vehicle = _native.ground_vehicle
parked_aircraft = _native.parked_aircraft
debris = _native.debris
drone = _native.drone
