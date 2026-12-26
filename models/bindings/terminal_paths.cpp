#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::geodesy::Geodetic;
using models::TerminalOperation;
using models::TerminalSegment;

namespace {

[[nodiscard]] TerminalOperation AskedOperation(const py::handle& operation) {
  return PyUnicode_Check(operation.ptr()) ? models::OperationOf(python::Text(operation)) : TerminalOperation::kArrival;
}

// The first `count` numbers of a point; it may have more.
template <std::size_t count>
[[nodiscard]] std::array<double, count> Numbers(const py::handle& point) {
  const python::Items items(point);
  if (items.Size() < count) throw py::index_error("tuple index out of range");
  std::array<double, count> numbers;
  for (std::size_t i = 0; i < count; ++i) numbers[i] = python::Real(items[i]);
  return numbers;
}

[[nodiscard]] Geodetic PlaceOf(const py::handle& point) {
  const auto [latitude, longitude, altitude] = Numbers<3>(point);
  return {.latitude_deg = latitude, .longitude_deg = longitude, .altitude_m = altitude};
}

// A route is anything whose phases have a stage and points. Gives the phases of one operation to `take(stage, points)`.
template <typename Take>
void VisitTerminalPhases(const py::handle& route, const py::handle& operation, const Take& take) {
  static const python::Key kPhases("phases"), kStage("stage"), kPoints("points");
  const TerminalOperation asked = AskedOperation(operation);
  const python::Items phases(python::Attribute(route, kPhases));
  for (std::size_t i = 0; i < phases.Size(); ++i) {
    const py::object stage = python::Attribute(phases[i], kStage);
    if (!PyUnicode_Check(stage.ptr()) || !models::IsTerminalStage(models::StageOf(python::Text(stage)), asked)) continue;
    take(stage, python::Items(python::Attribute(phases[i], kPoints)));
  }
}

[[nodiscard]] std::vector<TerminalSegment> SegmentsOf(const py::handle& route, const py::handle& operation) {
  std::vector<TerminalSegment> segments;
  std::vector<Geodetic> places;
  VisitTerminalPhases(route, operation, [&](const py::object& stage, const python::Items& points) {
    places.clear();
    for (std::size_t i = 0; points.Size() > 1 && i < points.Size(); ++i) places.push_back(PlaceOf(points[i]));
    models::AddTerminalSegments(segments, models::StageOf(python::Text(stage)), places, AskedOperation(operation));
  });
  return segments;
}

}  // namespace

AERODT_PYTHON_BINDING(terminal_paths) {
  module.def("segments", [](const py::object& route, const py::object& operation) {
    py::list segments;
    VisitTerminalPhases(route, operation, [&](const py::object& stage, const python::Items& points) {
      for (std::size_t i = 1; i < points.Size(); ++i) segments.append(py::make_tuple(points[i - 1], points[i], stage));
    });
    return segments;
  }, py::arg("route"), py::arg("operation"));
  module.def("segment_distance", [](const py::object& a, const py::object& b, const py::object& c, const py::object& d) {
    return models::SegmentDistance(Numbers<2>(a), Numbers<2>(b), Numbers<2>(c), Numbers<2>(d));
  }, py::arg("a"), py::arg("b"), py::arg("c"), py::arg("d"));
  // The separation as it is compared with the limit, before it is rounded for a screen.
  module.def("distance_with_vertical_limit",
             [](const py::object& a, const py::object& b, const py::object& c, const py::object& d, double z_a, double z_b,
                double z_c, double z_d, double vertical_m) {
    return models::DistanceWithinHeight({Numbers<2>(a), Numbers<2>(b), z_a, z_b}, {Numbers<2>(c), Numbers<2>(d), z_c, z_d},
                                        vertical_m);
  });
  module.def("conflict", [](const py::object& first, const py::object& first_kind, const py::object& second,
                            const py::object& second_kind, double horizontal_m, double vertical_m) -> py::object {
    const auto conflict = models::FindTerminalConflict(SegmentsOf(first, first_kind), SegmentsOf(second, second_kind),
                                                       horizontal_m, vertical_m);
    return conflict ? py::cast(conflict->ToRecord()) : py::object(py::none());
  }, py::arg("first"), py::arg("first_kind"), py::arg("second"), py::arg("second_kind"), py::arg("horizontal_m"),
             py::arg("vertical_m"));
  module.def("clear_of", [](const py::object& route, const py::object& kind, const py::object& position, double horizontal_m,
                            double vertical_m) {
    return models::IsClearOf(SegmentsOf(route, kind), PlaceOf(position), horizontal_m, vertical_m);
  }, py::arg("route"), py::arg("kind"), py::arg("position"), py::arg("horizontal_m"), py::arg("vertical_m"));
}
