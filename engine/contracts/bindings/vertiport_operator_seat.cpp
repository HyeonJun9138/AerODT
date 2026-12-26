// The class under which Python hands the operators over to a calculation. It has no methods here: Python talks to the object
// through the class it was made from.
#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"

#include <memory>

#include "aerodt/communication/python/binding.hpp"

using aerodt::engine::contracts::VertiportOperatorSeat;

AERODT_PYTHON_BINDING(vertiport_operator_seat) {
  py::class_<VertiportOperatorSeat, std::shared_ptr<VertiportOperatorSeat>>(module, "VertiportOperatorSeat");
}
