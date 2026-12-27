// The traffic manager (PSU) for Python. engine/simulation/psu_sequencing.py has the methods with their names and defaults and
// passes them on in this order. What the engine hands over are rows, dicts that are read where they are.
#include "aerodt/engine/simulation/psu_sequencing.hpp"

#include <algorithm>
#include <cstdint>
#include <memory>
#include <numeric>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/communication/python/vertiport_seats.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using namespace aerodt::communication::python;
using namespace aerodt::engine::simulation;
using aerodt::foundation::numeric::RoundToDigits;
using contracts::ArrivalObservation;
using contracts::ResourceType;

[[nodiscard]] std::string Name(const py::handle& value) { return std::string(Text(value)); }
[[nodiscard]] bool IsText(const py::handle& value, std::string_view text) {
  return value && PyUnicode_Check(value.ptr()) && Text(value) == text;
}
// Of anything that can be walked through: a list, a tuple, a set.
[[nodiscard]] std::vector<std::string> NamesOf(const py::handle& given) {
  const Items items(given);
  std::vector<std::string> names;
  names.reserve(items.Size());
  for (std::size_t index = 0; index < items.Size(); ++index) {
    const py::handle name = items[index];
    names.push_back(PyUnicode_Check(name.ptr()) ? Name(name) : Name(py::str(name)));
  }
  return names;
}
// `dict(row)`, or an empty one.
[[nodiscard]] py::dict CopyOf(const py::object& row) {
  py::dict copy;
  if (Truthy(row)) copy.attr("update")(row);
  return copy;
}

// The other way round, for a function that stands in for `refresh_arrivals`.
[[nodiscard]] py::dict RowOf(const ArrivalObservation& seen) {
  py::dict row;
  const auto put = [&row](const char* name, const auto& value) {
    if (value) row[name] = *value;
  };
  row["eta_s"] = seen.eta_s;
  row["remaining_s"] = seen.remaining_s;
  row["approach_ready"] = seen.approach_ready.value_or(true);
  row["approach_wait_reason"] = seen.approach_wait_reason;
  row["holding"] = seen.holding;
  row["manual"] = seen.manual;
  put("pad_available_s", seen.pad_available_s);
  put("gate_cost_pct", seen.gate_cost_pct);
  put("unimpeded_duration_s", seen.unimpeded_duration_s);
  put("final_descent_s", seen.final_descent_s);
  put("pad_vacate_s", seen.pad_vacate_s);
  put("unimpeded_touchdown_soc_pct", seen.unimpeded_touchdown_soc_pct);
  put("hold_soc_pct_per_s", seen.hold_soc_pct_per_s);
  put("reserve_soc_pct", seen.reserve_soc_pct);
  put("critical_soc_pct", seen.critical_soc_pct);
  return row;
}

// ---- ways of a departure: (flight, route), and what is known about the ground route ---------------------------------------

struct Way {
  explicit Way(const Items& given)
      : flight(py::reinterpret_borrow<py::object>(given[0])), route(py::reinterpret_borrow<py::object>(given[1])) {
    static const Key kGround("_departure_ground_route");
    const py::object known = FieldIf(flight, kGround);
    if (Truthy(known)) ground = known;
  }
  [[nodiscard]] py::object Ground(const char* name) const { return ground.attr("get")(name); }

  py::object flight;
  py::object route;
  py::dict ground;
  py::object blockers;  // what stood in the way, as the engine told it
  py::object waited;    // for its place in the arrival stream, as the engine told it
};

[[nodiscard]] PlanCandidate CandidateOf(const Way& way) {
  static const Key kOrigin("origin"), kDepartureFato("departure_fato");
  static const Key kDestination("destination"), kArrivalFato("arrival_fato");
  static const Key kPhases("phases"), kStage("stage"), kDuration("duration_s"), kToTouchdown("remaining_to_touchdown");
  static const Key kRouteId("route_id"), kRank("rank"), kClearDistance("clear_distance_m"), kBlockedBy("blocked_by");
  PlanCandidate candidate;
  candidate.departure = {Name(Field(way.flight, kOrigin)), Name(Field(way.flight, kDepartureFato))};
  candidate.arrival = {Name(Field(way.flight, kDestination)), Name(Field(way.flight, kArrivalFato))};
  const py::object first = Attribute(way.route, kPhases)[py::int_(0)];
  if (IsText(Attribute(first, kStage), "gate_out")) candidate.taxi_s = Real(Attribute(first, kDuration));
  candidate.to_touchdown_s = Real(Attribute(way.route, kToTouchdown)(0, 0));
  if (const py::object name = FieldIf(way.ground, kRouteId)) candidate.ground_route_id = Name(name);
  if (const py::object rank = FieldIf(way.ground, kRank); Truthy(rank)) candidate.ground_route_rank = rank.cast<std::int64_t>();
  if (const py::object clear = FieldIf(way.ground, kClearDistance)) candidate.clear_distance_m = Real(clear);
  candidate.ground_blocked = Truthy(FieldIf(way.ground, kBlockedBy));
  return candidate;
}

// The other way round, for a function that stands in for `select_departure_plan`.
[[nodiscard]] py::tuple WayOf(const PlanCandidate& candidate) {
  const py::object plain = py::module_::import("types").attr("SimpleNamespace");
  py::dict ground, flight;
  ground["route_id"] = candidate.ground_route_id;
  ground["rank"] = candidate.ground_route_rank;
  ground["clear_distance_m"] = candidate.clear_distance_m;
  ground["blocked_by"] = candidate.ground_blocked ? py::make_tuple(py::str("")) : py::tuple();
  flight["origin"] = candidate.departure.vertiport;
  flight["departure_fato"] = candidate.departure.fato;
  flight["destination"] = candidate.arrival.vertiport;
  flight["arrival_fato"] = candidate.arrival.fato;
  flight["_departure_ground_route"] = ground;
  const py::object taxi = plain(py::arg("stage") = "gate_out", py::arg("duration_s") = candidate.taxi_s);
  const py::cpp_function remaining([to_touchdown_s = candidate.to_touchdown_s](int, double) { return to_touchdown_s; });
  return py::make_tuple(
      flight, plain(py::arg("phases") = py::make_tuple(taxi), py::arg("remaining_to_touchdown") = remaining));
}

[[nodiscard]] std::vector<ArrivalEta> ArrivalsOf(const py::handle& rows) {
  static const Key kFlight("flight_id"), kVertiport("vertiport"), kFato("fato"), kEta("eta_s");
  std::vector<ArrivalEta> arrivals;
  for (const py::handle row : rows) {
    PadKey pad{Name(Field(row, kVertiport)), Name(Field(row, kFato))};
    arrivals.push_back({Name(Field(row, kFlight)), std::move(pad), Real(Field(row, kEta))});
  }
  return arrivals;
}

// A wait of the event log: a tenth of a second is enough, and none at all is the whole number 0.
[[nodiscard]] py::object Waited(double seconds) {
  if (!(seconds > 0.0)) return py::int_(0);
  return py::float_(RoundToDigits(seconds, 1));
}

// ---- the operators --------------------------------------------------------------------------------------------------------

// The vertiport operators that Python attached: the C++ operators themselves, or an adapter when somebody put a function in the
// place of one of their methods. That may happen between any two requests of Python, so each of them looks again. A day that
// flies without the lock of Python has looked before it gave the lock back, and nobody changes the operators under it: every
// stand it reserves asks here, and waiting for the lock each time would tie the day to whatever else Python computes.
class AttachedOperators final : public contracts::VertiportOperatorSeat, public HoldsPython {
 public:
  explicit AttachedOperators(py::object given) : given_(std::move(given)) {}
  AttachedOperators(const AttachedOperators&) = delete;
  AttachedOperators& operator=(const AttachedOperators&) = delete;
  ~AttachedOperators() override {
    const py::gil_scoped_acquire lock;
    seat_ = nullptr;
    given_ = py::object();
  }

  // Under the lock of Python.
  void LookAgain() const { seat_ = VertiportOperatorSeatOf(given_); }
  [[nodiscard]] bool IsPython() const override { return !seat_ || seat_->IsPython(); }

  [[nodiscard]] contracts::VertiportOperatorAbilities Abilities() const override { return Seat()->Abilities(); }
  void ResetObservations(double now_s) override { Seat()->ResetObservations(now_s); }
  void Heartbeat(double now_s) override { Seat()->Heartbeat(now_s); }
  void ObserveOccupancy(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                        const std::optional<std::string>& occupant_id, std::optional<double> now_s) override {
    Seat()->ObserveOccupancy(vertiport_id, type, resource_id, occupant_id, now_s);
  }
  [[nodiscard]] contracts::ArrivalGateChoice RecommendArrivalGate(const std::string& vertiport_id,
                                                                  std::span<const contracts::ArrivalGateOffer> offers,
                                                                  bool needs_charge, bool wants_charge,
                                                                  int reserve_arrivals) override {
    return Seat()->RecommendArrivalGate(vertiport_id, offers, needs_charge, wants_charge, reserve_arrivals);
  }
  void Subscribe(std::shared_ptr<contracts::VertiportReportListener> listener) override {
    Seat()->Subscribe(std::move(listener));
  }
  void PublishAll(double now_s) override { Seat()->PublishAll(now_s); }
  void Reserve(const std::string& vertiport_id, ResourceType type, const std::string& resource_id, const std::string& flight_id,
               const std::optional<std::string>& expected_occupant, std::optional<std::int64_t> expected_revision,
               std::optional<double> now_s) override {
    Seat()->Reserve(vertiport_id, type, resource_id, flight_id, expected_occupant, expected_revision, now_s);
  }
  void ReleaseReservation(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                          const std::optional<std::string>& flight_id, std::optional<double> now_s) override {
    Seat()->ReleaseReservation(vertiport_id, type, resource_id, flight_id, now_s);
  }
  void OccupyReserved(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                      const std::string& flight_id, const std::string& occupant_id,
                      std::optional<std::int64_t> expected_revision, std::optional<double> now_s) override {
    Seat()->OccupyReserved(vertiport_id, type, resource_id, flight_id, occupant_id, expected_revision, now_s);
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(given_.ptr());
    return 0;
  }
  void ReleasePython() override {
    seat_ = nullptr;
    given_ = py::none();
  }

 private:
  [[nodiscard]] std::shared_ptr<contracts::VertiportOperatorSeat> Seat() const {
    if (!PyGILState_Check() && !IsPython()) return seat_;
    const py::gil_scoped_acquire lock;
    LookAgain();
    if (seat_) return seat_;
    throw std::runtime_error("the vertiport operators are gone");
  }

  py::object given_;
  mutable std::shared_ptr<contracts::VertiportOperatorSeat> seat_;  // as it was when somebody looked last
};

// ---- the sequencer --------------------------------------------------------------------------------------------------------

// The sequencer that Python makes. C++ calls the function that Python put in the place of one of three methods.
class ReplaceablePsuSequencer final : public PsuSequencer, public HoldsPython {
 public:
  enum Method { kLeaveStand, kRefreshArrivals, kSelectDeparturePlan };

  // `stands` tells the stands of a vertiport, best first; None when nobody knows them.
  ReplaceablePsuSequencer(py::object stands, double now_s, std::shared_ptr<Tuning> tuning)
      : PsuSequencer(stands.is_none() ? StandsOf() : [this](const std::string& vertiport) { return AskStands(vertiport); },
                     std::move(tuning), now_s),
        stands_question_(std::move(stands)) {}

  [[nodiscard]] bool IsPython() const override {
    return methods.Any() || (operators_ && operators_->IsPython()) || (stands_question_ && !stands_question_.is_none());
  }
  void LookAtSeats() override {
    if (operators_) operators_->LookAgain();
  }
  void AttachVertiports(std::shared_ptr<contracts::VertiportOperatorSeat> operators, double now_s) override {
    operators_.reset();
    PsuSequencer::AttachVertiports(std::move(operators), now_s);
  }
  void AttachPython(py::object operators, double now_s) {
    auto attached = std::make_shared<AttachedOperators>(std::move(operators));
    PsuSequencer::AttachVertiports(attached, now_s);
    operators_ = std::move(attached);
  }

  void LeaveStand(const std::string& vertiport, const std::string& stand,
                  const std::optional<std::string>& aircraft_id) override {
    const auto native = [&] { PsuSequencer::LeaveStand(vertiport, stand, aircraft_id); };
    methods.Call<void>(kLeaveStand, *this, native, vertiport, stand, aircraft_id);
  }
  void RefreshArrivals(const ArrivalObservations& observations, double now_s, double buffer_s) override {
    const auto native = [&] { PsuSequencer::RefreshArrivals(observations, now_s, buffer_s); };
    if (!methods.Any()) return native();
    const py::gil_scoped_acquire lock;
    py::dict rows;
    for (const auto& [flight_id, seen] : observations) rows[py::str(flight_id)] = RowOf(seen);
    methods.Call<void>(kRefreshArrivals, *this, native, rows, now_s, py::arg("buffer_s") = buffer_s);
  }
  [[nodiscard]] PlanChoice SelectDeparturePlan(std::span<const PlanCandidate> candidates, double now_s,
                                               std::span<const ArrivalEta> arrivals, const IsBlocked& is_blocked,
                                               const EntryWait& entry_wait) override {
    if (methods.Any()) {
      const py::gil_scoped_acquire lock;
      if (const auto choice = AskForPlan(candidates, now_s, arrivals, is_blocked, entry_wait)) return *choice;
    }
    return PsuSequencer::SelectDeparturePlan(candidates, now_s, arrivals, is_blocked, entry_wait);
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(stands_question_.ptr());
    if (operators_) {
      if (const int answer = operators_->VisitPython(visit, arg)) return answer;
    }
    return methods.VisitPython(visit, arg);
  }
  void ReleasePython() override {
    stands_question_ = py::none();
    if (operators_) operators_->ReleasePython();
    methods.ReleasePython();
  }

  Replacements methods{"leave_stand", "refresh_arrivals", "select_departure_plan"};

 private:
  [[nodiscard]] std::vector<std::string> AskStands(const std::string& vertiport) const {
    using Stands = std::optional<std::vector<std::string>>;
    return CallPython<Stands>("stands", stands_question_, vertiport).value_or(std::vector<std::string>());
  }

  // Nothing when nobody has replaced the method. The function in its place gets rows, as the method of the Python class does.
  [[nodiscard]] std::optional<PlanChoice> AskForPlan(std::span<const PlanCandidate> candidates, double now_s,
                                                     std::span<const ArrivalEta> arrivals, const IsBlocked& is_blocked,
                                                     const EntryWait& entry_wait) const {
    py::list ways, others;
    for (const PlanCandidate& candidate : candidates) ways.append(WayOf(candidate));
    for (const auto& [flight_id, pad, eta_s] : arrivals) {
      others.append(py::dict(py::arg("flight_id") = flight_id, py::arg("vertiport") = pad.vertiport, py::arg("fato") = pad.fato,
                             py::arg("eta_s") = eta_s));
    }
    const auto place_of = [ways](const py::object& flight) {
      for (std::size_t place = 0; place < ways.size(); ++place) {
        if (py::object(ways[place].cast<py::tuple>()[0]).is(flight)) return place;
      }
      throw std::invalid_argument("the flight is none of those that can be chosen");
    };
    const py::cpp_function observe([&](const py::object& flight, const py::object&) {
      return is_blocked && is_blocked(place_of(flight));
    });
    py::object wait = py::none();
    if (entry_wait) {
      wait = py::cpp_function([&](const py::object& flight, const py::object&, double leave_s) {
        return entry_wait(place_of(flight), leave_s);
      });
    }
    const auto nobody = [] { return py::object(py::none()); };
    const auto answer = methods.Call<py::object>(kSelectDeparturePlan, *this, nobody, ways, now_s, others, observe,
                                                 py::arg("entry_wait") = wait);
    if (answer.is_none()) return std::nullopt;
    const auto [flight, route, assessment] = answer.cast<std::tuple<py::object, py::object, py::dict>>();
    const auto seconds = [&assessment](const char* name) { return assessment[name].cast<double>(); };
    return PlanChoice{place_of(flight), seconds("departure_wait_s"), seconds("entry_wait_s"), seconds("arrival_wait_s"),
                      seconds("forecast_touchdown_s")};
  }

  py::object stands_question_;
  std::shared_ptr<AttachedOperators> operators_;  // null when they are none of Python's
};
using Sequencer = ReplaceablePsuSequencer;

// ---- departures -----------------------------------------------------------------------------------------------------------

// What the engine has seen of an arrival whose path crosses. `permit` is made for this question alone: it holds what the rule
// looks at, and in the place of the flight that of the row, so that the answer says which row it is about.
[[nodiscard]] ArrivalConflict ConflictOf(const py::handle& row, std::size_t place, Clearance& permit) {
  static const Key kWindow("departure_window"), kFits("fits"), kAirborne("airborne"), kFailed("failed"), kStand("stand");
  static const Key kState("clearance_state"), kReleased("clearance_released_s"), kApproach("approach_s");
  static const Key kStarted("approach_started_s"), kHold("hold_seconds"), kAssignment("assignment"), kBayState("state");
  static const Key kReturnClear("queue_return_clear"), kAction("instruction_action"), kVertiport("vertiport"), kFato("fato");
  permit.flight_id = std::to_string(place);
  ArrivalConflict conflict;
  conflict.permit = &permit;
  if (const py::object window = FieldIf(row, kWindow)) {
    conflict.window.emplace().fits = Truthy(FieldIf(window, kFits));
    return conflict;
  }
  if (IsText(FieldIf(row, kState), NameOf(PermitState::kRefused))) permit.state = PermitState::kRefused;
  if (FieldIf(row, kReleased)) permit.released_s.emplace();
  if (FieldIf(row, kStand)) permit.stand.emplace();
  if (const py::object approach = FieldIf(row, kApproach)) permit.approach_s = Real(approach);
  if (FieldIf(row, kStarted)) permit.approach_started_s.emplace();
  if (const py::object vertiport = FieldIf(row, kVertiport)) permit.vertiport = Name(vertiport);
  if (const py::object fato = FieldIf(row, kFato)) permit.fato = Name(fato);
  conflict.airborne = Truthy(FieldIf(row, kAirborne));
  conflict.failed = Truthy(FieldIf(row, kFailed));
  if (const py::object hold = FieldIf(row, kHold)) conflict.hold_seconds = Real(hold);
  if (const py::object bay = FieldIf(row, kAssignment); Truthy(bay)) {
    conflict.bay = IsText(FieldIf(bay, kBayState), NameOf(BayState::kHolding)) ? BayState::kHolding : BayState::kAssigned;
  }
  conflict.return_clear = Truthy(FieldIf(row, kReturnClear));
  const py::object action = FieldIf(row, kAction);
  conflict.told_to_yield = IsText(action, "yield") || IsText(action, "wait_clear");
  return conflict;
}

// The row about an arrival that is in the way: the overlap the engine has measured, and why it matters.
[[nodiscard]] py::dict BlockerRow(const PermitBlocker& blocker, const py::handle& observed) {
  static const Key kFlight("flight_id"), kOverlap("overlap"), kWindow("departure_window"), kReason("reason");
  py::dict row = CopyOf(FieldIf(observed, kOverlap));
  row["flight_id"] = Field(observed, kFlight);
  const auto copy = [&row](const py::object& from, std::initializer_list<const char*> names) {
    for (const char* const name : names) row[name] = from.attr("get")(name);
  };
  if (blocker.reason == BlockerReason::kWaitingArrivalPriority) {
    row["reason"] = NameOf(blocker.reason);
    copy(py::reinterpret_borrow<py::object>(observed), {"vertiport", "fato"});
  } else {
    const py::object window = Field(observed, kWindow);
    row["reason"] = Field(window, kReason);
    copy(window, {"departure_clear_s", "arrival_guard_s"});
  }
  return row;
}

// Whether a blocker comes from a row of `arrival_conflicts`, which has more to say about it. Its `flight_id` is the place of
// that row.
[[nodiscard]] bool IsAboutPath(BlockerReason reason) {
  return reason == BlockerReason::kArrivalWindowTooShort || reason == BlockerReason::kDepartureWindowUnproven ||
         reason == BlockerReason::kWaitingArrivalPriority;
}

[[nodiscard]] py::list DepartureBlockers(const Sequencer& self, const std::string& flight_id, const std::string& origin,
                                         const std::string& fato, double now_s, const py::object& terminal_conflicts,
                                         const py::object& pad_occupants, const py::object& adjacent_fatos,
                                         const py::object& arrival_conflicts, bool predictive_arrivals, bool terminal_enabled,
                                         bool distinct_fatos_separated, double taxi_s, double climb_s) {
  py::list rows;  // what the engine says about the paths at the pads comes first and stays as it is
  for (const py::handle claim : terminal_conflicts) rows.append(CopyOf(py::reinterpret_borrow<py::object>(claim)));

  std::vector<HeldResource> occupants;
  for (const py::handle item : pad_occupants) {
    const Items occupied(item), place(occupied[0]);
    if (Text(place[0]) == origin) occupants.push_back({origin, Name(place[1]), Name(occupied[1])});
  }
  const std::vector<std::string> adjacent = NamesOf(adjacent_fatos);
  const Items observed(arrival_conflicts);
  std::vector<Clearance> permits(observed.Size());
  std::vector<ArrivalConflict> conflicts;
  for (std::size_t place = 0; place < permits.size(); ++place) {
    conflicts.push_back(ConflictOf(observed[place], place, permits[place]));
  }
  for (const PermitBlocker& blocker : self.DepartureBlockers({.flight_id = flight_id,
                                                              .pad = {origin, fato},
                                                              .now_s = now_s,
                                                              .terminal_conflicts = {},
                                                              .pad_occupants = occupants,
                                                              .adjacent_fatos = adjacent,
                                                              .arrival_conflicts = conflicts,
                                                              .predictive_arrivals = predictive_arrivals,
                                                              .terminal_enabled = terminal_enabled,
                                                              .distinct_fatos_separated = distinct_fatos_separated,
                                                              .taxi_s = taxi_s,
                                                              .climb_s = climb_s})) {
    if (IsAboutPath(blocker.reason)) {
      rows.append(BlockerRow(blocker, observed[std::stoul(blocker.flight_id)]));
    } else {
      rows.append(FromJson(blocker.ToRecord()));
    }
  }
  return rows;
}

// Five reasons decide what the answer says; whatever else a row gives counts like a pad in use.
[[nodiscard]] std::vector<PermitBlocker> BlockersOf(const py::handle& rows) {
  static const Key kReason("reason");
  std::vector<PermitBlocker> blockers;
  for (const py::handle row : rows) {
    PermitBlocker& blocker = blockers.emplace_back();
    const py::object reason = FieldIf(row, kReason);
    for (const BlockerReason known :
         {BlockerReason::kFatoUnavailable, BlockerReason::kArrivalWindowTooShort, BlockerReason::kDepartureWindowUnproven,
          BlockerReason::kWaitingArrivalPriority, BlockerReason::kArrivalOnApproach}) {
      if (IsText(reason, NameOf(known))) blocker.reason = known;
    }
  }
  return blockers;
}

// (flight, route, assessment): the objects of the chosen way themselves, and what the event log says about it.
[[nodiscard]] py::tuple SelectDeparturePlan(Sequencer& self, const py::object& available, double now_s,
                                            const py::object& arrival_forecasts, const py::object& observe_blockers,
                                            const py::object& entry_wait) {
  std::vector<Way> ways;
  std::vector<PlanCandidate> candidates;
  for (const py::handle given : available) candidates.push_back(CandidateOf(ways.emplace_back(Items(given))));
  PsuSeat::EntryWait wait;
  if (Truthy(entry_wait)) {
    wait = [&](std::size_t place, double leave_s) {
      Way& way = ways[place];
      way.waited = entry_wait(way.flight, way.route, leave_s);
      return Real(way.waited);
    };
  }
  const auto is_blocked = [&](std::size_t place) {
    Way& way = ways[place];
    way.blockers = observe_blockers(way.flight, way.route);
    return Truthy(way.blockers);
  };
  const PlanChoice choice =
      self.PsuSequencer::SelectDeparturePlan(candidates, now_s, ArrivalsOf(arrival_forecasts), is_blocked, wait);
  const Way& way = ways[choice.candidate];
  const bool whole_seconds = way.waited && PyLong_Check(way.waited.ptr()) && choice.entry_wait_s > 0.0;
  py::dict assessment;
  assessment["departure_wait_s"] = Waited(choice.departure_wait_s);
  assessment["entry_wait_s"] = whole_seconds ? way.waited : Waited(choice.entry_wait_s);
  assessment["arrival_wait_s"] = Waited(choice.arrival_wait_s);
  assessment["forecast_touchdown_s"] = RoundToDigits(choice.forecast_touchdown_s, 1);
  assessment["blockers"] = way.blockers;
  assessment["ground_route_id"] = way.Ground("route_id");
  assessment["ground_route_rank"] = way.Ground("rank");
  assessment["ground_route_distance_m"] = way.Ground("distance_m");
  assessment["ground_route_clear_distance_m"] = way.Ground("clear_distance_m");
  const py::object blocked_by = way.Ground("blocked_by");
  assessment["ground_route_blocked_by"] = Truthy(blocked_by) ? py::list(blocked_by) : py::list();
  return py::make_tuple(way.flight, way.route, assessment);
}

// The same dicts in the order in which they are looked at.
[[nodiscard]] py::list BundleOrder(const py::object& candidates) {
  static const Key kFlight("flight_id"), kOffBlock("off_block_s");
  const Items rows(candidates);
  std::vector<BundleCandidate> given(rows.Size());
  std::vector<std::size_t> order(rows.Size());
  for (std::size_t place = 0; place < given.size(); ++place) {
    given[place].flight_id = Name(Field(rows[place], kFlight));
    given[place].off_block_s = Real(Field(rows[place], kOffBlock));
  }
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::ranges::stable_sort(order, [&given](std::size_t a, std::size_t b) { return LeavesBefore(given[a], given[b]); });
  py::list ordered(order.size());
  for (std::size_t place = 0; place < order.size(); ++place) ordered[place] = rows[order[place]];
  return ordered;
}

[[nodiscard]] py::tuple DepartureBundle(const std::string& flight_id, const py::object& candidates, const py::object& capacity,
                                        const py::object& demand) {
  static const Key kFlight("flight_id"), kOrigin("origin"), kDestination("destination"), kOffBlock("off_block_s");
  std::vector<BundleCandidate> ready;
  for (const py::handle row : candidates) {
    ready.push_back({Name(Field(row, kFlight)), Name(Field(row, kOrigin)), Name(Field(row, kDestination)),
                     Real(Field(row, kOffBlock))});
  }
  ParkingBalances parking;
  const py::dict counts(demand);
  for (const auto& [port, limit] : py::dict(capacity)) {
    if (limit.is_none()) continue;
    PyObject* const count = PyDict_GetItemWithError(counts.ptr(), port.ptr());
    parking[Name(port)] = {Real(limit), count ? Real(count) : 0.0};
  }
  return py::tuple(py::cast(FindDepartureBundle(flight_id, ready, parking)));
}

// The members of the decision in their order.
[[nodiscard]] py::tuple ProtectDepartureCapacity(const Sequencer& self, const py::object& takeoff_fatos,
                                                 const py::object& dedicated_takeoff_fatos, const py::object& unavailable_fatos,
                                                 const py::object& currently_blocked_fatos,
                                                 const py::object& candidate_blocked_fatos, const py::object& pending_departures,
                                                 double reserve_ratio, const py::object& enabled,
                                                 std::optional<std::int64_t> simultaneous_departure_capacity,
                                                 const py::object& candidate_already_committed,
                                                 const std::optional<std::string>& arrival_id) {
  const auto takeoff = NamesOf(takeoff_fatos), dedicated = NamesOf(dedicated_takeoff_fatos);
  const auto unavailable = NamesOf(unavailable_fatos), blocked = NamesOf(currently_blocked_fatos);
  const auto candidate = NamesOf(candidate_blocked_fatos), pending = NamesOf(pending_departures);
  const ArrivalCapacityDecision decision =
      self.ProtectDepartureCapacity({.takeoff_fatos = takeoff,
                                     .dedicated_takeoff_fatos = dedicated,
                                     .unavailable_fatos = unavailable,
                                     .currently_blocked_fatos = blocked,
                                     .candidate_blocked_fatos = candidate,
                                     .pending_departures = pending,
                                     .reserve_ratio = reserve_ratio,
                                     .enabled = Truthy(enabled),
                                     .simultaneous_departure_capacity = simultaneous_departure_capacity,
                                     .candidate_already_committed = Truthy(candidate_already_committed),
                                     .arrival_id = arrival_id.value_or("")});
  return py::make_tuple(decision.state, decision.reason, decision.required, decision.available_before, decision.available_after,
                        py::tuple(py::cast(decision.pending_departures)), py::tuple(py::cast(decision.blocked_fatos)));
}

// ---- what tests and the screen look at ------------------------------------------------------------------------------------

// A new table in the place of the old one. A dict is read without its methods: it can be one that refuses to be walked through.
void WritePermits(Sequencer& self, const py::object& given) {
  auto permits = std::make_shared<PsuSequencer::Permits>();
  for (const auto& [key, permit] : py::dict(given)) permits->Set(key.cast<PermitKey>(), permit.cast<Permit>());
  self.UsePermits(std::move(permits));
}

template <typename Map>
[[nodiscard]] py::dict DictOf(const Map& map) {
  py::dict entries;
  for (const auto& [key, value] : map) entries[py::cast(key)] = value;
  return entries;
}

[[nodiscard]] PermitScope ScopeOf(bool active_only, bool unreleased_only) {
  if (active_only) return PermitScope::kActive;
  return unreleased_only ? PermitScope::kUnreleased : PermitScope::kAll;
}

}  // namespace

AERODT_PYTHON_BINDING(psu_sequencing, "pad_timeline", "stand_tables", "psu_permits", "holding_queue", "reserve_priority") {
  module.def("bundle_order", &BundleOrder);
  module.def("departure_bundle", &DepartureBundle);

  BindTable<Clearance, PermitKey>(module, "PermitTable");
  // What an engine in C++ takes: the traffic manager that Python made, whatever its class is there.
  py::class_<PsuSeat, std::shared_ptr<PsuSeat>>(module, "PsuSeat");
  py::class_<Sequencer, PsuSeat, std::shared_ptr<Sequencer>> psu(module, "PsuSequencer", CollectsCycles<Sequencer>());
  psu.def(py::init<py::object, double, std::shared_ptr<Tuning>>())
      .def_property_readonly("tuning", &Sequencer::SharedTuning)
      .def_property_readonly("resource_monitor", &Sequencer::SharedMonitor)
      .def_property_readonly("_stands", &Sequencer::SharedStands)
      .def_property_readonly("reserve_priority", &Sequencer::SharedReserve)
      .def_property("_clearances", &Sequencer::SharedPermits, &WritePermits)
      .def_property_readonly("_unreleased_clearances", [](const Sequencer& self) { return DictOf(self.UnreleasedPermits()); })
      .def_property_readonly("_pads", [](const Sequencer& self) { return DictOf(self.Pads()); })
      .def_property_readonly("_log", &Sequencer::Log)
      .def_property_readonly("_numbers", [](const Sequencer& self) { return self.LandingNumbers(); })

      .def("_use_waiting", &Sequencer::UseWaiting)
      .def("_attach_vertiports", &Sequencer::AttachPython)
      .def("_reset", &Sequencer::Reset)
      .def("_statistics", [](const Sequencer& self) { return self.Statistics().ToRecord(); })
      .def("holds",
           [](const Sequencer& self) {
             py::list rows;
             for (const Permit& permit : self.Holds()) rows.append(py::cast(permit).attr("as_dict")());
             return rows;
           })
      .def("_clearance", [](const Sequencer& self, const std::optional<std::string>& flight_id,
                            PadOperation kind) { return flight_id ? self.FindClearance(*flight_id, kind) : nullptr; })
      .def("_clearances_of",
           [](const Sequencer& self, std::optional<PadOperation> kind, bool active_only, bool unreleased_only) {
             return py::tuple(py::cast(self.Clearances(kind, ScopeOf(active_only, unreleased_only))));
           })
      .def("_mark_used", &Sequencer::MarkUsed)
      .def("_complete", &Sequencer::Complete)
      .def("forget", &Sequencer::Forget, py::arg("flight_id"))

      .def("_departure_blockers", &DepartureBlockers)
      .def("_assess_departure",
           [](const Sequencer& self, const py::object& blockers) {
             const DepartureDecision decision = self.AssessDeparture(BlockersOf(blockers));
             return py::make_tuple(decision.state, decision.reason);
           })
      .def("_authorize_departure",
           [](Sequencer& self, const std::string& flight_id, const std::string& vertiport, const std::string& fato,
              double earliest_s, double now_s, const py::object& blockers, bool committed_arrival) {
             const DepartureDecision decision = self.AuthorizeDeparture({flight_id, {vertiport, fato}, earliest_s, now_s},
                                                                        BlockersOf(blockers), committed_arrival);
             return py::make_tuple(decision.state, decision.reason, decision.clearance);
           })
      .def("_request_departure",
           [](Sequencer& self, const std::string& flight_id, const std::string& vertiport, const std::string& fato,
              double earliest_s,
              double now_s) { return self.RequestDeparture({flight_id, {vertiport, fato}, earliest_s, now_s}); })
      .def("_defer_departure", [](Sequencer& self, const std::string& flight_id,
                                  const py::str& reason) { return self.DeferDeparture(flight_id, reason); })
      .def("_select_departure_plan", &SelectDeparturePlan)
      .def("_protect_departure_capacity", &ProtectDepartureCapacity)

      .def("_request_arrival",
           [](Sequencer& self, const std::string& flight_id, const std::string& vertiport, const std::string& fato,
              const std::optional<std::string>& stand, double earliest_s, double now_s, const py::object& stands,
              bool defer_stand) {
             ArrivalRequest request{flight_id, {vertiport, fato}, stand, earliest_s, now_s, std::nullopt, defer_stand};
             if (!stands.is_none()) request.stands = NamesOf(stands);
             return self.RequestArrival(request);
           })
      .def("_refresh_arrivals",
           [](Sequencer& self, const py::object& observations, double now_s, double buffer_s) {
             const py::dict rows(observations);
             ArrivalObservations seen;
             seen.reserve(rows.size());
             for (const auto& [flight_id, row] : rows) seen.emplace(Name(flight_id), ArrivalObservationOf(row));
             self.PsuSequencer::RefreshArrivals(seen, now_s, buffer_s);
           })
      .def("_reconsider_arrival", &Sequencer::ReconsiderArrival)
      .def("_begin_approach",
           [](Sequencer& self, const std::string& flight_id, double now_s, double headway_s,
              double capacity) {  // a number of the operator's policy, such as 3.0
             return self.BeginApproach(flight_id, now_s, headway_s, static_cast<std::int64_t>(capacity));
           })
      .def("_commit_final_arrival", &Sequencer::CommitFinalArrival, py::arg("flight_id"), py::arg("now_s"),
           py::arg("by_turn") = false)
      .def("_committed_arrival_conflict",
           [](const Sequencer& self, const std::string& vertiport, const py::object& adjacent_fatos, double needed_by_s) {
             return self.CommittedArrivalConflict(vertiport, NamesOf(adjacent_fatos), needed_by_s);
           })
      .def("_committed_arrival_earliest",
           [](const Sequencer& self, const std::string& vertiport, const py::object& adjacent_fatos) -> py::object {
             const auto earliest_s = self.CommittedArrivalEarliest(vertiport, NamesOf(adjacent_fatos));
             if (!earliest_s) return py::none();
             return *earliest_s == *earliest_s ? py::object(py::float_(*earliest_s)) : py::object(py::bool_(false));
           })
      .def("_assign_arrival_stand",
           [](Sequencer& self, const std::string& flight_id, const std::string& stand, const py::str& reason,
              const std::optional<std::string>& expected_departure) {
             return self.AssignArrivalStand(flight_id, stand, reason, expected_departure);
           })
      .def("_reassign_arrival",
           [](Sequencer& self, const std::string& flight_id, const std::string& fato, const std::optional<std::string>& stand,
              double eta_s, double now_s, const py::object& apply_route) {
             const auto apply = [&apply_route] { return Truthy(apply_route()); };
             return self.ReassignArrival(flight_id, fato, stand, eta_s, now_s, apply);
           })
      .def("_release_uncommitted_stand", &Sequencer::ReleaseUncommittedStand)
      .def("_issue_approach_time", &Sequencer::IssueApproachTime)

      .def("_fato_usable", [](const Sequencer& self, const std::string& vertiport, const std::string& fato,
                              const std::optional<std::string>& flight_id,
                              std::optional<double> now_s) { return self.FatoUsable({vertiport, fato}, flight_id, now_s); })
      .def("_fato_occupants",
           [](const Sequencer& self, std::optional<double> now_s) { return HoldersOf(self.FatoOccupants(now_s)); })
      .def("_take_stand", &Sequencer::TakeStand)
      .def("_leave_stand",
           [](Sequencer& self, const std::string& vertiport, const std::string& stand,
              const std::optional<std::string>& aircraft_id) { self.PsuSequencer::LeaveStand(vertiport, stand, aircraft_id); })
      .def("_pad", [](Sequencer& self, const std::string& vertiport, const std::string& fato) {
        const PadKey pad{vertiport, fato};
        self.Pad(pad);
        return self.Pads().At(pad);
      });
  psu.attr("_replaceable_names") = py::set(py::make_tuple("leave_stand", "refresh_arrivals", "select_departure_plan"));
  AddReplaceableMethods(psu, &Sequencer::methods);
}
