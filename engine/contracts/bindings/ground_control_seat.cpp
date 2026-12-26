// The class under which Python hands the ground control over to a calculation. It has no methods here: Python talks to the
// object through the class it was made from.
#include "aerodt/engine/contracts/ground_control_seat.hpp"

#include <memory>

#include "aerodt/communication/python/binding.hpp"

using aerodt::engine::contracts::GroundControlSeat;

AERODT_PYTHON_BINDING(ground_control_seat) {
  py::class_<GroundControlSeat, std::shared_ptr<GroundControlSeat>>(module, "GroundControlSeat");
}
