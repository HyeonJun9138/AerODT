"""In-flight route intent of a cockpit; its aircraft library owns the motion. Calculated in C++: src/manual_autopilot.cpp."""
from foundation.native import load

ManualAutopilot = load('manual_autopilot').ManualAutopilot
