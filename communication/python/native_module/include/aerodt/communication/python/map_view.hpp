#pragma once

// A map of plain values of a C++ object, used from Python like a dict: who has reserved a stand, the bearings
// of a port, the pair of plan row and route that was chosen for a flight. (A map of records is a table, see BindTable in
// record_view.hpp.)
//
//   std::shared_ptr<OrderedMap<StandKey, std::string>> reserved;                       // the member, never null
//   BindMap<OrderedMap<StandKey, std::string>>(module, "StandOwners");                 // once per kind of map
//   DefineMap(stand_timeline, "reserved", &StandTimeline::reserved);
//
// The map is live: `stands.reserved[('VP2', 'G1')] = 'D'` changes the C++ map. It is an object of its own like the lists of
// list_view.hpp: a view keeps the map alive and not its owner, and `kept = engine._assigned_plans` is still the old map after
// `engine._assigned_plans = {}` or a reset that puts a new one there. Values are converted: a set or a tuple that was read from
// the map is a copy. `isinstance(x, dict)` is False (`Mapping` is True).
//
// Not for `engine._active_pads` and the stands of a PSU with vertiport operators: writing into those is a request to somebody
// (`_ActivePadView`, `_ReportedMapping`), and those two small Python classes stay.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <memory>
#include <typeinfo>
#include <utility>

#include "aerodt/communication/python/direct_mapping.hpp"
#include "aerodt/communication/python/python_object.hpp"

namespace aerodt::communication::python {

template <typename Map>
class MapView {
 public:
  explicit MapView(std::shared_ptr<Map> map) : map_(std::move(map)) {}
  [[nodiscard]] Map& Get() const { return *map_; }

 private:
  std::shared_ptr<Map> map_;
};

template <typename Class, typename... Options, typename Owner, typename Map>
void DefineMap(pybind11::class_<Class, Options...>& type, const char* name, std::shared_ptr<Map> Owner::* member) {
  type.def_property(
      name,
      [member](const Class& self) {
        detail::CheckThread(self);
        return MapView<Map>(self.*member);
      },
      [member](Class& self, const pybind11::object& given) {
        detail::CheckThread(self);
        auto map = std::make_shared<Map>();
        detail::FillFrom(*map, given);
        self.*member = std::move(map);
      });
}

template <typename Map>
pybind11::class_<MapView<Map>> BindMap(pybind11::handle scope, const char* name) {
  static_assert(!kPointsInside<typename detail::MapParts<Map>::ValueType>,
                "Python would point into this map: make its values std::shared_ptr and bind it with BindTable");
  namespace py = pybind11;
  using View = MapView<Map>;
  struct Place {
    static Map& Of(PyObject* self) { return detail::ObjectIn<View>(self).Get(); }
  };
  if (const py::handle known = py::detail::get_type_handle(typeid(View), false)) {  // such maps are in use elsewhere too
    scope.attr(name) = known;
    return py::reinterpret_borrow<py::class_<View>>(known);
  }
  py::class_<View> type(scope, name);
  type.def("clear", [](const View& view) { view.Get() = Map(); })
      .def("copy", [](const py::object& self) { return py::dict(self); })
      .def("__copy__", [](const py::object& self) { return py::dict(self); })
      .def("__deepcopy__", [](const py::object& self, const py::object& memo) {
        return py::module_::import("copy").attr("deepcopy")(py::dict(self), memo);
      });
  detail::AddDictBehaviour<detail::MapMapping<Map, Place>>(type);
  return type;
}

}  // namespace aerodt::communication::python
