// The profile of a taxi path is a plain dict in Python: it is saved with the plan of a flight and copied with it. Each call
// reads only the lists it needs.

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::geodesy::Geodetic;
using models::GroundMotionProfile;
using python::Field;
using python::FieldIf;
using python::Real;
using python::Reals;

namespace {

struct Names {
  python::Key times_s{"times_s"}, distances_m{"distances_m"}, speeds_mps{"speeds_mps"}, headings_deg{"headings_deg"};
  python::Key heading_alignment{"heading_alignment"}, from_deg{"from_deg"}, duration_s{"duration_s"}, start_s{"start_s"};
  python::Key ground_motion{"ground_motion"};
};

[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

[[nodiscard]] std::vector<Geodetic> Places(const py::handle& points) {
  const python::Items items(points);
  std::vector<Geodetic> places;
  places.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const python::Items point(items[i]);
    if (point.Size() < 2) throw py::index_error("list index out of range");
    places.push_back({.latitude_deg = Real(point[0]), .longitude_deg = Real(point[1])});
  }
  return places;
}

[[nodiscard]] std::optional<models::HeadingAlignment> AlignmentOf(const py::handle& profile) {
  const py::object alignment = FieldIf(profile, Name().heading_alignment);
  if (!python::Truthy(alignment)) return std::nullopt;
  const py::object start = FieldIf(alignment, Name().start_s);
  return models::HeadingAlignment{.from_deg = Real(Field(alignment, Name().from_deg)),
                                  .duration_s = Real(Field(alignment, Name().duration_s)),
                                  .start_s = start ? Real(start) : 0.};
}

// The first and the last point stay the objects the caller gave.
[[nodiscard]] py::tuple Handed(const models::PreparedTaxi& taxi, const py::handle& points) {
  const python::Items given(points);
  const std::size_t last = taxi.path.size() - 1;
  py::list path(taxi.path.size());
  path[0] = given[0];
  for (std::size_t i = 1; i < last; ++i) path[i] = py::make_tuple(taxi.path[i].latitude_deg, taxi.path[i].longitude_deg);
  path[last] = given[given.Size() - 1];
  return py::make_tuple(path, taxi.profile->ToRecord(), taxi.distance_m, taxi.duration_s);
}

}  // namespace

AERODT_PYTHON_BINDING(ground_motion) {
  module.attr("ACCEL_MPS2") = models::kTaxiAccelerationMps2;
  module.attr("LATERAL_MPS2") = models::kTaxiLateralMps2;
  module.attr("CORNER_TRIM_M") = models::kCornerTrimM;
  module.attr("YAW_RATE_DPS") = models::kTaxiYawRateDps;
  module.attr("TAXI_START_STOP_HOLD_S") = models::kTaxiStartStopHoldS;

  module.def("turn_delta", &models::TurnDelta, py::arg("a"), py::arg("b"));
  module.def("prepare", [](const py::object& points, double max_speed, const py::object& hold_s) {
    const auto taxi = models::Prepare(Places(points), max_speed, Real(hold_s));
    return taxi.profile ? Handed(taxi, points) : py::make_tuple(py::list(points), py::none(), 0.0, hold_s);
  }, py::arg("points"), py::arg("max_speed"), py::arg("hold_s"));
  module.def("prepare_pushback", [](const py::object& points, double heading, double max_speed, double hold_s,
                                    double side) -> py::object {
    const auto taxi = models::PreparePushback(Places(points), heading, max_speed, hold_s, side);
    return taxi ? Handed(*taxi, points) : py::object(py::none());
  }, py::arg("points"), py::arg("heading"), py::arg("max_speed"), py::arg("hold_s"), py::kw_only(), py::arg("side") = 1);

  module.def("at", [](const py::object& profile, double seconds) {
    GroundMotionProfile motion;
    motion.times_s = Reals(Field(profile, Name().times_s));
    motion.distances_m = Reals(Field(profile, Name().distances_m));
    motion.speeds_mps = Reals(Field(profile, Name().speeds_mps));
    const auto [fraction, speed] = motion.At(seconds);
    return std::tuple(fraction, speed);
  }, py::arg("profile"), py::arg("seconds"));
  module.def("heading_at", [](const py::object& profile, double fraction, double seconds) -> std::optional<double> {
    const py::object headings = FieldIf(profile, Name().headings_deg);
    if (!python::Truthy(headings)) return std::nullopt;
    GroundMotionProfile motion;
    motion.headings_deg = Reals(headings);
    motion.distances_m = Reals(Field(profile, Name().distances_m));
    motion.heading_alignment = AlignmentOf(profile);
    return motion.HeadingAt(fraction, seconds);
  }, py::arg("profile"), py::arg("fraction"), py::arg("seconds"));
  module.def("time_at_distance", [](const py::object& profile, double distance) {
    GroundMotionProfile motion;
    motion.distances_m = Reals(Field(profile, Name().distances_m));
    motion.speeds_mps = Reals(Field(profile, Name().speeds_mps));
    motion.times_s = Reals(Field(profile, Name().times_s));
    return motion.TimeAtDistance(distance);
  }, py::arg("profile"), py::arg("distance"));
  module.def("advance", [](const py::object& profile, double distance, double speed, double stop_distance, double speed_limit,
                           double seconds) {
    GroundMotionProfile motion;
    motion.distances_m = Reals(Field(profile, Name().distances_m));
    motion.speeds_mps = Reals(Field(profile, Name().speeds_mps));
    const auto [travelled, now] = motion.Advance({distance, speed}, stop_distance, speed_limit, seconds);
    return std::tuple(travelled, now);
  }, py::arg("profile"), py::arg("distance"), py::arg("speed"), py::arg("stop_distance"), py::arg("speed_limit"),
             py::arg("seconds"));
  module.def("align_start", [](const py::object& leg, const py::object& heading, const py::object& start_s) {
    const py::object profile = FieldIf(leg, Name().ground_motion);
    if (!python::Truthy(profile)) return;
    const py::object headings = FieldIf(profile, Name().headings_deg);
    if (!python::Truthy(headings)) return;
    GroundMotionProfile motion;
    motion.headings_deg = Reals(headings);
    motion.times_s = Reals(Field(profile, Name().times_s));
    const double duration = motion.AlignStart(Real(heading), Real(Field(leg, Name().duration_s)), Real(start_s));
    py::dict alignment;
    alignment["from_deg"] = heading;
    alignment["duration_s"] = motion.heading_alignment->duration_s;
    if (motion.heading_alignment->start_s != 0) alignment["start_s"] = start_s;
    profile["heading_alignment"] = alignment;
    profile["times_s"] = motion.times_s;
    leg["duration_s"] = duration;
  }, py::arg("leg"), py::arg("heading"), py::kw_only(), py::arg("start_s") = 0);
}
