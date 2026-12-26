#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

#include <pybind11/operators.h>

#include <tuple>

#include "aerodt/communication/python/binding.hpp"

namespace simulation = aerodt::solutions::satellite::mission_simulation;
using aerodt::foundation::records::Json;
using simulation::Orbit;
using simulation::Vector;

namespace {

using Triple = std::tuple<double, double, double>;
using MemberRow = std::tuple<std::string, std::int64_t, std::int64_t, Orbit>;  // id, plane, slot, orbit

[[nodiscard]] Triple AsTuple(const Vector& vector) { return {vector[0], vector[1], vector[2]}; }

[[nodiscard]] std::vector<MemberRow> Rows(const std::vector<simulation::Member>& members) {
  std::vector<MemberRow> rows;
  rows.reserve(members.size());
  for (const auto& member : members) rows.emplace_back(member.id, member.plane, member.slot, member.orbit);
  return rows;
}

[[nodiscard]] py::tuple Fields(const Orbit& orbit) {
  return py::make_tuple(orbit.altitude_m, orbit.inclination_rad, orbit.raan_rad, orbit.phase_rad);
}

}  // namespace

AERODT_PYTHON_BINDING(orbit) {
  module.attr("MU_M3_S2") = simulation::kGravitationalParameterM3S2;
  module.attr("EARTH_RADIUS_M") = simulation::kEarthRadiusM;
  module.attr("J2") = simulation::kOblatenessJ2;
  module.attr("EARTH_RATE_RAD_S") = simulation::kEarthRateRadS;
  module.attr("LIGHT_M_S") = simulation::kLightSpeedMps;
  module.attr("GRAZING_HEIGHT_M") = simulation::kGrazingHeightM;

  py::class_<Orbit>(module, "Orbit")
      .def(py::init([](double altitude_m, double inclination_rad, double raan_rad, double phase_rad) {
        return Orbit{altitude_m, inclination_rad, raan_rad, phase_rad};
      }), py::arg("altitude_m"), py::arg("inclination_rad"), py::arg("raan_rad"), py::arg("phase_rad"))
      .def_readonly("altitude_m", &Orbit::altitude_m)
      .def_readonly("inclination_rad", &Orbit::inclination_rad)
      .def_readonly("raan_rad", &Orbit::raan_rad)
      .def_readonly("phase_rad", &Orbit::phase_rad)
      .def_property_readonly("radius_m", &Orbit::RadiusM)
      .def_property_readonly("mean_motion_rad_s", &Orbit::MeanMotionRadS)
      .def_property_readonly("period_s", &Orbit::PeriodS)
      .def_property_readonly("node_rate_rad_s", &Orbit::NodeRateRadS)
      .def(py::self == py::self)
      .def("__hash__", [](const Orbit& orbit) { return py::hash(Fields(orbit)); })
      .def("__repr__", [](const Orbit& orbit) {
        return py::str("Orbit(altitude_m={!r}, inclination_rad={!r}, raan_rad={!r}, phase_rad={!r})").format(*Fields(orbit));
      })
      .def(py::pickle(&Fields, [](const py::tuple& fields) {
        return Orbit{fields[0].cast<double>(), fields[1].cast<double>(), fields[2].cast<double>(), fields[3].cast<double>()};
      }));

  module.def("satellite_id", &simulation::SatelliteId, py::arg("index"));
  module.def(
      "walker",
      [](double altitude_km, double inclination_deg, std::int64_t planes, std::int64_t per_plane, double phasing,
         double raan_spread_deg, double raan_offset_deg) {
        return Rows(
            simulation::Walker({altitude_km, inclination_deg, planes, per_plane, phasing, raan_spread_deg, raan_offset_deg}));
      },
      py::arg("altitude_km"), py::arg("inclination_deg"), py::arg("planes"), py::arg("per_plane"), py::arg("phasing") = 1,
      py::arg("raan_spread_deg") = 360.0, py::arg("raan_offset_deg") = 0.0);
  module.def("explicit", [](const std::vector<Json>& orbits) {
    std::vector<simulation::ListedOrbit> listed;
    for (const Json& orbit : orbits) listed.push_back(simulation::ListedOrbit::FromRecord(orbit));
    return Rows(simulation::Explicit(listed));
  }, py::arg("orbits"));
  module.def("members_of", [](const Json& shell) { return Rows(simulation::MembersOf(simulation::Shell::FromRecord(shell))); },
             py::arg("shell"));

  module.def("greenwich_angle", &simulation::GreenwichAngle, py::arg("unix_s"));
  module.def(
      "sun_direction_eci", [](double unix_s) { return AsTuple(simulation::SunDirectionEci(unix_s)); }, py::arg("unix_s"));
  module.def("inertial_state", [](const Orbit& orbit, double seconds) {
    const auto state = simulation::InertialState(orbit, seconds);
    return std::tuple(AsTuple(state.position_m), AsTuple(state.velocity_mps));
  }, py::arg("orbit"), py::arg("seconds"));
  module.def("ring_points", &simulation::RingPoints, py::arg("orbit"), py::arg("epoch_unix_s"), py::arg("seconds"),
             py::arg("count") = 73);
  module.def(
      "rotate_to_earth", [](const Vector& vector, double angle) { return AsTuple(simulation::RotateToEarth(vector, angle)); },
      py::arg("vector"), py::arg("angle"));
  module.def("earth_fixed_state", [](const Orbit& orbit, double epoch_unix_s, double seconds) {
    const auto state = simulation::EarthFixedState(orbit, epoch_unix_s, seconds);
    return std::tuple(AsTuple(state.position_m), AsTuple(state.velocity_mps), AsTuple(state.inertial_position_m));
  }, py::arg("orbit"), py::arg("epoch_unix_s"), py::arg("seconds"));

  module.def("geodetic", [](const Vector& position) {
    const auto place = simulation::GeodeticOf(position);
    return std::tuple(place.latitude_deg, place.longitude_deg, place.altitude_m);
  }, py::arg("position"));
  module.def("surface_point", [](double latitude_deg, double longitude_deg, double height_m) {
    return AsTuple(simulation::SurfacePoint(latitude_deg, longitude_deg, height_m));
  }, py::arg("latitude_deg"), py::arg("longitude_deg"), py::arg("height_m") = 0.0);
  module.def("distance_m", &simulation::DistanceM, py::arg("a"), py::arg("b"));
  module.def("elevation_deg", &simulation::ElevationDeg, py::arg("ground"), py::arg("satellite"));
  module.def("line_of_sight", &simulation::LineOfSight, py::arg("a"), py::arg("b"),
             py::arg("clearance_m") = simulation::kGrazingHeightM);
  module.def("sunlit", &simulation::Sunlit, py::arg("position_eci"), py::arg("sun"));
  module.def("sun_elevation_deg", &simulation::SunElevationDeg, py::arg("latitude_deg"), py::arg("longitude_deg"),
             py::arg("unix_s"));
  module.def("ground_distance_m", &simulation::GroundDistanceM, py::arg("latitude_a"), py::arg("longitude_a"),
             py::arg("latitude_b"), py::arg("longitude_b"));
}
