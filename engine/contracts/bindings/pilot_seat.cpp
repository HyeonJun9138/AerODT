// The class under which Python hands the pilots over to a calculation. It has no methods here: Python talks to the object through
// the class it was made from.
#include "aerodt/engine/contracts/pilot_seat.hpp"

#include <memory>

#include "aerodt/communication/python/binding.hpp"

using aerodt::engine::contracts::PilotSeat;

AERODT_PYTHON_BINDING(pilot_seat) { py::class_<PilotSeat, std::shared_ptr<PilotSeat>>(module, "PilotSeat"); }
