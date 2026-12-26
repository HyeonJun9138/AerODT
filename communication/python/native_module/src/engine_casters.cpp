#include "aerodt/communication/python/engine_casters.hpp"

#include <typeinfo>

#include "aerodt/engine/simulation/hand_leg.hpp"

namespace aerodt::communication::python {

namespace py = pybind11;
using engine::simulation::HandFlownLeg;
using engine::simulation::HandLeg;

namespace {

// The class is bound with manual_takeover's own things, and a day may have an aircraft long before anybody takes it over.
[[nodiscard]] py::handle LegClass() {
  if (!py::detail::get_type_info(typeid(HandLeg))) py::module_::import("foundation.native").attr("load")("hand_leg");
  return py::type::handle_of<HandLeg>();
}

}  // namespace

bool TakeLeg(py::handle given, std::shared_ptr<HandFlownLeg>& leg) {
  if (!given) return false;
  if (given.is_none() || (PyDict_Check(given.ptr()) && PyDict_GET_SIZE(given.ptr()) == 0)) {
    leg = nullptr;
    return true;
  }
  const py::handle type = LegClass();
  if (py::isinstance(given, type)) {
    leg = given.cast<std::shared_ptr<HandLeg>>();
    return true;
  }
  if (!PyDict_Check(given.ptr())) return false;
  leg = type(given).cast<std::shared_ptr<HandLeg>>();
  return true;
}

py::object GiveLeg(const std::shared_ptr<HandFlownLeg>& leg) {
  if (!leg) return py::none();
  [[maybe_unused]] const py::handle type = LegClass();
  return py::cast(std::static_pointer_cast<HandLeg>(leg));
}

}  // namespace aerodt::communication::python
