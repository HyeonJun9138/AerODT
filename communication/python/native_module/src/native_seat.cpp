#include "aerodt/communication/python/native_seat.hpp"

namespace aerodt::communication::python {

namespace py = pybind11;

py::object NativeBehind(py::handle given) {
  const py::object own = py::type::of(given);
  const py::object of_object = py::getattr(given, "__dict__", py::dict());
  for (const py::handle one : own.attr("__mro__").cast<py::tuple>()) {
    const py::object of_class = one.attr("__dict__");
    const py::object as_written = of_class.attr("get")("_as_written");
    if (as_written.is_none()) {
      if (one.is(own)) return {};  // the class has to say so itself, it does not inherit it
      continue;
    }
    for (const auto& [name, method] : as_written.cast<py::dict>()) {
      if (of_object.contains(name) || !of_class.attr("get")(name).is(method)) return {};
    }
  }
  const py::object seat = py::getattr(given, "native_seat", py::none());
  return seat.is_none() ? py::object() : seat;
}

bool IsOfCppClass(py::handle given) {
  PyTypeObject* const type = Py_TYPE(given.ptr());
  const auto& bound = py::detail::all_type_info(type);
  return bound.size() == 1 && bound.front()->type == type;
}

}  // namespace aerodt::communication::python
