// A C++ caller of the traffic manager (PSU), for tests/foundation/test_psu_seat.py: everything goes through the seat and
// without the interpreter lock, as the day engine will call it.
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "aerodt/engine/simulation/psu_seat.hpp"

namespace {

using namespace aerodt::communication::python;
using namespace aerodt::engine::simulation;

struct PsuCaller final : HoldsPython {
  explicit PsuCaller(const py::object& given) { slot.Set(given, given.cast<std::shared_ptr<PsuSeat>>()); }
  int VisitPython(visitproc visit, void* arg) const override { return slot.VisitPython(visit, arg); }
  void ReleasePython() override { slot.ReleasePython(); }

  template <typename Ask>
  auto Without(const Ask& ask) {
    const std::shared_ptr<PsuSeat> seat = slot.Face();
    const py::gil_scoped_release unlocked;
    return ask(*seat);
  }
  SeatSlot<PsuSeat> slot;
};

using Candidate = std::tuple<std::string, std::string, std::string, std::string, double, double, std::int64_t, double, bool>;
using Arrival = std::tuple<std::string, std::string, std::string, double>;

// (which, departure wait, entry wait, arrival wait, touchdown). `blocked` are the candidates with something in the way, `waits`
// how long each waits for its place in the arrival stream.
[[nodiscard]] std::tuple<std::size_t, double, double, double, double> SelectDeparturePlan(
    PsuCaller& self, const std::vector<Candidate>& given, double now_s, const std::vector<Arrival>& arrivals,
    const std::set<std::size_t>& blocked, const std::vector<double>& waits) {
  std::vector<PlanCandidate> candidates;
  for (const auto& [origin, departure_fato, destination, arrival_fato, taxi_s, to_touchdown_s, rank, clear_m, ground] : given) {
    candidates.push_back({.departure = {origin, departure_fato},
                          .arrival = {destination, arrival_fato},
                          .taxi_s = taxi_s,
                          .to_touchdown_s = to_touchdown_s,
                          .ground_route_id = "R" + std::to_string(candidates.size()),
                          .ground_route_rank = rank,
                          .clear_distance_m = clear_m,
                          .ground_blocked = ground});
  }
  std::vector<ArrivalEta> others;
  for (const auto& [flight_id, vertiport, fato, eta_s] : arrivals) others.push_back({flight_id, {vertiport, fato}, eta_s});
  const PlanChoice choice = self.Without([&](PsuSeat& psu) {
    PsuSeat::EntryWait entry_wait;
    if (!waits.empty()) entry_wait = [&](std::size_t place, double) { return waits.at(place); };
    return psu.SelectDeparturePlan(candidates, now_s, others, [&](std::size_t place) { return blocked.count(place) != 0; },
                                   entry_wait);
  });
  return {choice.candidate, choice.departure_wait_s, choice.entry_wait_s, choice.arrival_wait_s, choice.forecast_touchdown_s};
}

// (horizontal, vertical gap, stage of the one, stage of the other); None is a route without a terminal part.
using Overlap = std::optional<std::tuple<double, double, std::string, std::string>>;
[[nodiscard]] TerminalConflict ConflictOf(const Overlap& given) {
  if (!given) return {.geometry_missing = true};
  const auto& [horizontal_m, vertical_gap_m, first, second] = *given;
  return {.horizontal_m = horizontal_m,
          .vertical_gap_m = vertical_gap_m,
          .first_stage = aerodt::models::StageOf(first),
          .second_stage = aerodt::models::StageOf(second)};
}

using Claim = std::tuple<Overlap, std::string, std::string, std::string, std::optional<std::string>>;  // whose, which, where
// (fits, the window is too short, departure clear, arrival guard)
using Window = std::tuple<bool, bool, std::optional<double>, std::optional<double>>;
using Crossing = std::tuple<std::shared_ptr<Clearance>, Overlap, bool, bool, double, std::optional<std::string>, bool, bool,
                            std::optional<Window>>;

// The rows of the event log about what is in the way of K1, which wants to leave from F1 of VP001.
[[nodiscard]] py::list DepartureBlockers(PsuCaller& self, double now_s, const std::vector<Claim>& claims,
                                         const std::vector<std::tuple<std::string, std::string, std::string>>& occupied,
                                         const std::vector<std::string>& adjacent, const std::vector<Crossing>& crossings,
                                         bool distinct_fatos_separated, double taxi_s, double climb_s) {
  std::vector<TerminalBlocker> terminal;
  for (const auto& [overlap, flight_id, operation, vertiport, fato] : claims) {
    terminal.push_back({ConflictOf(overlap), {flight_id, PadOperationOf(operation), vertiport, fato}});
  }
  std::vector<HeldResource> occupants;
  for (const auto& [vertiport, fato, holder] : occupied) occupants.push_back({vertiport, fato, holder});
  std::vector<ArrivalConflict> arrivals;
  for (const auto& [permit, overlap, airborne, failed, hold_seconds, bay, return_clear, yields, window] : crossings) {
    ArrivalConflict& arrival = arrivals.emplace_back();
    arrival.permit = permit.get();
    arrival.overlap = ConflictOf(overlap);
    arrival.airborne = airborne;
    arrival.failed = failed;
    arrival.hold_seconds = hold_seconds;
    if (bay) arrival.bay = BayStateOf(*bay);
    arrival.return_clear = return_clear;
    arrival.told_to_yield = yields;
    if (!window) continue;
    const auto& [fits, too_short, departure_clear_s, arrival_guard_s] = *window;
    arrival.window = {fits, too_short ? BlockerReason::kArrivalWindowTooShort : BlockerReason::kDepartureWindowUnproven,
                      departure_clear_s, arrival_guard_s};
  }
  const DepartureSituation situation{.flight_id = "K1",
                                     .pad = {"VP001", "F1"},
                                     .now_s = now_s,
                                     .terminal_conflicts = terminal,
                                     .pad_occupants = occupants,
                                     .adjacent_fatos = adjacent,
                                     .arrival_conflicts = arrivals,
                                     .distinct_fatos_separated = distinct_fatos_separated,
                                     .taxi_s = taxi_s,
                                     .climb_s = climb_s};
  py::list rows;
  for (const PermitBlocker& blocker : self.Without([&](PsuSeat& psu) { return psu.DepartureBlockers(situation); })) {
    rows.append(FromJson(blocker.ToRecord()));
  }
  return rows;
}

}  // namespace

AERODT_PYTHON_BINDING(psu_seat_checks, "psu_sequencing") {
  py::class_<PsuCaller, std::shared_ptr<PsuCaller>>(module, "PsuCaller", CollectsCycles<PsuCaller>())
      .def(py::init<const py::object&>())
      .def("request_arrival",
           [](PsuCaller& self, const std::string& flight_id, const std::string& vertiport, const std::string& fato,
              const std::optional<std::string>& stand, double earliest_s, double now_s) {
             const ArrivalRequest request{flight_id, {vertiport, fato}, stand, earliest_s, now_s, std::nullopt, false};
             return self.Without([&](PsuSeat& psu) { return psu.RequestArrival(request); });
           })
      .def("request_departure",
           [](PsuCaller& self, const std::string& flight_id, const std::string& vertiport, const std::string& fato,
              double earliest_s, double now_s) {
             return self.Without(
                 [&](PsuSeat& psu) { return psu.RequestDeparture({flight_id, {vertiport, fato}, earliest_s, now_s}); });
           })
      .def("clearance",
           [](PsuCaller& self, const std::string& flight_id, const std::string& kind) {
             return self.Without([&](PsuSeat& psu) { return psu.FindClearance(flight_id, PadOperationOf(kind)); });
           })
      .def("refresh_arrivals",
           [](PsuCaller& self, const std::unordered_map<std::string, std::pair<double, double>>& given, double now_s,
              double buffer_s) {
             ArrivalObservations seen;
             for (const auto& [flight_id, times] : given) {
               seen[flight_id].eta_s = times.first;
               seen[flight_id].remaining_s = times.second;
               seen[flight_id].hold_soc_pct_per_s = 0.05;
             }
             self.Without([&](PsuSeat& psu) { psu.RefreshArrivals(seen, now_s, buffer_s); });
           })
      .def("select_departure_plan", &SelectDeparturePlan)
      .def("departure_blockers", &DepartureBlockers, py::arg("now_s"), py::arg("claims"), py::arg("occupied"),
           py::arg("adjacent"), py::arg("crossings"), py::arg("distinct_fatos_separated"), py::arg("taxi_s") = 0.0,
           py::arg("climb_s") = 0.0)
      .def_static("record_of", [](const Clearance& permit) { return FromJson(permit.ToRecord()); })
      .def("take_stand",
           [](PsuCaller& self, const std::string& vertiport, const std::string& stand, const std::string& who) {
             self.Without([&](PsuSeat& psu) { psu.TakeStand(vertiport, stand, who); });
           })
      .def("leave_stand",
           [](PsuCaller& self, const std::string& vertiport, const std::string& stand, const std::optional<std::string>& who) {
             self.Without([&](PsuSeat& psu) { psu.LeaveStand(vertiport, stand, who); });
           })
      .def("occupant",
           [](PsuCaller& self, const std::string& vertiport, const std::string& stand) {
             return self.Without([&](PsuSeat& psu) { return psu.Stands().Occupant(vertiport, stand); });
           })
      .def("fato_usable",
           [](PsuCaller& self, const std::string& vertiport, const std::string& fato) {
             return self.Without([&](PsuSeat& psu) { return psu.FatoUsable({vertiport, fato}, std::nullopt, std::nullopt); });
           })
      .def("bays", [](PsuCaller& self) { return self.Without([](PsuSeat& psu) { return psu.Waiting().reservations->Size(); }); });
}
