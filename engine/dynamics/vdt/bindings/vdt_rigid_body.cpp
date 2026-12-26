// The surroundings, the aerodynamics, a wheel and the whole rigid body, for the comparison with the delivery. Flights do not
// use this module.

#include "aerodt/engine/dynamics/vdt/vdt_rigid_body.hpp"

#include <array>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

namespace {

using aerodt::foundation::math::Vector3;
using aerodt::models::AeroAxis;

using Three = std::array<double, 3>;
using Twelve = std::array<double, 12>;
// Name, position, spring, damping in compression and in rebound, friction.
using Wheel = std::tuple<std::string, Three, double, double, double, double>;

[[nodiscard]] Vector3 VectorFrom(const Three& v) { return {v[0], v[1], v[2]}; }
[[nodiscard]] py::tuple AsTuple(const Vector3& v) { return py::make_tuple(v.x, v.y, v.z); }

[[nodiscard]] vdt::BodyMotion MotionFrom(const Twelve& s) {
  return {{s[0], s[1], s[2]}, {s[3], s[4], s[5]}, {s[6], s[7], s[8]}, {s[9], s[10], s[11]}};
}
[[nodiscard]] py::list AsList(const vdt::BodyMotion& motion) {
  py::list values;
  motion.ForEach([&](std::string_view, double value) { values.append(value); });
  return values;
}

[[nodiscard]] vdt::FlightStart StartFrom(const Twelve& motion, const Three& origin) {
  return {MotionFrom(motion), {origin[0], origin[1], origin[2]}};
}

[[nodiscard]] vdt::LandingGear WheelFrom(const Wheel& wheel) {
  const auto& [name, position, spring, compression, rebound, friction] = wheel;
  return {.name = name,
          .position_body_m = VectorFrom(position),
          .spring_n_per_m = spring,
          .compression_damping_n_s_per_m = compression,
          .rebound_damping_n_s_per_m = rebound,
          .static_friction = friction};
}

[[nodiscard]] py::dict AsDict(const vdt::Environment& air) {
  using namespace py::literals;
  return py::dict("altitude_m"_a = air.altitude_m, "temperature_k"_a = air.temperature_k, "pressure_pa"_a = air.pressure_pa,
                  "density_kg_m3"_a = air.density_kg_m3, "gravity_mps2"_a = air.gravity_mps2,
                  "speed_of_sound_ms"_a = air.speed_of_sound_mps, "dynamic_viscosity_pas"_a = air.dynamic_viscosity_pa_s,
                  "kinematic_viscosity_m2s"_a = air.kinematic_viscosity_m2_s, "density_altitude_m"_a = air.density_altitude_m);
}

[[nodiscard]] py::dict AsDict(const vdt::MotionStage& stage) {
  using namespace py::literals;
  return py::dict("rate"_a = AsList(stage.rate), "force"_a = AsTuple(stage.total.force_body_n),
                  "moment"_a = AsTuple(stage.total.moment_body_nm), "aero_force"_a = AsTuple(stage.aerodynamic.force_body_n),
                  "aero_moment"_a = AsTuple(stage.aerodynamic.moment_body_nm), "wow"_a = stage.on_wheels,
                  "Fz_grnd"_a = stage.wheel_force_body_n.z);
}

// The readings as the delivery has them, a dict of groups.
[[nodiscard]] py::dict ReadingsOf(const vdt::RigidBody& body, double harness_loss_w) {
  py::dict groups;
  body.Readings().ForEach(body.Place(), harness_loss_w, [&](std::string_view group, std::string_view name, const auto& value) {
    const py::str key(group.data(), group.size());
    if (!groups.contains(key)) groups[key] = py::dict();
    groups[key][py::str(name.data(), name.size())] = value;
  });
  return groups;
}

// The tables under the names of the files: "CL", "CL_lrv".
[[nodiscard]] py::dict TablesOf(const vdt::Aerodynamics& model) {
  constexpr std::array kAxes{std::pair("CL", AeroAxis::kLift),  std::pair("CD", AeroAxis::kDrag),
                             std::pair("CS", AeroAxis::kSide),  std::pair("CMX", AeroAxis::kRoll),
                             std::pair("CMY", AeroAxis::kPitch), std::pair("CMZ", AeroAxis::kYaw)};
  constexpr std::array kSurfaces{"ail", "lrv", "rrv"};
  const auto nodes = [](const vdt::LookupTable& table) { return py::make_tuple(table.XAxis(), table.YAxis(), table.Values()); };
  py::dict tables;
  for (const auto& [name, axis] : kAxes) {
    if (model.AirframeTable(axis).Kind() != vdt::LookupTable::Shape::kNone) tables[name] = nodes(model.AirframeTable(axis));
    for (const auto& [surface, table] : model.SurfaceTables(axis)) {
      tables[py::str(std::string(name) + "_" + kSurfaces[static_cast<std::size_t>(surface)])] = nodes(table);
    }
  }
  return tables;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_rigid_body) {
  using Blend = std::optional<std::pair<double, double>>;
  const auto blend_from = [](const Blend& blend) {
    return blend ? std::optional(vdt::RateAxisBlend{blend->first, blend->second}) : std::nullopt;
  };

  module.def("environment", [](double altitude_m, double latitude_deg) {
    return AsDict(vdt::EnvironmentAt(altitude_m, latitude_deg));
  }, py::arg("altitude_m"), py::arg("latitude_deg"));
  module.def("air_density", &vdt::AirDensity, py::arg("altitude_m"));
  module.def("place", [](const Three& origin, const Three& position_ned_m) {
    const vdt::EarthPlace place = vdt::LocalEarthFrame({origin[0], origin[1], origin[2]}).At(VectorFrom(position_ned_m));
    return py::make_tuple(place.geodetic.latitude_deg, place.geodetic.longitude_deg, place.geodetic.altitude_m, place.ecef_m);
  }, py::arg("origin"), py::arg("position_ned_m"), "Latitude, longitude, altitude and the earth-fixed place.");
  module.def("reaction", [](const Wheel& wheel, const Twelve& motion, double step_s) -> py::object {
    const vdt::BodyMotion state = MotionFrom(motion);
    const auto loads = WheelFrom(wheel).Reaction(state, vdt::AttitudeTurn(state.attitude_rad), step_s);
    if (!loads) return py::none();
    return py::make_tuple(AsTuple(loads->force_body_n), AsTuple(loads->moment_body_nm));
  }, py::arg("wheel"), py::arg("motion"), py::arg("step_s"));
  module.def("read_start", [](const std::string& text) {
    std::string fault;
    const vdt::FlightStart start = vdt::FlightStart::FromCsv(text, &fault);
    return py::make_tuple(AsList(start.motion), py::make_tuple(start.origin.latitude_deg, start.origin.longitude_deg,
                                                               start.origin.altitude_m), fault);
  }, py::arg("text"));

  py::class_<vdt::Aerodynamics, std::shared_ptr<vdt::Aerodynamics>>(module, "Aerodynamics")
      .def_static("read", [](const std::string& folder) {
        return vdt::Aerodynamics::Read(std::filesystem::path(std::u8string(folder.begin(), folder.end())));
      }, py::arg("folder"))
      .def("tables", &TablesOf)
      .def("loads", [=](const vdt::Aerodynamics& model, const Three& air_velocity, const Three& rates, double density,
                        const Three& surfaces_deg, const Blend& blend) {
        const vdt::Airflow flow = model.FlowAt(VectorFrom(air_velocity), VectorFrom(rates), density, blend_from(blend));
        const vdt::AeroCoefficients increments = model.SurfaceIncrements(surfaces_deg);
        const vdt::BodyLoads loads = model.LoadsIn(flow, increments);
        const py::tuple seen = py::make_tuple(flow.alpha_deg, flow.beta_deg, flow.airspeed_mps, flow.dynamic_pressure_pa,
                                              AsTuple(flow.rates));
        return py::make_tuple(seen, model.CoefficientsIn(flow, increments), AsTuple(loads.force_body_n),
                              AsTuple(loads.moment_body_nm));
      }, py::arg("air_velocity_body_mps"), py::arg("rates_radps"), py::arg("air_density_kg_m3"), py::arg("surfaces_deg"),
         py::arg("blend") = py::none(), "Aileron, left and right ruddervator. Answers flow, coefficients, force and moment.");

  py::class_<vdt::RigidBody>(module, "RigidBody")
      .def(py::init([](std::shared_ptr<vdt::Aerodynamics> aerodynamics, const std::array<double, 5>& mass,
                       const std::vector<Wheel>& wheels, double step_s) {
        std::vector<vdt::LandingGear> gears;
        for (const Wheel& wheel : wheels) gears.push_back(WheelFrom(wheel));
        return vdt::RigidBody({.mass = {mass[0], mass[1], mass[2], mass[3], mass[4]},
                               .wheels = std::move(gears),
                               .aerodynamics = std::move(aerodynamics)},
                              step_s);
      }), py::arg("aerodynamics"), py::arg("mass"), py::arg("wheels"), py::arg("step_s"),
           "`mass`: mass, Ixx, Iyy, Izz, Ixz.")
      .def("initialize", [](vdt::RigidBody& body, const Twelve& motion, const Three& origin) {
        body.Initialize(StartFrom(motion, origin));
      }, py::arg("motion"), py::arg("origin"))
      .def("set_step_seconds", &vdt::RigidBody::SetStepSeconds, py::arg("seconds"))
      .def("set_wind", [](vdt::RigidBody& body, const Three& ned_mps) { body.SetWind(VectorFrom(ned_mps)); },
           py::arg("ned_mps"))
      .def("set_commands", [](vdt::RigidBody& body, const std::array<double, vdt::kRotorActuators>& throttle,
                              const Three& surfaces_deg, const std::pair<double, double>& tilt_deg) {
        body.SetCommands({.throttle = throttle, .surfaces_deg = surfaces_deg, .tilt_deg = {tilt_deg.first, tilt_deg.second}});
      }, py::arg("throttle"), py::arg("surfaces_deg"), py::arg("tilt_deg"))
      .def("set_rate_axis_blend", [=](vdt::RigidBody& body, const Blend& blend) { body.SetRateAxisBlend(blend_from(blend)); },
           py::arg("blend"))
      .def("begin_step", [](vdt::RigidBody& body) {
        const vdt::PropulsionConditions conditions = body.BeginStep();
        return py::make_tuple(AsTuple(conditions.air_velocity_body_mps), conditions.inflow_mps, conditions.servo_current_a,
                              AsDict(conditions.environment));
      })
      .def("finish_step", [](vdt::RigidBody& body, const Three& force_n, const Three& moment_nm) {
        body.FinishStep({VectorFrom(force_n), VectorFrom(moment_nm)});
      }, py::arg("force_n"), py::arg("moment_nm"))
      .def("stage_at", [](const vdt::RigidBody& body, const Twelve& motion, const Three& force_n, const Three& moment_nm) {
        return AsDict(body.StageAt(MotionFrom(motion), {VectorFrom(force_n), VectorFrom(moment_nm)}));
      }, py::arg("motion"), py::arg("force_n"), py::arg("moment_nm"))
      .def("motion", [](const vdt::RigidBody& body) { return AsList(body.Readings().motion); })
      .def_property_readonly("time_s", [](const vdt::RigidBody& body) { return body.Readings().time_s; })
      .def("readings", &ReadingsOf, py::arg("harness_loss_w") = 0.0);
}
