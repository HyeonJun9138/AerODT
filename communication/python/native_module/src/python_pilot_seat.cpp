#include "aerodt/communication/python/python_pilot_seat.hpp"

#include <pybind11/stl.h>

#include <algorithm>
#include <cstddef>
#include <exception>
#include <limits>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/native_seat.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
namespace contracts = engine::contracts;
using engine::simulation::PilotPolicy;
using engine::simulation::Route;
using foundation::geodesy::Geodetic;
using foundation::records::IsOneOf;
using foundation::records::Json;
using foundation::records::KindOf;
using foundation::records::ProblemKind;

// ---- what a pilot is told, in the dicts it always got ----

[[nodiscard]] py::object Shown(const std::shared_ptr<const Route>& route) { return py::cast(std::const_pointer_cast<Route>(route)); }
// The object Python has for it already, or a copy.
[[nodiscard]] py::object Shown(const Route& route) { return py::cast(route, py::return_value_policy::copy); }
[[nodiscard]] py::object Shown(const PilotPolicy& policy) { return py::cast(policy, py::return_value_policy::copy); }

template <typename Value>
void TellIf(py::dict& told, const char* name, const std::optional<Value>& value) {
  if (value) told[name] = *value;
}

void TellPlace(py::dict& told, const Geodetic& position, const contracts::ObservedMotion& motion) {
  told["latitude_deg"] = position.latitude_deg;
  told["longitude_deg"] = position.longitude_deg;
  told["altitude_m"] = position.altitude_m;
  TellIf(told, "heading_deg", motion.heading_deg);
  TellIf(told, "speed_mps", motion.speed_mps);
  TellIf(told, "ground_speed_mps", motion.ground_speed_mps);
  TellIf(told, "north_mps", motion.north_mps);
  TellIf(told, "east_mps", motion.east_mps);
  TellIf(told, "climb_mps", motion.climb_mps);
}

[[nodiscard]] py::dict Told(const contracts::TrafficRow& row) {
  py::dict told;
  told["aircraft_id"] = row.aircraft_id;
  TellPlace(told, row.position, row.motion);
  told["phase"] = row.phase;
  told["right_room_m"] = row.right_room_m;
  told["right_offset_m"] = row.right_offset_m;
  told["resume_target"] = row.resume_target;
  told["route_phase"] = row.route_phase;
  told["destination"] = row.destination;
  told["arrival_fato"] = row.arrival_fato.empty() ? py::object(py::none()) : py::cast(row.arrival_fato);
  told["sequence"] = row.sequence;
  told["requested_s"] = row.requested_s;
  told["approach_started_s"] = row.approach_started_s;
  told["final_authorized_s"] = row.final_authorized_s;
  told["terminal_arrival_active"] = row.terminal_arrival_active;
  told["reserve_level"] = row.reserve_level;
  told["reserve_deadline_s"] = row.reserve_deadline_s.value_or(std::numeric_limits<double>::infinity());
  told["psu_holding_assigned"] = row.psu_holding_assigned;
  if (row.psu_slot_unavailable) told["psu_slot_unavailable"] = true;
  if (row.psu_forecast) {
    told["psu_forecast"] = FromJson(row.psu_forecast->ToRecord());
    told["psu_order"] = row.psu_order;
    told["manual"] = row.manual;
    told["unimpeded_soc_pct"] = row.unimpeded_soc_pct;
    told["hold_soc_pct_per_s"] = row.hold_soc_pct_per_s;
  }
  return told;
}

[[nodiscard]] py::dict Told(const contracts::SeparationRow& row) {
  py::dict told;
  told["aircraft_id"] = row.aircraft_id;
  TellPlace(told, row.position, row.motion);
  told["airborne"] = row.airborne;
  if (row.landing_yaw_mutable) told["guidance"] = py::dict(py::arg("landing_yaw_mutable") = *row.landing_yaw_mutable);
  told["instruction"] = row.traffic_id ? py::dict(py::arg("traffic_id") = *row.traffic_id) : py::dict();
  TellIf(told, "separation_target", row.separation_target);
  return told;
}

template <typename Row>
[[nodiscard]] py::list ToldOfAll(std::span<const Row> rows) {
  py::list told;
  for (const Row& row : rows) told.append(Told(row));
  return told;
}

// The rows for the pilot of `own`, who finds itself among them.
struct Surroundings {
  py::object own;
  py::list rows;

  Surroundings(const contracts::SeparationRow& pilot, std::span<const contracts::SeparationRow> others) : rows(ToldOfAll(others)) {
    for (std::size_t i = 0; i < others.size() && !own; ++i) {
      if (others[i].aircraft_id == pilot.aircraft_id) own = rows[i];
    }
    if (!own) own = Told(pilot);
  }
};

[[nodiscard]] py::dict WordsOf(const contracts::EtaObservation& observed) {
  const auto& velocity = observed.velocity_ned_mps;
  py::dict told;
  told["first_index"] = observed.first_index;
  told["segment_index"] = observed.segment_index;
  told["position"] = observed.position;
  told["velocity"] = velocity ? py::object(py::make_tuple((*velocity)[0], (*velocity)[1], (*velocity)[2])) : py::none();
  told["heading"] = observed.heading_deg;
  told["tilt_deg"] = observed.tilt_deg;
  told["end_index"] = observed.end_index;
  return told;
}

// ---- what it answers ----

[[nodiscard]] contracts::PilotInstruction InstructionOf(py::handle command, double now_s) {
  Json told = ToJson(command);
  contracts::PilotInstruction instruction;
  const Json* const readback = told.Find("arrival_readback");
  const std::size_t others = told.AsRecord().Members().size() - (readback ? 1 : 0);
  if (readback && !readback->IsNull()) instruction.arrival_readback = contracts::ArrivalReadback::FromRecord(*readback);
  if (others) {
    if (!told.Find("observed_s")) told.Set("observed_s", now_s);
    instruction.traffic = contracts::TrafficCommand::FromRecord(told);
  }
  return instruction;
}

// What the engine survives: the aircraft cannot fly on. Called where `error` is caught, and throws on what is none of these.
[[nodiscard]] contracts::PilotProblem ProblemOf(const std::exception& error) {
  if (!IsOneOf(error, {ProblemKind::kValue, ProblemKind::kRuntime, ProblemKind::kSystem})) throw;
  return {.kind = KindOf(error) == ProblemKind::kValue ? contracts::PilotProblemKind::kInvalid : contracts::PilotProblemKind::kRuntime,
          .text = error.what()};
}

[[nodiscard]] contracts::PilotSample SampleIn(const py::object& answer) {
  return answer.is_none() ? contracts::PilotSample() : SampleOf(answer);
}

// ---- the seat ----

[[nodiscard]] py::dict ShownWay(const contracts::WayAhead& ahead) {
  py::dict told = WordsOf(ahead.observed);
  told["route"] = Shown(*ahead.route);
  told["waits_at"] = ahead.waits_at;
  return told;
}

class PythonPilots final : public contracts::PilotSeat {
 public:
  explicit PythonPilots(py::handle pilots) : pilots_(pilots) {}
  PythonPilots(const PythonPilots&) = delete;
  PythonPilots& operator=(const PythonPilots&) = delete;
  ~PythonPilots() override {
    const py::gil_scoped_acquire lock;
    under_way_.clear();
  }

  [[nodiscard]] std::string_view Mode() const override {
    const py::gil_scoped_acquire lock;
    mode_ = Text(pilots_.attr("mode"));
    return mode_;
  }
  [[nodiscard]] bool IsPython() const override { return true; }
  [[nodiscard]] contracts::PilotSeatAbilities Abilities() const override {
    const py::gil_scoped_acquire lock;
    const auto can = [this](const char* name) { return !Method(name).is_none(); };
    return {.steps_in_background = can("submit"),
            .steps_in_batches = can("submit_many"),
            .departure_traffic = can("departure_traffic"),
            .flown_ways = can("flown_way"),
            .separation = can("separation_candidates"),
            .traffic_intent = can("set_traffic"),
            .traffic_commands = can("traffic_commands"),
            .entry_estimates = can("estimate_to_entry"),
            .warm_up_batch = can("estimate_many"),
            .cached_entry_estimate = can("cached_entry_estimate"),
            .prepared_entry_estimate = can("prepare_entry_estimate"),
            .remaining_route_estimate = can("remaining_route_estimate"),
            .arrival_request = can("arrival_request_decision"),
            .landing_yaw = can("set_landing_yaw"),
            .arrival_replacement = can("replace_arrival")};
  }

  // ---- the life of a flight ----
  void Start(const std::string& aircraft_id, std::shared_ptr<const Route> route, std::optional<double> heading_deg) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("start", pilots_.attr("start"), aircraft_id, Shown(route), heading_deg);
  }
  void Finish(const std::string& aircraft_id) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("finish", pilots_.attr("finish"), aircraft_id);
  }
  void Close() override {
    const py::gil_scoped_acquire lock;
    waiting_.clear();
    under_way_.clear();
    CallPython<void>("close", pilots_.attr("close"));
  }

  // ---- the intent of the next step ----
  void SetTraffic(const std::string& aircraft_id, double right_m, double speed_factor) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("set_traffic", pilots_.attr("set_traffic"), aircraft_id,
                     py::dict(py::arg("right_m") = right_m, py::arg("speed_factor") = speed_factor));
  }
  bool SetLandingYaw(const std::string& aircraft_id, double heading_deg) override {
    const py::gil_scoped_acquire lock;
    if (!LibraryCan("terminal_guidance_capable", true)) return false;
    return CallPython<bool>("set_landing_yaw", pilots_.attr("set_landing_yaw"), aircraft_id, heading_deg);
  }
  [[nodiscard]] bool CanReplaceArrival(const std::string& aircraft_id) const override {
    const py::gil_scoped_acquire lock;
    const py::object ask = Method("can_replace_arrival");
    if (ask.is_none()) return LibraryCan("arrival_reassignment_capable", false);
    return CallPython<bool>("can_replace_arrival", ask, aircraft_id);
  }
  bool ReplaceArrival(const std::string& aircraft_id, std::shared_ptr<const Route> route) override {
    const py::gil_scoped_acquire lock;
    return CallPython<bool>("replace_arrival", pilots_.attr("replace_arrival"), aircraft_id, Shown(route));
  }
  bool ContinueFrom(const std::string& aircraft_id, std::int64_t phase_index, std::int64_t segment_index) override {
    const py::gil_scoped_acquire lock;
    const py::object goes_on = Method("continue_from");
    return !goes_on.is_none() && CallPython<bool>("continue_from", goes_on, aircraft_id, phase_index, segment_index);
  }

  // ---- the physics of a tick ----
  // Pilots that take several aircraft at once get them all in `Collect`, the others each one as it comes.
  void HandOver(contracts::StepRequest request) override {
    const py::gil_scoped_acquire lock;
    if (Method("submit_many").is_none()) {
      under_way_.push_back(CallPython<py::object>("submit", pilots_.attr("submit"), request.aircraft_id, request.seconds, request.hold));
    } else {
      waiting_.push_back(std::move(request));
    }
  }
  std::vector<contracts::StepAnswer> Collect() override {
    const py::gil_scoped_acquire lock;
    // Taken away at once: a tick that ends with an exception leaves no step for the next one.
    const std::vector<contracts::StepRequest> requests = std::exchange(waiting_, {});
    const std::vector<py::object> submitted = std::exchange(under_way_, {});
    std::vector<contracts::StepAnswer> answers;
    answers.reserve(submitted.size() + requests.size());
    for (const py::object& later : submitted) answers.push_back(ResultOf(later));

    // As many for one thread as each of them has to fly. Rounded down: a thread that is done takes the rest.
    std::vector<std::variant<py::object, contracts::PilotProblem>> later;
    later.reserve(requests.size());
    const std::size_t part = std::max<std::size_t>(1, requests.size() / Workers());
    for (std::size_t first = 0; first < requests.size(); first += part) {
      const auto together = std::span(requests).subspan(first, std::min(part, requests.size() - first));
      try {
        const py::list given = SubmitMany(together);
        for (std::size_t i = 0; i < together.size(); ++i) {
          if (i < given.size()) {
            later.emplace_back(given[i].cast<py::object>());
          } else {
            later.emplace_back(contracts::PilotProblem{.text = "native step was never submitted"});
          }
        }
      } catch (const std::exception& error) {
        later.insert(later.end(), together.size(), ProblemOf(error));
      }
    }
    for (const auto& answer : later) {
      if (const auto* const problem = std::get_if<contracts::PilotProblem>(&answer)) {
        answers.push_back(*problem);
      } else {
        answers.push_back(ResultOf(std::get<py::object>(answer)));
      }
    }
    return answers;
  }
  contracts::StepAnswer Advance(const contracts::StepRequest& request) override {
    const py::gil_scoped_acquire lock;
    try {
      return SampleIn(CallPython<py::object>("advance", pilots_.attr("advance"), request.aircraft_id, request.seconds, request.hold));
    } catch (const std::exception& error) {
      return ProblemOf(error);
    }
  }

  // ---- decisions ----
  Instructions CommandTraffic(std::span<const contracts::TrafficRow> rows, const PilotPolicy& policy, double now_s) override {
    const py::gil_scoped_acquire lock;
    const py::dict commands =
        CallPython<py::object>("traffic_commands", pilots_.attr("traffic_commands"), ToldOfAll(rows), Shown(policy), now_s);
    Instructions instructions;
    for (const auto& [aircraft_id, command] : commands) {
      if (Truthy(command)) instructions.Set(std::string(Text(aircraft_id)), InstructionOf(command, now_s));
    }
    return instructions;
  }
  [[nodiscard]] contracts::ArrivalRequestDecision DecideArrivalRequest(const contracts::ArrivalRequestSituation& situation) const override {
    const py::gil_scoped_acquire lock;
    const auto told = CallPython<py::object>("arrival_request_decision", pilots_.attr("arrival_request_decision"),
                                             py::arg("remaining_s") = situation.remaining_s, py::arg("phase_index") = situation.phase_index,
                                             py::arg("descent_index") = situation.descent_index, py::arg("near_entry") = situation.near_entry);
    static const Key kDue("due"), kLead("lead_s"), kRemaining("remaining_s"), kReason("reason"), kOwner("owner"), kSource("source");
    const auto text = [&](const Key& name) {
      const py::object value = FieldIf(told, name);
      return value ? std::optional(std::string(Text(value))) : std::nullopt;
    };
    const auto number = [&](const Key& name, double otherwise) {
      const py::object value = FieldIf(told, name);
      return value ? Real(value) : otherwise;
    };
    contracts::ArrivalRequestDecision decision;
    decision.due = Truthy(Field(told, kDue));
    decision.lead_s = number(kLead, 0.0);
    decision.remaining_s = number(kRemaining, situation.remaining_s);
    decision.reason = text(kReason).value_or("");
    decision.owner = text(kOwner).value_or(decision.owner);
    decision.source = text(kSource);
    return decision;
  }
  [[nodiscard]] std::vector<contracts::DepartureBlocker> DepartureTraffic(const Geodetic& start, const Geodetic& climb_end,
                                                                          std::span<const contracts::TrafficInSight> others,
                                                                          const PilotPolicy& policy) const override {
    const py::gil_scoped_acquire lock;
    py::list told;
    for (const contracts::TrafficInSight& other : others) told.append(FromTrafficInSight(other));
    std::vector<contracts::DepartureBlocker> blockers;
    static const Key kFlight("flight_id"), kAircraft("aircraft_id"), kOperation("operation"), kReason("reason");
    for (const py::handle blocker : CallPython<py::object>("departure_traffic", pilots_.attr("departure_traffic"), start, climb_end, told, Shown(policy))) {
      contracts::DepartureBlocker& seen = blockers.emplace_back();
      seen.flight_id = Text(Field(blocker, kFlight));
      seen.aircraft_id = Text(Field(blocker, kAircraft));
      if (const py::object operation = FieldIf(blocker, kOperation)) seen.operation = Text(operation);
      if (const py::object reason = FieldIf(blocker, kReason)) seen.reason = Text(reason);
    }
    return blockers;
  }
  [[nodiscard]] std::vector<contracts::FlownPlace> FlownWay(const contracts::WayAhead& ahead, double horizon_s,
                                                            const PilotPolicy& policy) const override {
    const py::gil_scoped_acquire lock;
    std::vector<contracts::FlownPlace> way;
    for (const auto& [seconds, place] : CallPython<std::vector<std::pair<double, Geodetic>>>(
             "flown_way", pilots_.attr("flown_way"), ShownWay(ahead), horizon_s, Shown(policy))) {
      way.push_back({seconds, place});
    }
    return way;
  }
  [[nodiscard]] double SlowestOnWing(const Route& route, const PilotPolicy& policy) const override {
    const py::gil_scoped_acquire lock;
    if (!py::hasattr(pilots_, "slowest_on_wing")) return policy.wing_recover_mps + 3.0;
    return CallPython<double>("slowest_on_wing", pilots_.attr("slowest_on_wing"), Shown(route), Shown(policy));
  }
  [[nodiscard]] std::vector<Geodetic> SeparationCandidates(const contracts::SeparationRow& own, std::span<const contracts::SeparationRow> rows,
                                                           const PilotPolicy& policy) const override {
    const py::gil_scoped_acquire lock;
    const Surroundings seen(own, rows);
    std::vector<Geodetic> places;
    for (const py::handle place :
         CallPython<py::object>("separation_candidates", pilots_.attr("separation_candidates"), seen.own, seen.rows, Shown(policy))) {
      places.push_back(place.cast<Geodetic>());
    }
    return places;
  }
  [[nodiscard]] bool SeparationClear(const contracts::SeparationRow& own, const Geodetic& target,
                                     std::span<const contracts::SeparationRow> rows, const PilotPolicy& policy) const override {
    const py::gil_scoped_acquire lock;
    const Surroundings seen(own, rows);
    return CallPython<bool>("separation_clear", pilots_.attr("separation_clear"), seen.own, target, seen.rows, Shown(policy));
  }

  // ---- times ----
  void EstimateMany(std::span<const contracts::EntryRequest> requests, const Progress& progress) override {
    const py::gil_scoped_acquire lock;
    py::list asked;
    for (const contracts::EntryRequest& request : requests) asked.append(py::make_tuple(Shown(request.route), request.heading_deg));
    const py::object heard = progress ? py::object(py::cpp_function(progress)) : py::none();
    CallPython<void>("estimate_many", pilots_.attr("estimate_many"), asked, py::arg("on_progress") = heard);
  }
  std::optional<double> EstimateToEntry(const contracts::EntryRequest& request) override { return Estimate("estimate_to_entry", request); }
  [[nodiscard]] std::optional<double> CachedEntryEstimate(const contracts::EntryRequest& request) override {
    return Estimate("cached_entry_estimate", request);
  }
  bool PrepareEntryEstimate(const contracts::EntryRequest& request) override {
    const py::gil_scoped_acquire lock;
    return CallPython<bool>("prepare_entry_estimate", pilots_.attr("prepare_entry_estimate"), Shown(request.route), request.heading_deg);
  }
  [[nodiscard]] double RemainingRouteEstimate(const Route& route, const PilotPolicy& policy,
                                              const contracts::EtaObservation& observed) const override {
    const py::gil_scoped_acquire lock;
    return Real(CallPython<py::object>("remaining_route_estimate", pilots_.attr("remaining_route_estimate"), Shown(route),
                                       py::arg("policy") = Shown(policy), **WordsOf(observed)));
  }

  // ---- a day and its screens ----
  void SetDepartureWeather(const std::optional<contracts::FlightWeather>& weather, std::span<const std::string> asset_ids) override {
    const py::gil_scoped_acquire lock;
    const py::object bind = Method("set_departure_weather");
    if (bind.is_none()) {
      if (weather) throw std::invalid_argument("flight_weather: 기상 모사에는 네이티브 비행 엔진이 필요합니다.");
      return;
    }
    CallPython<void>("set_departure_weather", bind, weather ? FromJson(weather->ToRecord()) : py::none(),
                     std::vector<std::string>(asset_ids.begin(), asset_ids.end()));
  }
  [[nodiscard]] std::optional<contracts::PredictionPlan> PlanOf(const std::string& aircraft_id) const override {
    const py::gil_scoped_acquire lock;
    const py::object flights = Method("flights");
    const py::object flight = flights.is_none() ? py::none() : CallPython<py::object>("flights.get", flights.attr("get"), aircraft_id);
    if (!Truthy(flight)) return std::nullopt;
    contracts::PredictionPlan plan;
    Read(py::getattr(flight, "prediction_points", py::tuple()), plan.legs);
    const py::object rules = py::getattr(flight, "prediction_policy", py::dict());
    PilotPolicy read = PilotPolicyOf(rules);
    read.climb_rate_given = rules.contains("climb_rate_mps");
    read.hold_speed_given = rules.contains("hold_speed_mps");
    const auto policy = std::make_shared<const PilotPolicy>(std::move(read));
    plan.max_speed_mps = policy->max_speed_mps;
    plan.policy = policy;
    return plan;
  }

 private:
  // One of its methods, None when it has none.
  [[nodiscard]] py::object Method(const char* name) const { return py::getattr(pilots_, name, py::none()); }
  // What the flight models of the pilots can do, as far as they tell.
  [[nodiscard]] bool LibraryCan(const char* what, bool otherwise) const {
    return Truthy(py::getattr(Method("library"), what, py::bool_(otherwise)));
  }
  [[nodiscard]] std::size_t Workers() const {
    const py::object workers = Method("workers");
    return Truthy(workers) ? static_cast<std::size_t>(std::max<std::int64_t>(1, py::int_(workers).cast<std::int64_t>())) : 1;
  }
  [[nodiscard]] py::list SubmitMany(std::span<const contracts::StepRequest> steps) const {
    py::list asked;
    for (const contracts::StepRequest& step : steps) asked.append(py::make_tuple(step.aircraft_id, step.seconds, step.hold));
    return CallPython<py::object>("submit_many", pilots_.attr("submit_many"), asked);
  }
  [[nodiscard]] static contracts::StepAnswer ResultOf(const py::object& later) {
    try {
      return SampleIn(CallPython<py::object>("result", later.attr("result")));
    } catch (const std::exception& error) {
      return ProblemOf(error);
    }
  }
  [[nodiscard]] std::optional<double> Estimate(const char* how, const contracts::EntryRequest& request) const {
    const py::gil_scoped_acquire lock;
    const auto seconds = CallPython<py::object>(how, pilots_.attr(how), Shown(request.route), request.heading_deg);
    return seconds.is_none() ? std::nullopt : std::optional(Real(seconds));
  }

  py::handle pilots_;
  mutable std::string mode_;
  std::vector<contracts::StepRequest> waiting_;  // for `submit_many`
  std::vector<py::object> under_way_;            // answers of `submit` that nobody has asked for
};

}  // namespace

std::shared_ptr<contracts::PilotSeat> PilotSeatOf(py::handle given) {
  return Truthy(given) ? SeatOf<contracts::PilotSeat, PythonPilots>(given) : nullptr;
}

}  // namespace aerodt::communication::python
