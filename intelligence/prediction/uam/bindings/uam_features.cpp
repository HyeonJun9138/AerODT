#include "aerodt/intelligence/prediction/uam_features.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"

namespace features = aerodt::intelligence::prediction;
namespace python = aerodt::communication::python;
using aerodt::engine::contracts::TwinEntity;
using aerodt::engine::contracts::UamPredictionIntent;

namespace {

using Triple = std::tuple<double, double, double>;

// An entity or a target with a value that is no number has no features, like one with a value that is not finite.
py::object FeatureSample(py::handle entity, py::handle intent, py::handle elapsed, py::handle previous) {
  const py::object waypoints = intent.attr("waypoints");
  if (!py::bool_(waypoints) || entity.attr("velocity_ecef_mps").is_none() || entity.attr("heading_deg").is_none()) {
    return py::none();
  }
  try {
    const auto state = python::ReadFields(entity, &TwinEntity::velocity_ecef_mps, &TwinEntity::latitude_deg,
                                          &TwinEntity::longitude_deg, &TwinEntity::altitude_m, &TwinEntity::heading_deg,
                                          &TwinEntity::pitch_deg, &TwinEntity::roll_deg, &TwinEntity::state_time);
    // Only the active target is read: a route has a hundred waypoints and this is called at every sample.
    UamPredictionIntent active;
    python::Read(waypoints[py::int_(0)], active.waypoints.emplace_back());
    double elapsed_s = 0.0;
    python::Read(elapsed, elapsed_s);
    std::optional<features::PreviousFeatures> before;
    if (!previous.is_none()) {
      before.emplace();
      python::Read(previous[py::int_(0)], before->time_s);
      python::Read(previous[py::int_(1)], before->values);
    }
    const auto row = features::FeatureSample(state, active, elapsed_s, before);
    return row ? python::ToTuple(*row) : py::none();
  } catch (const py::type_error&) {
    return py::none();
  } catch (const py::value_error&) {
    return py::none();
  }
}

}  // namespace

AERODT_PYTHON_BINDING(uam_features) {
  module.attr("ORIGIN_LAT") = features::kOriginLatitudeDeg;
  module.attr("ORIGIN_LON") = features::kOriginLongitudeDeg;
  module.attr("METRES_PER_DEGREE") = aerodt::foundation::geodesy::kMetresPerDegree;
  module.attr("LONGITUDE_SCALE") = features::LongitudeScale();
  // The altitude is handed through, whatever it is.
  module.def("local_position", [](double latitude, double longitude, const py::object& altitude) {
    const auto local = features::LocalPosition(latitude, longitude, 0.0);
    return py::make_tuple(local[0], local[1], altitude);
  }, py::arg("latitude"), py::arg("longitude"), py::arg("altitude"));
  module.def("local_to_ecef", [](const features::LocalPoint& point) {
    const auto [x, y, z] = features::LocalToEcef(point);
    return Triple(x, y, z);
  }, py::arg("point"));
  module.def("route_points", [](py::handle intent) {
    UamPredictionIntent remaining;
    python::ReadAttribute(intent, "waypoints", remaining.waypoints);
    py::list points;
    for (const auto& [x, y, z] : features::RoutePoints(remaining)) {
      points.append(py::dict(py::arg("x") = x, py::arg("y") = y, py::arg("z") = z));
    }
    return points;
  }, py::arg("intent"));
  module.def("feature_sample", &FeatureSample, py::arg("entity"), py::arg("intent"), py::arg("elapsed"),
             py::arg("previous") = py::none());
}
