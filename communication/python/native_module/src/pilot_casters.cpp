#include "aerodt/communication/python/pilot_casters.hpp"

#include <pybind11/stl.h>

#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
namespace contracts = engine::contracts;
using engine::simulation::PilotPolicy;
using foundation::records::Json;

struct Rule {
  Key name;
  double PilotPolicy::*number{};
  bool PilotPolicy::*mark{};

  Rule(const char* text, double PilotPolicy::*member) : name(text), number(member) {}
  Rule(const char* text, bool PilotPolicy::*member) : name(text), mark(member) {}
};

[[nodiscard]] const std::vector<Rule>& Rules() {
  static const std::vector<Rule> rules{
      {"arrival_request_lead_s", &PilotPolicy::arrival_request_lead_s},
      {"pilot_self_hold", &PilotPolicy::pilot_self_hold},
      {"traffic_avoidance", &PilotPolicy::traffic_avoidance},
      {"traffic_lookahead_s", &PilotPolicy::traffic_lookahead_s},
      {"traffic_horizontal_m", &PilotPolicy::traffic_horizontal_m},
      {"traffic_vertical_m", &PilotPolicy::traffic_vertical_m},
      {"traffic_right_m", &PilotPolicy::traffic_right_m},
      {"traffic_clear_s", &PilotPolicy::traffic_clear_s},
      {"max_speed_mps", &PilotPolicy::max_speed_mps},
      {"precision_capture_m", &PilotPolicy::precision_capture_m},
      {"turn_capture_m", &PilotPolicy::turn_capture_m},
      {"approach_brake_mps2", &PilotPolicy::approach_brake_mps2},
      {"approach_gain", &PilotPolicy::approach_gain},
      {"reverse_speed_mps", &PilotPolicy::reverse_speed_mps},
      {"reverse_transition_s", &PilotPolicy::reverse_transition_s},
      {"reverse_margin_m", &PilotPolicy::reverse_margin_m},
      {"reverse_brake_span", &PilotPolicy::reverse_brake_span},
      {"climb_rate_mps", &PilotPolicy::climb_rate_mps},
      {"wing_altitude_gain", &PilotPolicy::wing_altitude_gain},
      {"descent_rate_mps", &PilotPolicy::descent_rate_mps},
      {"approach_horizontal_speed_mps", &PilotPolicy::approach_horizontal_speed_mps},
      {"landing_rate_mps", &PilotPolicy::landing_rate_mps},
      {"hover_capture_m", &PilotPolicy::hover_capture_m},
      {"hover_settle_s", &PilotPolicy::hover_settle_s},
      {"descent_settle_s", &PilotPolicy::descent_settle_s},
      {"hold_speed_mps", &PilotPolicy::hold_speed_mps},
      {"wing_stall_mps", &PilotPolicy::wing_stall_mps},
      {"wing_recover_mps", &PilotPolicy::wing_recover_mps},
  };
  return rules;
}

// A member of a row that can be missing or None.
[[nodiscard]] std::optional<double> RealIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  return value ? std::optional(Real(value)) : std::nullopt;
}
[[nodiscard]] std::optional<std::string> TextIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  return value ? std::optional(std::string(Text(value))) : std::nullopt;
}
[[nodiscard]] std::int64_t Whole(py::handle value) {
  const long long number = PyLong_AsLongLong(value.ptr());
  if (number == -1 && PyErr_Occurred()) throw py::error_already_set();
  return number;
}
[[nodiscard]] std::optional<std::int64_t> WholeIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  return value ? std::optional(Whole(value)) : std::nullopt;
}
// A number the pilot can judge by. A text, a mark or None is as good as nothing.
[[nodiscard]] std::optional<double> NumberIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  if (!value || !(PyFloat_CheckExact(value.ptr()) || PyLong_CheckExact(value.ptr()))) return std::nullopt;
  return Real(value);
}
template <std::size_t kCount>
[[nodiscard]] std::optional<std::array<double, kCount>> RealsIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  if (!value) return std::nullopt;
  const Items items(value);
  if (items.Size() != kCount) throw py::value_error(std::to_string(kCount) + " numbers are needed");
  std::array<double, kCount> numbers{};
  for (std::size_t i = 0; i < kCount; ++i) numbers[i] = Real(items[i]);
  return numbers;
}
template <std::size_t kCount>
[[nodiscard]] py::object TupleOf(const std::optional<std::array<double, kCount>>& numbers) {
  if (!numbers) return py::none();
  py::tuple result(kCount);
  for (std::size_t i = 0; i < kCount; ++i) result[i] = (*numbers)[i];
  return std::move(result);
}

// Three finite numbers in a list or a tuple. Anything else is not a place to go to.
[[nodiscard]] std::optional<contracts::Geodetic> TargetIf(py::handle row, const Key& name) {
  const py::object value = FieldIf(row, name);
  if (!value || !(PyList_Check(value.ptr()) || PyTuple_Check(value.ptr()))) return std::nullopt;
  const Items items(value);
  if (items.Size() != 3) return std::nullopt;
  std::array<double, 3> numbers{};
  for (std::size_t i = 0; i < 3; ++i) {
    if (PyBool_Check(items[i].ptr()) || !(PyFloat_Check(items[i].ptr()) || PyLong_Check(items[i].ptr()))) return std::nullopt;
    numbers[i] = Real(items[i]);
    if (!std::isfinite(numbers[i])) return std::nullopt;
  }
  return contracts::Geodetic{numbers[0], numbers[1], numbers[2]};
}

// What the pilot reads of the slot PSU gave it. The other members say how PSU came to it.
[[nodiscard]] std::shared_ptr<const contracts::ArrivalForecast> ForecastIf(py::handle row, const Key& name) {
  static const Key kOrder("order"), kWait("expected_wait_s"), kTouchdown("touchdown_soc_pct"), kReserve("reserve_soc_pct"),
      kCritical("critical_soc_pct");
  const py::object given = FieldIf(row, name);
  if (!Truthy(given)) return nullptr;
  auto forecast = std::make_shared<contracts::ArrivalForecast>();
  forecast->order = WholeIf(given, kOrder).value_or(0);
  forecast->expected_wait_s = NumberIf(given, kWait).value_or(std::numeric_limits<double>::quiet_NaN());
  forecast->touchdown_soc_pct = NumberIf(given, kTouchdown);
  forecast->reserve_soc_pct = NumberIf(given, kReserve);
  forecast->critical_soc_pct = NumberIf(given, kCritical);
  return forecast;
}

}  // namespace

PilotPolicy PilotPolicyOf(py::handle rules) {
  if (py::isinstance<PilotPolicy>(rules)) return rules.cast<const PilotPolicy&>();
  PilotPolicy policy;
  const bool plain = PyDict_Check(rules.ptr());
  for (const Rule& rule : Rules()) {
    py::object value;
    if (plain) {
      value = py::reinterpret_borrow<py::object>(PyDict_GetItemWithError(rules.ptr(), rule.name.ptr()));
      if (!value && PyErr_Occurred()) throw py::error_already_set();
    } else if (rules.contains(py::handle(rule.name.ptr()))) {
      value = Field(rules, rule.name);
    }
    if (!value) continue;
    if (rule.number) {
      policy.*rule.number = Real(value);
    } else {
      policy.*rule.mark = Truthy(value);
    }
  }
  return policy;
}

std::shared_ptr<const engine::simulation::Route> RouteOf(py::handle route) {
  using engine::simulation::Phase;
  using engine::simulation::Route;
  if (py::isinstance<Route>(route)) return route.cast<std::shared_ptr<Route>>();
  static const Key kPhases("phases"), kStage("stage"), kPoints("points"), kSpeed("speed_mps");
  engine::simulation::PhaseList phases;
  for (const py::handle phase : Attribute(route, kPhases)) {
    if (py::isinstance<Phase>(phase)) {
      phases.push_back(phase.cast<std::shared_ptr<Phase>>());
      continue;
    }
    std::vector<contracts::Geodetic> points;
    for (const py::handle point : Attribute(phase, kPoints)) points.push_back(point.cast<contracts::Geodetic>());
    phases.push_back(std::make_shared<const Phase>(Text(Attribute(phase, kStage)), "", std::move(points), 0.0,
                                                   Real(Attribute(phase, kSpeed))));
  }
  const py::object model = py::getattr(route, "flight_model", py::none());
  const py::object descent = py::getattr(route, "descent_index", py::none());
  auto made = std::make_shared<Route>(engine::simulation::RouteKey(), std::move(phases), nullptr, nullptr,
                                      model.is_none() ? std::nullopt : std::optional(std::string(Text(model))));
  made->descent_index = descent.is_none() ? std::nullopt : std::optional(descent.cast<std::size_t>());
  return made;
}

contracts::Geodetic PlaceOf(py::handle row) {
  static const Key kLatitude("latitude_deg"), kLongitude("longitude_deg"), kAltitude("altitude_m");
  return {Real(Field(row, kLatitude)), Real(Field(row, kLongitude)), Real(Field(row, kAltitude))};
}

contracts::ObservedMotion MotionOf(py::handle row) {
  static const Key kHeading("heading_deg"), kSpeed("speed_mps"), kGroundSpeed("ground_speed_mps"), kNorth("north_mps"),
      kEast("east_mps"), kClimb("climb_mps");
  return {.heading_deg = RealIf(row, kHeading),
          .speed_mps = RealIf(row, kSpeed),
          .ground_speed_mps = RealIf(row, kGroundSpeed),
          .north_mps = RealIf(row, kNorth),
          .east_mps = RealIf(row, kEast),
          .climb_mps = RealIf(row, kClimb)};
}

contracts::TrafficRow TrafficRowOf(py::handle row) {
  static const Key kIdentifier("aircraft_id"), kPhase("phase"), kRoutePhase("route_phase"), kSequence("sequence"),
      kDestination("destination"), kFato("arrival_fato"), kActive("terminal_arrival_active"), kStarted("approach_started_s"),
      kAuthorized("final_authorized_s"), kRequested("requested_s"), kOrder("psu_order"), kUnavailable("psu_slot_unavailable"),
      kAssigned("psu_holding_assigned"), kRoom("right_room_m"), kOffset("right_offset_m"), kResume("resume_target"),
      kForecast("psu_forecast"), kManual("manual"), kUnimpeded("unimpeded_soc_pct"), kBurn("hold_soc_pct_per_s"),
      kReserveLevel("reserve_level"), kReserveDeadline("reserve_deadline_s");
  contracts::TrafficRow result;
  result.aircraft_id = Text(Field(row, kIdentifier));
  result.phase = Text(Field(row, kPhase));
  result.position = PlaceOf(row);
  result.motion = MotionOf(row);
  result.route_phase = TextIf(row, kRoutePhase);
  result.sequence = RealIf(row, kSequence);
  result.destination = TextIf(row, kDestination).value_or("");
  result.arrival_fato = TextIf(row, kFato).value_or("");
  result.terminal_arrival_active = Truthy(FieldIf(row, kActive));
  result.approach_started_s = RealIf(row, kStarted);
  result.final_authorized_s = RealIf(row, kAuthorized);
  result.requested_s = RealIf(row, kRequested);
  result.psu_order = WholeIf(row, kOrder);
  result.psu_slot_unavailable = Truthy(FieldIf(row, kUnavailable));
  result.reserve_level = WholeIf(row, kReserveLevel).value_or(0);
  result.reserve_deadline_s = NumberIf(row, kReserveDeadline);
  result.psu_holding_assigned = Truthy(FieldIf(row, kAssigned));
  result.right_room_m = RealIf(row, kRoom).value_or(0.0);
  result.right_offset_m = RealIf(row, kOffset).value_or(0.0);
  result.resume_target = TargetIf(row, kResume);
  result.psu_forecast = ForecastIf(row, kForecast);
  result.manual = Truthy(FieldIf(row, kManual));
  result.unimpeded_soc_pct = NumberIf(row, kUnimpeded);
  result.hold_soc_pct_per_s = NumberIf(row, kBurn);
  return result;
}

contracts::TrafficRow TrafficRowWithoutPlaceOf(py::handle row) {
  py::dict whole;
  for (const char* const text : {"aircraft_id", "phase"}) whole[text] = "";
  for (const char* const number : {"latitude_deg", "longitude_deg", "altitude_m"}) whole[number] = 0.0;
  whole.attr("update")(row);
  return TrafficRowOf(whole);
}

contracts::SeparationRow SeparationRowOf(py::handle row) {
  static const Key kIdentifier("aircraft_id"), kAirborne("airborne"), kInstruction("instruction"), kTraffic("traffic_id"),
      kGuidance("guidance"), kMutable("landing_yaw_mutable"), kTarget("separation_target");
  contracts::SeparationRow result;
  result.aircraft_id = Text(Field(row, kIdentifier));
  result.position = PlaceOf(row);
  result.motion = MotionOf(row);
  result.airborne = Truthy(FieldIf(row, kAirborne));
  if (const py::object guidance = FieldIf(row, kGuidance); Truthy(guidance)) {
    if (const py::object free = FieldIf(guidance, kMutable)) result.landing_yaw_mutable = free.ptr() == Py_True;
  }
  if (const py::object instruction = FieldIf(row, kInstruction); Truthy(instruction))
    result.traffic_id = TextIf(instruction, kTraffic);
  if (const auto target = RealsIf<3>(row, kTarget)) result.separation_target = {(*target)[0], (*target)[1], (*target)[2]};
  return result;
}

contracts::GuidanceStatus GuidanceStatusOf(py::handle guidance) {
  static const Key kAvailable("available"), kReason("reason"), kWaypoint("waypoint_index"), kMutable("landing_yaw_mutable");
  contracts::GuidanceStatus status;
  status.available = Truthy(FieldIf(guidance, kAvailable));
  status.reason = TextIf(guidance, kReason).value_or("");
  status.waypoint_index = WholeIf(guidance, kWaypoint);
  if (const py::object free = FieldIf(guidance, kMutable)) status.landing_yaw_mutable = Truthy(free);
  return status;
}

py::dict FromGuidanceStatus(const contracts::GuidanceStatus& guidance) {
  py::dict result;
  result["available"] = guidance.available;
  result["reason"] = guidance.reason;
  result["waypoint_index"] = guidance.waypoint_index;
  result["landing_yaw_mutable"] = guidance.landing_yaw_mutable;
  return result;
}

std::shared_ptr<const std::string> ActuatorTextOf(py::handle observation) {
  if (!observation || observation.is_none()) return nullptr;
  if (PyUnicode_Check(observation.ptr())) return std::make_shared<const std::string>(Text(observation));
  return std::make_shared<const std::string>(ToJson(observation).Dump());
}

py::object FromActuatorText(const std::shared_ptr<const std::string>& text) {
  return text ? FromJson(Json::Parse(*text)) : py::none();
}

contracts::PilotSample SampleOf(py::handle answer) {
  static const Key kHeading("heading_deg"), kSpeed("speed_mps"), kPhase("phase_index"), kElapsed("phase_elapsed"),
      kDone("done"), kPitch("pitch_deg"), kRoll("roll_deg"), kTilt("tilt_deg"), kClimb("climb_mps"),
      kGroundSpeed("ground_speed_mps"), kVelocity("velocity_ned_mps"), kNorth("north_mps"), kEast("east_mps"),
      kTarget("route_target_index"), kSegment("segment_index"), kSurfaces("control_surface_deg"),
      kActuators("actuator_observation"), kRotor("rotor_radps"), kGrounded("grounded"), kTime("physics_time_s"),
      kGuidance("guidance");
  contracts::PilotSample sample;
  const contracts::Geodetic place = PlaceOf(answer);
  sample.latitude_deg = place.latitude_deg;
  sample.longitude_deg = place.longitude_deg;
  sample.altitude_m = place.altitude_m;
  const py::object heading = Field(answer, kHeading);
  if (!heading.is_none()) sample.heading_deg = Real(heading);
  sample.speed_mps = Real(Field(answer, kSpeed));
  sample.phase_index = Whole(Field(answer, kPhase));
  sample.phase_elapsed = Real(Field(answer, kElapsed));
  sample.done = Truthy(Field(answer, kDone));
  sample.pitch_deg = RealIf(answer, kPitch);
  sample.roll_deg = RealIf(answer, kRoll);
  sample.tilt_deg = NumberIf(answer, kTilt);
  sample.climb_mps = NumberIf(answer, kClimb);
  sample.ground_speed_mps = RealIf(answer, kGroundSpeed);
  sample.velocity_ned_mps = RealsIf<3>(answer, kVelocity);
  sample.north_mps = RealIf(answer, kNorth);
  sample.east_mps = RealIf(answer, kEast);
  sample.route_target_index = WholeIf(answer, kTarget);
  sample.segment_index = WholeIf(answer, kSegment);
  sample.control_surface_deg = RealsIf<4>(answer, kSurfaces);
  sample.actuator_observation = ActuatorTextOf(FieldIf(answer, kActuators));
  sample.rotor_radps = RealIf(answer, kRotor);
  if (const py::object grounded = FieldIf(answer, kGrounded)) sample.grounded = Truthy(grounded);
  sample.physics_time_s = RealIf(answer, kTime);
  if (const py::object guidance = FieldIf(answer, kGuidance); Truthy(guidance)) {
    sample.guidance = std::make_shared<contracts::GuidanceStatus>(GuidanceStatusOf(guidance));
  }
  return sample;
}

py::dict FromSample(const contracts::PilotSample& sample) {
  py::dict result;
  result["latitude_deg"] = sample.latitude_deg;
  result["longitude_deg"] = sample.longitude_deg;
  result["altitude_m"] = sample.altitude_m;
  result["heading_deg"] = sample.heading_deg;
  result["pitch_deg"] = sample.pitch_deg;
  result["roll_deg"] = sample.roll_deg;
  result["tilt_deg"] = sample.tilt_deg;
  result["climb_mps"] = sample.climb_mps;
  result["ground_speed_mps"] = sample.ground_speed_mps;
  result["velocity_ned_mps"] = TupleOf(sample.velocity_ned_mps);
  result["route_target_index"] = sample.route_target_index;
  result["control_surface_deg"] = TupleOf(sample.control_surface_deg);
  result["actuator_observation"] = FromActuatorText(sample.actuator_observation);
  result["rotor_radps"] = sample.rotor_radps;
  result["speed_mps"] = sample.speed_mps;
  result["grounded"] = sample.grounded;
  result["north_mps"] = sample.north_mps;
  result["east_mps"] = sample.east_mps;
  result["segment_index"] = sample.segment_index;
  result["phase_index"] = sample.phase_index;
  result["phase_elapsed"] = sample.phase_elapsed;
  result["done"] = sample.done;
  result["physics_time_s"] = sample.physics_time_s;
  result["guidance"] = sample.guidance ? py::object(FromGuidanceStatus(*sample.guidance)) : py::none();
  return result;
}

// ---- what a pilot on the pad sees ----

namespace {

[[nodiscard]] contracts::OutboundFlight OutboundFlightOf(py::handle row, const Key& route) {
  static const Key kTakeoff("takeoff_index"), kHeading("departure_heading");
  return {RouteOf(Field(row, route)), Whole(Field(row, kTakeoff)), RealIf(row, kHeading)};
}

[[nodiscard]] std::vector<contracts::Geodetic> LineOf(py::handle points) {
  const Items items(points);
  std::vector<contracts::Geodetic> line;
  line.reserve(items.Size());
  for (std::size_t at = 0; at < items.Size(); ++at) line.push_back(items[at].cast<contracts::Geodetic>());
  return line;
}

[[nodiscard]] py::object Shown(const std::shared_ptr<const engine::simulation::Route>& route) {
  return py::cast(std::const_pointer_cast<engine::simulation::Route>(route));
}

}  // namespace

contracts::TrafficInSight TrafficInSightOf(py::handle row) {
  static const Key kIdentifier("aircraft_id"), kFlight("flight_id"), kPosition("position"), kEnd("climb_end"),
      kInbound("inbound"), kHolding("holding"), kApproach("approach"), kApproachHeading("approach_heading"),
      kVacating("vacating"), kSpacing("entry_spacing_s"), kClimb("climb"), kBayVelocity("bay_velocity"), kOutbound("outbound"),
      kDeparture("departure_route"), kSameOrigin("same_origin"), kSameFato("same_fato"), kSharedEntry("shared_entry"),
      kRoute("route"), kFirst("first_index"), kSegment("segment_index"), kHeading("heading"), kVelocity("velocity"),
      kTilt("tilt_deg");
  contracts::TrafficInSight seen;
  seen.aircraft_id = Text(Field(row, kIdentifier));
  seen.flight_id = Text(Field(row, kFlight));
  seen.position = Field(row, kPosition).cast<contracts::Geodetic>();
  if (const py::object end = Field(row, kEnd); !end.is_none()) seen.climb_end = end.cast<contracts::Geodetic>();
  seen.inbound = Truthy(FieldIf(row, kInbound));
  seen.holding = Truthy(FieldIf(row, kHolding));
  if (const py::object way = FieldIf(row, kApproach); Truthy(way)) {
    contracts::DescentInSight& descent = seen.descent.emplace();
    descent.way = LineOf(way);
    descent.heading_deg = RealIf(row, kApproachHeading);
    if (Truthy(FieldIf(row, kOutbound))) descent.to_bay = {RealsIf<3>(row, kBayVelocity), OutboundFlightOf(row, kOutbound)};
    descent.vacating = Truthy(FieldIf(row, kVacating));
    descent.entry_spacing_s = Real(Field(row, kSpacing));
    descent.climb = LineOf(Field(row, kClimb));
  }
  if (Truthy(FieldIf(row, kDeparture))) {
    contracts::FlightInSight& flight = seen.flight.emplace();
    flight.departure = OutboundFlightOf(row, kDeparture);
    flight.same_origin = Truthy(FieldIf(row, kSameOrigin));
    flight.same_fato = Truthy(FieldIf(row, kSameFato));
    flight.shared_entry = Truthy(Field(row, kSharedEntry));
    flight.entry_spacing_s = Real(Field(row, kSpacing));
    flight.route = RouteOf(Field(row, kRoute));
    flight.observed = {.first_index = Whole(Field(row, kFirst)),
                       .segment_index = Whole(Field(row, kSegment)),
                       .position = seen.position,
                       .velocity_ned_mps = RealsIf<3>(row, kVelocity),
                       .heading_deg = RealIf(row, kHeading),
                       .tilt_deg = RealIf(row, kTilt),
                       .end_index = std::nullopt};
  }
  return seen;
}

py::dict FromTrafficInSight(const contracts::TrafficInSight& seen) {
  py::dict row(py::arg("aircraft_id") = seen.aircraft_id, py::arg("flight_id") = seen.flight_id,
               py::arg("position") = seen.position, py::arg("climb_end") = seen.climb_end, py::arg("inbound") = seen.inbound,
               py::arg("holding") = seen.holding);
  const auto tell_departure = [&row](const char* route, const contracts::OutboundFlight& departure) {
    row[route] = Shown(departure.route);
    row["takeoff_index"] = departure.takeoff_index;
    row["departure_heading"] = departure.heading_deg;
  };
  if (const auto& descent = seen.descent) {
    row["approach"] = descent->way;
    row["approach_heading"] = descent->heading_deg;
    if (const auto& turn = descent->to_bay) {
      row["bay_velocity"] = TupleOf(turn->velocity_ned_mps);
      tell_departure("outbound", turn->departure);
    }
    row["vacating"] = descent->vacating;
    row["entry_spacing_s"] = descent->entry_spacing_s;
    row["climb"] = descent->climb;
  }
  if (const auto& flight = seen.flight) {
    row["same_origin"] = flight->same_origin;
    row["same_fato"] = flight->same_fato;
    tell_departure("departure_route", flight->departure);
    row["entry_spacing_s"] = flight->entry_spacing_s;
    row["shared_entry"] = flight->shared_entry;
    row["route"] = Shown(flight->route);
    row["first_index"] = flight->observed.first_index;
    row["heading"] = flight->observed.heading_deg;
    row["segment_index"] = flight->observed.segment_index;
    row["velocity"] = TupleOf(flight->observed.velocity_ned_mps);
    row["tilt_deg"] = flight->observed.tilt_deg;
  }
  return row;
}

}  // namespace aerodt::communication::python
