#include "aerodt/solutions/aam/aircraft_analysis/flight_profile.hpp"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "../../../flight_simulation/mission/bindings/vdt_flight_binding.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using aerodt::engine::control::TransitionMethod;
using aerodt::engine::runtime::Kp2Observation;
using aerodt::foundation::records::Json;
using analysis::FlightPlan;
using analysis::ObstacleField;
using analysis::ProfileFlight;
using analysis::RouteHeights;

namespace aerodt::solutions::aam::aircraft_analysis {

// For the tests and the calibration of the stops: they place a flight, and ask its parts one by one.
struct ProfileFlightProbe {
  ProfileFlight& flight;

  using State = ProfileFlight::State;
  using Method = engine::control::TransitionMethod;

  // Of a record that has what the asked part reads, and maybe no more.
  [[nodiscard]] static State StateOf(const Json& record) {
    auto seen = std::make_shared<Kp2Observation>();
    const auto read = [&](std::string_view name, double& value) { value = record.RealOr(name, value); };
    State state;
    read("time_s", state.time_s);
    read("altitude_m", state.altitude_m);
    read("north_m", state.north_m);
    read("east_m", state.east_m);
    read("north_mps", state.north_mps);
    read("east_mps", state.east_mps);
    read("climb_mps", state.climb_mps);
    read("heading_deg", state.heading_deg);
    state.grounded = record.Flag("grounded");
    read("airspeed_mps", seen->aero.airspeed_mps);
    read("front_tilt_deg", seen->front_tilt_deg);
    read("roll_deg", seen->roll_deg);
    if (const Json* const vdt = record.Find("vdt")) {
      if (const Json* const wind = vdt->Find("wind")) {
        for (std::size_t axis = 0; axis < 3; ++axis) seen->wind.ned_mps[axis] = wind->At("ned_mps").AsList().at(axis).AsReal();
      }
      if (const Json* const control = vdt->Find("control")) {
        seen->control.report.heading_deg = control->RealOr("heading_ref_deg", 0.0);
      }
    }
    state.report = std::move(seen);
    return state;
  }

  // ---- where the flight is
  [[nodiscard]] std::shared_ptr<ObstacleField> Field() const { return std::const_pointer_cast<ObstacleField>(flight.buildings_); }
  void SetField(std::shared_ptr<ObstacleField> field) { flight.buildings_ = std::move(field); }
  [[nodiscard]] std::shared_ptr<RouteHeights> Heights() const { return std::const_pointer_cast<RouteHeights>(flight.heights_); }
  void SetHeights(std::shared_ptr<RouteHeights> heights) { flight.heights_ = std::move(heights); }
  void SetStartHeight(double height_m) { flight.start_height_m_ = height_m; }
  [[nodiscard]] std::optional<double> BrakeFrom() const { return flight.brake_from_m_; }
  void SetBrakeFrom(std::optional<double> distance_m) { flight.brake_from_m_ = distance_m; }
  void SetStage(TestStage stage) { flight.stage_ = stage; }
  [[nodiscard]] std::size_t Leg() const { return flight.mission_index_; }
  void SetLeg(std::size_t leg) { flight.mission_index_ = leg; }
  [[nodiscard]] double Crosswind() const { return flight.final_crosswind_mps_; }
  void SetCrosswind(double crosswind_mps) { flight.final_crosswind_mps_ = crosswind_mps; }
  [[nodiscard]] double Gust() const { return flight.approach_gust_mps_; }
  void SetGust(double gust_mps) { flight.approach_gust_mps_ = gust_mps; }
  void PaceFrom(double time_s, double north_mps, double east_mps) {
    flight.route_velocity_.Restart(time_s, {north_mps, east_mps});
  }

  // ---- what it has planned
  [[nodiscard]] double ApproachMps() const { return flight.approach_speed_mps_; }
  [[nodiscard]] double NominalApproachMps() const { return flight.nominal_approach_mps_; }
  [[nodiscard]] double RunupMps() const { return flight.runup_mps_; }
  [[nodiscard]] double CruiseTimeoutS() const { return flight.cruise_timeout_s_; }
  [[nodiscard]] double DownflowMargin() const { return flight.downflow_margin_m_; }
  [[nodiscard]] const std::vector<double>& LegLengths() const { return flight.leg_lengths_m_; }
  [[nodiscard]] double FinalNorth() const { return flight.final_north_; }
  [[nodiscard]] double FinalEast() const { return flight.final_east_; }
  [[nodiscard]] Json TurbulenceFlare() const {
    if (flight.turbulence_flare_ == nullptr) return {};
    return flight.kp2_->Setup().profile.At("turbulence_flare");
  }

  // How the wheels are steered against a side load after the touchdown.
  [[nodiscard]] Json RolloutCrossload() const {
    const auto& trim = flight.kp2_->Controller().request.rollout_trim;
    if (!trim || !trim->crossload) return {};
    const auto& [share, heading_gain, yaw_damping_s, lateral_only] = *trim->crossload;
    return Json::Object({{"friction_share", Json(Json::List{share.start, share.full})},
                         {"heading_gain", heading_gain},
                         {"yaw_damping_s", yaw_damping_s},
                         {"lateral_only", lateral_only}});
  }

  // ---- its parts
  [[nodiscard]] double Tailwind() const { return flight.TailwindMps(); }
  [[nodiscard]] double ApproachInGust() const { return flight.ApproachInGust(); }
  [[nodiscard]] double PathOffset(double remaining_m) const { return flight.PathOffset(remaining_m); }
  [[nodiscard]] double FinalAirspeed(Method method) const { return flight.FinalAirspeed(method); }
  [[nodiscard]] double BrakingDistance(double speed_mps, Method method) const {
    return flight.BrakingDistance(speed_mps, method);
  }
  [[nodiscard]] double LocalFloor(const Json& state) const { return flight.LocalFloor(StateOf(state)); }
  [[nodiscard]] double HoverDepartureHeading(const Json& state) const { return flight.HoverDepartureHeading(StateOf(state)); }
  [[nodiscard]] bool CapturesFinal(const Json& state, double speed_mps, double to_exit_m, Method method) const {
    return flight.CapturesFinal(StateOf(state), speed_mps, to_exit_m, method);
  }
  [[nodiscard]] std::optional<std::array<double, 4>> RunUp(const Json& state, double heading_deg, double speed_mps,
                                                           double height_m, bool diagonal) const {
    const auto command = flight.RunUp(StateOf(state), heading_deg, speed_mps, height_m, diagonal);
    if (!command) return std::nullopt;
    return std::array{command->north_mps, command->east_mps, command->climb_mps, command->yaw_rate_deg_s};
  }
  void ResetRollout() const { flight.ResetRollout(); }
  void WatchRolloutGust(double height_m, double down_mps) const { flight.WatchRolloutGust(height_m, down_mps); }
};

}  // namespace aerodt::solutions::aam::aircraft_analysis

namespace {

using Held = PythonFlight<ProfileFlight>;
using Probe = analysis::ProfileFlightProbe;

[[nodiscard]] TransitionMethod MethodFrom(const std::string& name) {
  const auto method = aerodt::engine::control::TransitionMethodNamed(name);
  if (!method) throw std::invalid_argument("Unknown transition: " + name);
  return *method;
}

[[nodiscard]] std::vector<RouteWaypoint> WaypointsFrom(const py::object& points) {
  std::vector<RouteWaypoint> waypoints;
  for (const py::handle point : points) waypoints.push_back(RouteWaypoint::FromRecord(ToJson(point)));
  return waypoints;
}

// Where the legs end, for what only looks at the ground: maybe without heights.
[[nodiscard]] std::vector<RouteWaypoint> LegEndsFrom(const py::object& points) {
  std::vector<RouteWaypoint> ends;
  for (const py::handle point : points) {
    Json record = ToJson(point);
    if (!record.Contains("altitude_m")) record.Set("altitude_m", 0.0);
    ends.push_back(RouteWaypoint::FromRecord(record));
  }
  return ends;
}

[[nodiscard]] py::list RowsOf(const std::vector<ProfileFlight::TrackPoint>& track) {
  py::list rows;
  for (const auto& [north, east, height] : track) {
    py::list row(3);
    row[0] = north;
    row[1] = east;
    row[2] = height;
    rows.append(std::move(row));
  }
  return rows;
}

// Python's scenario, a plan's words and its waypoints, is completed with the track the flight means to fly and what it found
// under it.
[[nodiscard]] std::unique_ptr<Held> OpenFlight(const py::object& runtime, const py::object& site, const py::object& profile,
                                               const py::dict& scenario, const Json& plan, const py::object& buildings,
                                               const py::object& stopping, double route_length_m, const Json& controller,
                                               std::string mode, py::object logger, py::object dynamics,
                                               py::object wind_resolver, py::object initial_wind) {
  const VdtFlightWords words{std::move(mode), logger, std::move(dynamics), std::move(wind_resolver), std::move(initial_wind)};
  analysis::ProfileFlightOptions options{.flight = words.Options(), .route_length_m = route_length_m, .controller = controller};
  if (!buildings.is_none()) options.buildings = buildings.cast<std::shared_ptr<ObstacleField>>();
  if (!stopping.is_none()) options.stopping = stopping.cast<std::shared_ptr<analysis::StoppingDistances>>();
  if (controller.IsRecord() && controller.Contains("name")) options.controller_name = controller.TextOr("name", "");
  auto flight = std::make_unique<ProfileFlight>(Kp2From(runtime), SiteFrom(site), ProfileFrom(profile),
                                                FlightPlan::FromRecord(plan), WaypointsFrom(scenario["waypoints"]),
                                                std::move(options));
  const py::dict flown = scenario.attr("copy")();
  flown["ground_track"] = RowsOf(flight->PlannedTrack());
  flown["obstacles"] = FromJson(flight->Obstacles().ToRecord());
  return HoldFlight(FlightObjects{runtime, site, profile, flown, std::move(logger)}, std::move(flight));
}

void BindPlans(py::module_& module) {
  module.attr("LOWEST_CONVERSION_M") = analysis::kLowestConversionM;
  module.attr("MAX_FLIGHT_S") = analysis::kMaxFlightS;
  module.attr("DESCENT_SLOPE") = analysis::kDescentSlope;
  module.attr("APPROACH_SHARE") = analysis::kApproachShare;
  module.attr("DEPARTURE_METHODS") = [] {
    py::list names;
    for (const std::string_view name : analysis::DepartureMethods()) names.append(py::cast(name));
    return py::tuple(names);
  }();
  module.def("default_plan", [] { return FromJson(analysis::DefaultPlan()); });
  module.def("plan_ranges", [](const Json& profile) {
    py::dict ranges;
    for (const auto& range : analysis::PlanRanges(profile)) ranges[py::cast(range.field)] = py::make_tuple(range.low, range.high);
    return ranges;
  }, py::arg("profile"));
  module.def("offered_cruise_speeds", &analysis::OfferedCruiseSpeeds, py::arg("cruise_mps"));
  module.def("check_plan", [](const Json& profile, const std::vector<std::string>& return_methods, const Json& raw) {
    return FromJson(analysis::CheckPlan(profile, return_methods, raw));
  }, py::arg("profile"), py::arg("return_methods"), py::arg("raw"));
  module.def("plan_tuning", [](const std::string& model, const Json& profile, const Json& plan, const Json& controller) {
    return FromJson(analysis::PlanTuning(model, profile, FlightPlan::FromRecord(plan), controller));
  }, py::arg("model"), py::arg("profile"), py::arg("plan"), py::arg("controller") = py::none());
  module.def("approach_speed", [](double full_tilt_mps, double cruise_speed_mps) {
    FlightPlan plan;
    plan.cruise_speed_mps = cruise_speed_mps;
    return analysis::ApproachSpeedMps(full_tilt_mps, plan);
  }, py::arg("full_tilt_mps"), py::arg("cruise_speed_mps"));
  module.def("conversion_height", [](const std::string& shape, double base_m, double change_m, double progress) {
    const auto known = analysis::HeightShapeNamed(shape);
    return analysis::ConversionHeightM(known.value_or(analysis::HeightShape::kHold), base_m, change_m, progress);
  }, py::arg("shape"), py::arg("base_m"), py::arg("change_m"), py::arg("progress"));
}

void BindCourses(py::module_& module) {
  module.def("profile_course", [](const py::object& corners, const Json& plan, std::optional<double> approach_mps) {
    std::vector<analysis::RouteCorner> route;
    for (const py::handle corner : corners) route.push_back(analysis::RouteCorner::FromRecord(ToJson(corner)));
    const analysis::ProfileCourse course = analysis::CourseOf(route, FlightPlan::FromRecord(plan), approach_mps);
    py::list waypoints;
    for (const auto& point : course.waypoints) waypoints.append(FromJson(point.ToRecord()));
    std::vector<ProfileFlight::TrackPoint> track;
    for (const auto& point : course.track) track.push_back({point.north_m, point.east_m, point.altitude_m});
    return py::make_tuple(waypoints, RowsOf(track));
  }, py::arg("corners"), py::arg("plan"), py::arg("approach_mps") = py::none(),
             "The waypoints of a plan, and the line over the ground at its heights.");
  module.def("leg_lengths", [](const py::object& points) { return analysis::LegLengths(LegEndsFrom(points)); },
             py::arg("points"));
  module.def("cruise_wind_delay", [](const py::object& points, const std::vector<double>& lengths, double cruise, double wn,
                                     double we) {
    return analysis::CruiseWindDelayS(LegEndsFrom(points), lengths, cruise, wn, we);
  }, py::arg("points"), py::arg("lengths"), py::arg("cruise"), py::arg("wn"), py::arg("we"));
  module.def("sustained_tailwind", [](double previous, const py::object& wind, const py::object& mean, double north, double east,
                                      double dt, double tau) {
    const Items now(wind), usual(mean);
    return analysis::SustainedTailwind(previous, {Real(now[0]), Real(now[1]), 0.0}, {Real(usual[0]), Real(usual[1]), 0.0}, north,
                                       east, dt, tau);
  }, py::arg("previous"), py::arg("wind"), py::arg("mean"), py::arg("north"), py::arg("east"), py::arg("dt"), py::arg("tau"));
}

template <typename Read>
[[nodiscard]] auto Asked(Read read) {
  return [read](Held& self) { return (Probe{*self.flight}.*read)(); };
}
template <typename Value>
[[nodiscard]] auto Placed(void (Probe::*write)(Value)) {
  return [write](Held& self, Value value) { (Probe{*self.flight}.*write)(std::move(value)); };
}

void BindFlight(py::module_& module) {
  py::class_<Held> type(module, "ProfileFlight", "A KP-2 flight along the test route by a plan (flight_profile.hpp).");
  type.def(py::init(&OpenFlight), py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::arg("plan"),
           py::kw_only(), py::arg("buildings") = py::none(), py::arg("stopping") = py::none(), py::arg("route_length_m"),
           py::arg("controller") = py::none(), py::arg("mode") = "normal", py::arg("logger") = py::none(),
           py::arg("dynamics") = py::none(), py::arg("wind_resolver") = py::none(), py::arg("initial_wind") = py::none());
  DefineVdtFlight(type);
  type.def_property_readonly("wind_departure", [](const Held& self) { return self.flight->DepartsUpwind(); })
      .def_property_readonly("height_ref", [](const Held& self) { return self.flight->HeightReferenceM(); })
      .def_property("start_height", [](const Held& self) { return self.flight->StartHeightM(); }, Placed(&Probe::SetStartHeight))
      .def("planned_track", [](Held& self) { return RowsOf(self.flight->PlannedTrack()); })
      .def("obstacle_summary", [](const Held& self) { return FromJson(self.flight->Obstacles().ToRecord()); });

  // For the tests and the calibration of the stops.
  type.def_property("field", Asked(&Probe::Field), Placed(&Probe::SetField))
      .def_property("heights", Asked(&Probe::Heights), Placed(&Probe::SetHeights))
      .def_property("brake_from_m", Asked(&Probe::BrakeFrom), Placed(&Probe::SetBrakeFrom))
      .def_property("test_phase", [](const Held& self) { return NameOf(self.flight->Stage()); },
                    [](Held& self, const std::string& name) { Probe{*self.flight}.SetStage(StageFrom(name)); })
      .def_property("mission_index", Asked(&Probe::Leg), Placed(&Probe::SetLeg))
      .def_property("final_crosswind_mps", Asked(&Probe::Crosswind), Placed(&Probe::SetCrosswind))
      .def_property("approach_gust_mps", Asked(&Probe::Gust), Placed(&Probe::SetGust))
      .def_property("route_velocity", nullptr,
                    [](Held& self, const std::array<double, 3>& from) {
                      Probe{*self.flight}.PaceFrom(from[0], from[1], from[2]);
                    })
      .def_property_readonly("approach_speed_mps", Asked(&Probe::ApproachMps))
      .def_property_readonly("nominal_approach_mps", Asked(&Probe::NominalApproachMps))
      .def_property_readonly("runup_speed", Asked(&Probe::RunupMps))
      .def_property_readonly("cruise_timeout_s", Asked(&Probe::CruiseTimeoutS))
      .def_property_readonly("downflow_margin_m", Asked(&Probe::DownflowMargin))
      .def_property_readonly("leg_lengths", Asked(&Probe::LegLengths))
      .def_property_readonly("final_north", Asked(&Probe::FinalNorth))
      .def_property_readonly("final_east", Asked(&Probe::FinalEast))
      .def_property_readonly("turbulence_flare", [](Held& self) { return FromJson(Probe{*self.flight}.TurbulenceFlare()); })
      .def_property_readonly("rollout_crossload", [](Held& self) { return FromJson(Probe{*self.flight}.RolloutCrossload()); })
      .def("tailwind", Asked(&Probe::Tailwind))
      .def("approach_in_gust", Asked(&Probe::ApproachInGust))
      .def("path_offset", [](Held& self, double remaining) { return Probe{*self.flight}.PathOffset(remaining); },
           py::arg("remaining"))
      .def("final_airspeed", [](Held& self, const std::string& mode) {
        return Probe{*self.flight}.FinalAirspeed(MethodFrom(mode));
      }, py::arg("mode"))
      .def("braking_distance", [](Held& self, double speed, const std::string& mode) {
        return Probe{*self.flight}.BrakingDistance(speed, MethodFrom(mode));
      }, py::arg("speed"), py::arg("mode"))
      .def("local_floor", [](Held& self, const Json& s) { return Probe{*self.flight}.LocalFloor(s); }, py::arg("s"))
      .def("hover_departure_heading", [](Held& self, const Json& s) { return Probe{*self.flight}.HoverDepartureHeading(s); },
           py::arg("s"))
      .def("capturing_final", [](Held& self, const Json& s, double speed, double to_exit, const std::string& mode) {
        return Probe{*self.flight}.CapturesFinal(s, speed, to_exit, MethodFrom(mode));
      }, py::arg("s"), py::arg("speed"), py::arg("to_exit"), py::arg("mode"))
      .def("runup_command", [](Held& self, const Json& s, double heading, double speed, double height, bool diagonal) {
        const auto command = Probe{*self.flight}.RunUp(s, heading, speed, height, diagonal);
        return command ? py::object(py::make_tuple((*command)[0], (*command)[1], (*command)[2], (*command)[3]))
                       : py::object(py::none());
      }, py::arg("s"), py::arg("heading"), py::arg("speed"), py::arg("height"), py::kw_only(), py::arg("diagonal") = false)
      .def("_reset_rollout", Asked(&Probe::ResetRollout))
      .def("_rollout_wind", [](Held& self, double height, double down) {
        Probe{*self.flight}.WatchRolloutGust(height, down);
      }, py::arg("height"), py::arg("down"));
}

}  // namespace

AERODT_PYTHON_BINDING(flight_profile, "vdt_flight", "route_obstacles", "stopping") {
  BindPlans(module);
  BindCourses(module);
  BindFlight(module);
}
