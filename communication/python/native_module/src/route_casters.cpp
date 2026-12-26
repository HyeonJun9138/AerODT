#include "aerodt/communication/python/route_casters.hpp"

#include <string>
#include <utility>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace aerodt::communication::python {

using engine::simulation::PassengerWalk;
using engine::simulation::RouteKey;

RouteKey ToRouteKey(pybind11::handle source) {
  namespace py = pybind11;
  if (source.is_none()) return RouteKey();
  if (PyUnicode_Check(source.ptr())) return RouteKey(source.cast<std::string>());
  if (PyLong_Check(source.ptr())) return RouteKey(source.cast<std::int64_t>());
  if (PyFloat_Check(source.ptr())) return RouteKey(PyFloat_AS_DOUBLE(source.ptr()));
  if (PyTuple_Check(source.ptr()) || PyList_Check(source.ptr())) {
    RouteKey::Parts parts;
    parts.reserve(py::len(source));
    for (auto part : source) parts.push_back(ToRouteKey(part));
    return RouteKey::Of(std::move(parts));
  }
  throw py::type_error("a route key is made of texts, numbers and tuples, not " +
                       std::string(Py_TYPE(source.ptr())->tp_name));
}

pybind11::object FromRouteKey(const RouteKey& key) {
  namespace py = pybind11;
  struct Writer {
    py::object operator()(std::monostate) const { return py::none(); }
    py::object operator()(std::int64_t whole) const { return py::int_(whole); }
    py::object operator()(double real) const { return py::float_(real); }
    py::object operator()(const std::string& text) const { return py::str(text); }
    py::object operator()(const RouteKey::Parts& parts) const {
      py::tuple all(parts.size());
      for (std::size_t at = 0; at < parts.size(); ++at) all[at] = FromRouteKey(parts[at]);
      return all;
    }
  };
  return std::visit(Writer{}, key.value());
}

std::shared_ptr<const PassengerWalk> ToWalk(pybind11::handle source) {
  if (source.is_none()) return nullptr;
  auto walk = std::make_shared<PassengerWalk>();
  walk->record = ToJson(source);
  walk->duration_s = walk->record.RealIf("duration_s").value_or(0.0);
  return walk;
}

pybind11::object FromWalk(const std::shared_ptr<const PassengerWalk>& walk) {
  if (!walk) return pybind11::none();
  return SharedFace(walk, [&] { return FromJson(walk->record); });
}

}  // namespace aerodt::communication::python
