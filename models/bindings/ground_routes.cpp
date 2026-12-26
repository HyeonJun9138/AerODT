#include "aerodt/models/ground_routes.hpp"

#include <pybind11/operators.h>

#include <array>
#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace models = aerodt::models;

namespace {

using Route = std::shared_ptr<models::RouteGeometry>;

[[nodiscard]] double ToNumber(PyObject* value) {
  const double number = PyFloat_AsDouble(value);
  if (number == -1.0 && PyErr_Occurred()) throw py::error_already_set();
  return number;
}

// Any sequence of two numbers.
[[nodiscard]] models::GroundPoint ToPoint(py::handle source) {
  const auto pair =
      py::reinterpret_steal<py::object>(PySequence_Fast(source.ptr(), "a ground point is a north and an east coordinate"));
  if (!pair) throw py::error_already_set();
  if (PySequence_Fast_GET_SIZE(pair.ptr()) != 2) throw py::value_error("a ground point is a north and an east coordinate");
  return {ToNumber(PySequence_Fast_GET_ITEM(pair.ptr(), 0)), ToNumber(PySequence_Fast_GET_ITEM(pair.ptr(), 1))};
}

[[nodiscard]] std::vector<models::GroundPoint> ToPoints(py::handle source) {
  const auto items = py::reinterpret_steal<py::object>(PySequence_Fast(source.ptr(), "a path is a sequence of points"));
  if (!items) throw py::error_already_set();
  std::vector<models::GroundPoint> points(static_cast<std::size_t>(PySequence_Fast_GET_SIZE(items.ptr())));
  for (std::size_t i = 0; i < points.size(); ++i) {
    points[i] = ToPoint(PySequence_Fast_GET_ITEM(items.ptr(), static_cast<Py_ssize_t>(i)));
  }
  return points;
}

[[nodiscard]] py::tuple ToTuple(const models::GroundPoint& point) { return py::make_tuple(point.north_m, point.east_m); }

[[nodiscard]] py::tuple ToTuple(std::span<const models::GroundPoint> points) {
  py::tuple result(points.size());
  for (std::size_t i = 0; i < points.size(); ++i) result[i] = ToTuple(points[i]);
  return result;
}

[[nodiscard]] py::tuple ToTuple(std::span<const double> values) {
  py::tuple result(values.size());
  for (std::size_t i = 0; i < values.size(); ++i) result[i] = values[i];
  return result;
}

[[nodiscard]] py::tuple ToTuple(const models::GroundBounds& bounds) {
  return py::make_tuple(bounds.min_north_m, bounds.min_east_m, bounds.max_north_m, bounds.max_east_m);
}

[[nodiscard]] py::tuple ToTuple(const std::vector<models::ArcInterval>& stretches) {
  py::tuple result(stretches.size());
  for (std::size_t i = 0; i < stretches.size(); ++i) result[i] = py::make_tuple(stretches[i].low_m, stretches[i].high_m);
  return result;
}

[[nodiscard]] py::object ToTuple(const std::optional<models::SegmentPart>& part) {
  if (!part) return py::none();
  return py::make_tuple(part->low, part->high);
}

// The tuple made for a list inside a route. The same one for everybody who asks, also when only C++ holds the route and Python
// gets a new object for it at every look: `route_geometry` finds a path by the object.
template <typename Item>
[[nodiscard]] py::object Shown(const Route& route, std::span<const Item> items) {
  return aerodt::communication::python::SharedFace({route, items.data()}, [&] { return ToTuple(items); });
}

// Both routes whole, unless a part of one is given.
[[nodiscard]] py::tuple Occupied(models::RouteOverlapTable& overlaps, const Route& route, const Route& other, double radius_m,
                                 double start_m, std::optional<double> end_m, double other_start_m,
                                 std::optional<double> other_end_m) {
  return ToTuple(overlaps.OccupiedIntervals(route, other, radius_m, {start_m, end_m.value_or(route->LengthM())},
                                            {other_start_m, other_end_m.value_or(other->LengthM())}));
}

// What Python callers keep: they name a route by its points and a pair by two routes, tick after tick. Used with the
// interpreter lock held.
class Known {
 public:
  // An aircraft's path is the same tuple object for as long as it rolls, so the object finds its route without a look
  // at its points; the entry keeps the tuple alive, so that its address cannot come to mean another one. Equal
  // paths share one route.
  [[nodiscard]] py::object RouteOf(const py::object& path) {
    const std::size_t count = py::len(path);
    if (count == 1) return py::cast(std::make_shared<models::RouteGeometry>(ToPoints(path)));
    const bool is_tuple = PyTuple_CheckExact(path.ptr());
    if (is_tuple) {
      const auto found = by_object_.find(path.ptr());
      if (found != by_object_.end()) return found->second.second;
    }
    py::object route = Find(path);
    if (!route) {
      if (count == 0) throw py::index_error("tuple index out of range");
      route = py::cast(std::make_shared<models::RouteGeometry>(ToPoints(path)));
      if (recent_.size() >= kEqualPaths) older_ = std::exchange(recent_, py::dict());
      recent_[path] = route;
    }
    if (is_tuple) {
      if (by_object_.size() >= kPathObjects) by_object_.clear();
      by_object_.emplace(path.ptr(), std::pair(path, route));
    }
    return route;
  }

  [[nodiscard]] models::RegisteredRoutes Registered(const py::tuple& routes) {
    const auto found = registered_.find(routes.ptr());
    if (found != registered_.end()) return found->second.second;
    auto list = std::make_shared<std::vector<models::RouteGeometryPtr>>();
    list->reserve(routes.size());
    for (const py::handle route : routes) list->push_back(route.cast<Route>());
    if (registered_.size() >= kPorts) registered_.clear();
    return registered_.emplace(routes.ptr(), std::pair(routes, std::move(list))).first->second.second;
  }

  models::RouteOverlapTable overlaps;

 private:
  static constexpr std::size_t kPathObjects = 1024;
  static constexpr std::size_t kEqualPaths = 512;
  static constexpr std::size_t kPorts = 256;

  // By value. Raises what hashing the path raises: a list has no value to be found by.
  [[nodiscard]] py::object Find(const py::object& path) {
    for (py::dict* paths : {&recent_, &older_}) {
      PyObject* route = PyDict_GetItemWithError(paths->ptr(), path.ptr());
      if (route) return py::reinterpret_borrow<py::object>(route);
      if (PyErr_Occurred()) throw py::error_already_set();
    }
    return {};
  }

  std::unordered_map<PyObject*, std::pair<py::object, py::object>> by_object_;
  py::dict recent_;
  py::dict older_;
  std::unordered_map<PyObject*, std::pair<py::tuple, models::RegisteredRoutes>> registered_;
};

}  // namespace

AERODT_PYTHON_BINDING(ground_routes) {
  // Never destroyed: the interpreter is gone by the time the library is.
  Known* const known = new Known;

  py::class_<models::RouteGeometry, Route> route(module, "RouteGeometry", py::dynamic_attr());
  route
      .def(py::init([](const py::object& points, const std::vector<double>& distances, const std::array<double, 4>& bounds) {
             return std::make_shared<models::RouteGeometry>(ToPoints(points), distances,
                                                            models::GroundBounds{bounds[0], bounds[1], bounds[2], bounds[3]});
           }),
           py::arg("points"), py::arg("distances"), py::arg("bounds"))
      .def(
          "point_at", [](const models::RouteGeometry& self, double distance_m) { return ToTuple(self.PointAt(distance_m)); },
          py::arg("distance_m"))
      .def(
          "occupied_intervals",
          [known](const Route& self, const Route& other, double radius_m, double start_m, std::optional<double> end_m,
                  double other_start_m, std::optional<double> other_end_m) {
            return Occupied(known->overlaps, self, other, radius_m, start_m, end_m, other_start_m, other_end_m);
          },
          py::arg("other"), py::arg("radius_m"), py::arg("start_m") = 0.0, py::arg("end_m") = py::none(),
          py::arg("other_start_m") = 0.0, py::arg("other_end_m") = py::none())
      .def(
          "potential_egress_intervals",
          [known](const Route& self, const py::tuple& routes, double radius, double start) {
            return ToTuple(known->overlaps.EgressIntervals(self, known->Registered(routes), radius, start));
          },
          py::arg("routes"), py::arg("radius"), py::arg("start"))
      .def(py::self == py::self)
      .def("__hash__", &models::RouteGeometry::Hash)
      // A route never changes, so it is its own copy.
      .def("__copy__", [](const py::object& self) { return self; })
      .def(
          "__deepcopy__", [](const py::object& self, const py::object&) { return self; }, py::arg("memo"))
      .def("__repr__",
           [](const py::object& self) {
             return py::str("RouteGeometry(points={!r}, distances={!r}, bounds={!r})")
                 .format(self.attr("points"), self.attr("distances"), self.attr("bounds"));
           })
      .def("__reduce__", [](const py::object& self) {
        return py::make_tuple(self.attr("__class__"),
                              py::make_tuple(self.attr("points"), self.attr("distances"), self.attr("bounds")));
      });
  route.attr("__module__") = "models.ground_routes";
  // Read many times a tick, so the Python object keeps what it has shown once. Nothing is lost with it.
  const auto kept = [&](const char* name, py::cpp_function read) {
    const py::object property = py::module_::import("functools").attr("cached_property")(std::move(read));
    property.attr("__set_name__")(route, name);
    route.attr(name) = property;
  };
  kept("points", [](const Route& self) { return Shown(self, self->Points()); });
  kept("distances", [](const Route& self) { return Shown(self, self->Distances()); });
  kept("bounds", [](const models::RouteGeometry& self) { return ToTuple(self.Bounds()); });
  kept("length_m", [](const models::RouteGeometry& self) { return self.LengthM(); });

  py::class_<models::RouteOverlapTable>(module, "RouteOverlapTable")
      .def(py::init<std::size_t>(), py::arg("capacity_bytes"))
      .def("occupied_intervals", &Occupied, py::arg("route"), py::arg("other"), py::arg("radius_m"), py::arg("start_m") = 0.0,
           py::arg("end_m") = py::none(), py::arg("other_start_m") = 0.0, py::arg("other_end_m") = py::none())
      .def("__len__", &models::RouteOverlapTable::PairCount)
      .def_property_readonly("held_bytes", &models::RouteOverlapTable::HeldBytes);

  module.def("route_geometry", [known](const py::object& path) { return known->RouteOf(path); }, py::arg("path_m"));
  module.def(
      "same_route_geometry",
      [](const models::RouteGeometry& route, const models::RouteGeometry& other) {
        return models::SameCentreline(route, other);
      },
      py::arg("route"), py::arg("other"));
  module.def("route_clearance", &models::RouteClearance, py::arg("radius"));
  module.def(
      "circle_interval",
      [](const py::object& a, const py::object& b, const py::object& centre, double radius) {
        return ToTuple(models::DiscPart(ToPoint(a), ToPoint(b), ToPoint(centre), radius));
      },
      py::arg("a"), py::arg("b"), py::arg("centre"), py::arg("radius"));
  module.def(
      "capsule_interval",
      [](const py::object& a, const py::object& b, const py::object& c, const py::object& d, double radius) {
        return ToTuple(models::CapsulePart(ToPoint(a), ToPoint(b), ToPoint(c), ToPoint(d), radius));
      },
      py::arg("a"), py::arg("b"), py::arg("c"), py::arg("d"), py::arg("radius"));
  module.def(
      "merge",
      [](const std::vector<std::pair<double, double>>& intervals) {
        std::vector<models::ArcInterval> stretches;
        stretches.reserve(intervals.size());
        for (const auto& [low, high] : intervals) stretches.push_back({low, high});
        return ToTuple(models::UnionOf(stretches));
      },
      py::arg("intervals"));
}
