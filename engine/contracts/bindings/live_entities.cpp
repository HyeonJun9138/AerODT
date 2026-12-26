// The Python face of finished entities. Whoever only passes them on (the twin's world, the stream, the past of the risk
// calculation) asks this object and never makes the dataclasses; everybody else walks over it like over a tuple.
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/live_entities_face.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using python::EntitiesFace;

namespace {

[[nodiscard]] bool RepeatsAName(const EntitiesFace& self) {
  std::unordered_set<std::string_view> names;
  for (const contracts::TwinEntity& entity : self.Entities()->All())
    if (!names.insert(entity.entity_id).second) return true;
  return false;
}

[[nodiscard]] bool HasOnlyFinitePlaces(const EntitiesFace& self) {
  for (const contracts::TwinEntity& entity : self.Entities()->All())
    for (const contracts::Number& coordinate : entity.position_ecef_m)
      if (!std::isfinite(coordinate)) return false;
  return true;
}

[[nodiscard]] py::tuple Slice(EntitiesFace& self, const py::slice& range) {
  py::ssize_t start = 0, stop = 0, step = 0, count = 0;
  if (!range.compute(static_cast<py::ssize_t>(self.Size()), &start, &stop, &step, &count)) throw py::error_already_set();
  py::tuple part(static_cast<std::size_t>(count));
  for (py::ssize_t at = 0; at < count; ++at, start += step) part[static_cast<std::size_t>(at)] = self.At(static_cast<std::size_t>(start));
  return part;
}

[[nodiscard]] py::tuple ToTuple(EntitiesFace& self) {
  py::tuple all(self.Size());
  for (std::size_t i = 0; i < self.Size(); ++i) all[i] = self.At(i);
  return all;
}

// The entities of these kinds: this very object when that is all of them, a tuple otherwise.
[[nodiscard]] py::object Only(const py::object& self_object, const py::object& kinds) {
  auto& self = self_object.cast<EntitiesFace&>();
  const auto entities = self.Entities()->All();
  std::vector<std::size_t> chosen;
  chosen.reserve(entities.size());
  const std::string* last = nullptr;  // a fleet is all of one kind
  bool wanted = false;
  for (std::size_t i = 0; i < entities.size(); ++i) {
    if (!last || entities[i].kind != *last) {
      last = &entities[i].kind;
      wanted = kinds.contains(py::str(*last));
    }
    if (wanted) chosen.push_back(i);
  }
  if (chosen.size() == entities.size() && !chosen.empty()) return self_object;
  py::tuple part(chosen.size());
  for (std::size_t i = 0; i < chosen.size(); ++i) part[i] = self.At(chosen[i]);
  return part;
}

[[nodiscard]] py::object Equals(EntitiesFace& self, const py::object& other) {
  if (py::isinstance<EntitiesFace>(other)) {
    const auto& first = self.Entities();
    const auto& second = other.cast<const EntitiesFace&>().Entities();
    if (first == second) return py::bool_(true);
    const auto a = first->All(), b = second->All();
    return py::bool_(std::equal(a.begin(), a.end(), b.begin(), b.end()));
  }
  if (!PyTuple_Check(other.ptr())) return py::reinterpret_borrow<py::object>(Py_NotImplemented);
  return py::bool_(ToTuple(self).equal(other));
}

}  // namespace

AERODT_PYTHON_BINDING(live_entities) {
  py::class_<EntitiesFace, std::shared_ptr<EntitiesFace>> face(module, "LiveEntities", python::CollectsCycles<EntitiesFace>(),
                                                               "Finished entities of the twin, a sequence of TwinEntity.");
  face.def("__len__", &EntitiesFace::Size)
      .def("__getitem__", [](EntitiesFace& self, py::ssize_t at) {
        const auto count = static_cast<py::ssize_t>(self.Size());
        if (at < 0) at += count;
        if (at < 0 || at >= count) throw py::index_error("tuple index out of range");
        return self.At(static_cast<std::size_t>(at));
      })
      .def("__getitem__", &Slice)
      .def("__iter__", [](const py::object& self) {
        return py::reinterpret_steal<py::object>(PySeqIter_New(self.ptr()));
      })
      .def("__eq__", &Equals, py::is_operator())
      .def("__repr__", [](EntitiesFace& self) { return py::repr(ToTuple(self)); })
      .def("__reduce__", [](EntitiesFace& self) {  // a copy, and what is sent to another process, is an ordinary tuple
        return py::make_tuple(py::module_::import("builtins").attr("tuple"), py::make_tuple(ToTuple(self)));
      })
      .def("only", &Only, py::arg("kinds"))
      .def_property_readonly("repeats_a_name", &RepeatsAName)
      .def_property_readonly("has_only_finite_places", &HasOnlyFinitePlaces);
  face.attr("__hash__") = py::none();
  py::module_::import("collections.abc").attr("Sequence").attr("register")(face);
}
