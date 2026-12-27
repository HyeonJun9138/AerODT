#pragma once

// The engine behind the Python class ScenarioEngine: the methods in whose place a function of Python may stand, and the seats as
// Python filled them. The methods are those that a test or a study does replace; every other one is an ordinary member of
// ScenarioEngine, and Python refuses a function in its place.
//
// An override hands a function of Python what the Python caller hands over: the same values by position, the others by name,
// nothing for a default he leaves out. Whatever is made for Python (a dict, a text) is made under its lock and only when
// somebody replaced this very method: a day flies without the lock.
//
// The seats and what the day was given lie in slots: Python gets back the very object it put there, and the C++ member beside
// it is what the calculations ask. Setting one of them reads it again.

#include "engine_border.hpp"  // first: the casters have to be known before anything uses them

#include <pybind11/functional.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <atomic>
#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_obstacles.hpp"
#include "aerodt/communication/python/python_pilot_seat.hpp"
#include "aerodt/communication/python/python_terrain.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/communication/python/route_casters.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "aerodt/communication/python/taxi_graph.hpp"
#include "aerodt/communication/python/vertiport_seats.hpp"
#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "psu_casters.hpp"

namespace aerodt::engine::simulation {

namespace py = pybind11;

// An argument that has to be there. pybind11 turns None into an empty pointer, and the engine reads what it is given.
[[nodiscard]] inline py::arg Given(const char* name) { return py::arg(name).none(false); }

[[nodiscard]] inline py::dict DictOf(const DetailRecord& detail) {
  py::dict named;
  for (const auto& [name, value] : detail.Members()) named[py::str(name)] = value;
  return named;
}
[[nodiscard]] inline DetailRecord DetailOf(const py::kwargs& named) { return communication::python::ToJson(named).AsRecord(); }

// Bays that a function of Python gave, walked only as far as somebody looks. As WalkedBays of bindings/holding_queue.cpp, but
// the thread that looks may be without the lock.
class WalkedCandidates final : public BayCandidates {
 public:
  explicit WalkedCandidates(const py::handle& bays) : walk_(py::iter(bays)) {}

  [[nodiscard]] std::optional<BayCandidate> Next() override {
    const py::gil_scoped_acquire lock;
    const auto item = py::reinterpret_steal<py::object>(PyIter_Next(walk_.Get().ptr()));
    if (!item) {
      if (PyErr_Occurred()) throw py::error_already_set();
      return std::nullopt;
    }
    auto [slot, point] = item.cast<std::pair<std::string, Geodetic>>();
    return BayCandidate{std::move(slot), point};
  }

 private:
  communication::python::HeldObject walk_;
};

class ReplaceableEngine final : public ScenarioEngine, public communication::python::HoldsPython {
 public:
  using ScenarioEngine::ScenarioEngine;

  enum Method : std::size_t {
    kClose,
    kLayout,
    kGroundHeightAt,
    kStandPlaceOf,
    kRouteOf,
    kBuildRoute,
    kWarmEntryEstimates,
    kRecord,
    kAuditClearances,
    kActivePadOwner,
    kCommitFinalArrival,
    kReleasePadsByOwner,
    kDepartureGroundProposals,
    kArrivalGroundProposals,
    kPendingDepartureIds,
    kArrivalDepartureCapacity,
    kDepartureBlockers,
    kSelectFatos,
    kOptionsOf,
    kPrepareDeparture,
    kRefreshPredictions,
    kAskPsu,
    kReviewArrivalAllocation,
    kPreviewArrivalEntry,
    kMeterArrivalEntry,
    kGroundXy,
    kGroundObservationsNow,
    kPushbackFits,
    kFly,
    kObserveNative,
    kNativeFailed,
    kArrive,
    kBuildWaitingRoute,
    kNearQueueEntry,
    kQueueObservations,
    kQueueTransferClear,
    kQueueReturnClear,
    kQueueAnchor,
    kArrivalQueueRank,
    kHoldingLegClear,
    kHoldingPlaces,
    kQueueCandidates,
    kQueueInstruction,
    kAtFinalGate,
    kRemaining,
    kComputeRemaining,
    kRouteLegEta,
    kArrivalEntryRoute,
    kGatePathBlockers,
    kAssignLandedGates,
    kEnsureArrivalGate,
    kStates,
    kState,
    kSummary,
    kFlightDetail,
    kAdvancePlayback,
    kStep,
    kStepObservations,
  };

  // ---- the day: scenario_engine.cpp ----
  void Close() override {
    methods.Call<void>(kClose, *this, [&] { ScenarioEngine::Close(); });
  }
  // A function in its place gives a dict. The last one it gave is kept with what was read from it.
  LayoutPtr Layout(const std::string& vertiport) const override {
    // Before the lock: every deck of a picture asks here.
    if (!methods.Replaced(kLayout)) return ScenarioEngine::Layout(vertiport);
    const py::gil_scoped_acquire lock;
    LayoutPtr own;
    const py::object given = methods.Call<py::object>(
        kLayout, *this,
        [&] {
          own = ScenarioEngine::Layout(vertiport);
          return py::object();
        },
        vertiport);
    if (own) return own;
    if (!layout_given_ || !layout_given_.is(given)) {
      using communication::python::PythonRecord;
      layout_read_ = std::make_shared<const models::VertiportLayout>(models::layout_records::WholeLayoutOf(PythonRecord(given)));
      layout_given_ = given;
    }
    return layout_read_;
  }

  // ---- routes ----
  double GroundHeightAt(double latitude_deg, double longitude_deg, double fallback) const override {
    const auto native = [&] { return ScenarioEngine::GroundHeightAt(latitude_deg, longitude_deg, fallback); };
    return methods.Call<double>(kGroundHeightAt, *this, native, latitude_deg, longitude_deg, fallback);
  }
  StandPlace StandPlaceOf(const std::string& vertiport, const std::string& stand) override {
    const auto native = [&] { return ScenarioEngine::StandPlaceOf(vertiport, stand); };
    return methods.Call<StandPlace>(kStandPlaceOf, *this, native, vertiport, stand);
  }
  contracts::TaxiGraph TaxiGraphOf(const std::string& vertiport) const override {
    if (!methods.Replaced(kLayout)) return ScenarioEngine::TaxiGraphOf(vertiport);
    const py::gil_scoped_acquire lock;
    const py::object given = methods.Call<py::object>(kLayout, *this, [] { return py::object(); }, vertiport);
    return given ? communication::python::ToTaxiGraph(given) : ScenarioEngine::TaxiGraphOf(vertiport);
  }
  RoutePtr RouteOf(const FlightPtr& flight) override {
    return methods.Call<RoutePtr>(kRouteOf, *this, [&] { return ScenarioEngine::RouteOf(flight); }, flight);
  }
  RoutePtr BuildRoute(const FlightPtr& flight, const RouteKey& key) override {
    return methods.Call<RoutePtr>(kBuildRoute, *this, [&] { return ScenarioEngine::BuildRoute(flight, key); }, flight, key);
  }
  void WarmEntryEstimates(const Progress& progress) override {
    methods.Call<void>(kWarmEntryEstimates, *this, [&] { ScenarioEngine::WarmEntryEstimates(progress); }, progress);
  }

  // ---- the log ----
  void AuditClearances(double now_s) override {
    methods.Call<void>(kAuditClearances, *this, [&] { ScenarioEngine::AuditClearances(now_s); }, now_s);
  }

  // ---- pads ----
  std::optional<std::string> ActivePadOwner(const PadKey& pad) const override {
    const auto native = [&] { return ScenarioEngine::ActivePadOwner(pad); };
    return methods.Call<std::optional<std::string>>(kActivePadOwner, *this, native, pad);
  }
  bool CommitFinalArrival(const AircraftPtr& aircraft, const PadKey& pad, double now_s) override {
    const auto native = [&] { return ScenarioEngine::CommitFinalArrival(aircraft, pad, now_s); };
    return methods.Call<bool>(kCommitFinalArrival, *this, native, aircraft, pad, now_s);
  }
  void ReleasePadsByOwner(const std::string& flight_id, double now_s) override {
    const auto native = [&] { ScenarioEngine::ReleasePadsByOwner(flight_id, now_s); };
    methods.Call<void>(kReleasePadsByOwner, *this, native, flight_id, now_s);
  }
  TaxiRoutes DepartureGroundProposals(const FlightPtr& flight) override {
    const auto native = [&] { return ScenarioEngine::DepartureGroundProposals(flight); };
    return methods.Call<TaxiRoutes>(kDepartureGroundProposals, *this, native, flight);
  }
  TaxiRoutes ArrivalGroundProposals(const AircraftPtr& aircraft, const std::string& stand,
                                    const ObservationsPtr& observations) override {
    const auto native = [&] { return ScenarioEngine::ArrivalGroundProposals(aircraft, stand, observations); };
    return methods.Call<TaxiRoutes>(kArrivalGroundProposals, *this, native, aircraft, stand, observations);
  }
  std::vector<std::string> PendingDepartureIds(const std::string& vertiport, double now_s) override {
    const auto native = [&] { return ScenarioEngine::PendingDepartureIds(vertiport, now_s); };
    return methods.Call<std::vector<std::string>>(kPendingDepartureIds, *this, native, vertiport, now_s);
  }
  ArrivalCapacityDecision ArrivalDepartureCapacity(const std::string& vertiport, const std::string& fato,
                                                   const std::string& flight_id, double now_s) override {
    const auto native = [&] { return ScenarioEngine::ArrivalDepartureCapacity(vertiport, fato, flight_id, now_s); };
    return methods.Call<ArrivalCapacityDecision>(kArrivalDepartureCapacity, *this, native, vertiport, fato, flight_id, now_s);
  }

  // ---- departures: dispatch ----
  std::vector<PermitBlocker> DepartureBlockers(const FlightPtr& flight, const RoutePtr& route) override {
    const auto native = [&] { return ScenarioEngine::DepartureBlockers(flight, route); };
    return methods.Call<std::vector<PermitBlocker>>(kDepartureBlockers, *this, native, flight, route);
  }
  PlannedFlight SelectFatos(const FlightPtr& flight, double now_s) override {
    const auto native = [&] { return ScenarioEngine::SelectFatos(flight, now_s); };
    return methods.Call<PlannedFlight>(kSelectFatos, *this, native, flight, now_s);
  }
  std::shared_ptr<const DepartureOptions> OptionsOf(const FlightPtr& flight, bool dynamic_ground) override {
    const auto native = [&] { return ScenarioEngine::OptionsOf(flight, dynamic_ground); };
    return methods.Call<std::shared_ptr<const DepartureOptions>>(kOptionsOf, *this, native, flight, dynamic_ground);
  }
  std::shared_ptr<PreparedDeparture> PrepareDeparture(const AircraftPtr& aircraft, double now_s) override {
    const auto native = [&] { return ScenarioEngine::PrepareDeparture(aircraft, now_s); };
    return methods.Call<std::shared_ptr<PreparedDeparture>>(kPrepareDeparture, *this, native, aircraft, now_s);
  }

  // ---- predictions and the entry to a port: forecast ----
  void RefreshPredictions(double now_s) override {
    methods.Call<void>(kRefreshPredictions, *this, [&] { ScenarioEngine::RefreshPredictions(now_s); }, now_s);
  }
  void AskPsu(const AircraftPtr& aircraft, double now_s) override {
    methods.Call<void>(kAskPsu, *this, [&] { ScenarioEngine::AskPsu(aircraft, now_s); }, aircraft, now_s);
  }
  void ReviewArrivalAllocation(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations) override {
    const auto native = [&] { ScenarioEngine::ReviewArrivalAllocation(aircraft, now_s, observations); };
    if (!methods.Replaced(kReviewArrivalAllocation)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (observations) named["ground_observations"] = observations;
    methods.Call<void>(kReviewArrivalAllocation, *this, native, aircraft, now_s, **named);
  }
  std::shared_ptr<EntryBooking> PreviewArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route,
                                                    double now_s, bool cached_only,
                                                    const std::shared_ptr<EntryBooking>& mature_booking) override {
    const auto native = [&] {
      return ScenarioEngine::PreviewArrivalEntry(aircraft, flight, route, now_s, cached_only, mature_booking);
    };
    if (!methods.Replaced(kPreviewArrivalEntry)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (cached_only) named["cached_only"] = cached_only;
    if (mature_booking) named["mature_booking"] = mature_booking;
    return methods.Call<std::shared_ptr<EntryBooking>>(kPreviewArrivalEntry, *this, native, aircraft, flight, route, now_s,
                                                       **named);
  }
  bool MeterArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route, double now_s) override {
    const auto native = [&] { return ScenarioEngine::MeterArrivalEntry(aircraft, flight, route, now_s); };
    return methods.Call<bool>(kMeterArrivalEntry, *this, native, aircraft, flight, route, now_s);
  }

  // ---- the deck: ground ----
  contracts::GroundPoint GroundXy(const std::string& vertiport, const Geodetic& point) const override {
    const auto native = [&] { return ScenarioEngine::GroundXy(vertiport, point); };
    return methods.Call<contracts::GroundPoint>(kGroundXy, *this, native, vertiport, point);
  }
  ObservationsPtr GroundObservationsNow() override {
    const auto native = [&] { return ScenarioEngine::GroundObservationsNow(); };
    return methods.Call<ObservationsPtr>(kGroundObservationsNow, *this, native);
  }
  bool PushbackFits(const AircraftPtr& aircraft, const std::vector<Geodetic>& path, const std::string& vertiport) override {
    const auto native = [&] { return ScenarioEngine::PushbackFits(aircraft, path, vertiport); };
    return methods.Call<bool>(kPushbackFits, *this, native, aircraft, path, vertiport);
  }

  // ---- in the air: flight ----
  void Fly(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations) override {
    const auto native = [&] { ScenarioEngine::Fly(aircraft, now_s, step_s, observations); };
    methods.Call<void>(kFly, *this, native, aircraft, now_s, step_s, observations);
  }
  void ObserveNative(const AircraftPtr& aircraft, const RoutePtr& route, const std::optional<Geodetic>& target,
                     const contracts::PilotSample& sample, double now_s) override {
    const auto native = [&] { ScenarioEngine::ObserveNative(aircraft, route, target, sample, now_s); };
    methods.Call<void>(kObserveNative, *this, native, aircraft, route, target, sample, now_s);
  }
  void NativeFailed(const AircraftPtr& aircraft, double now_s, const std::string& problem) override {
    const auto native = [&] { ScenarioEngine::NativeFailed(aircraft, now_s, problem); };
    methods.Call<void>(kNativeFailed, *this, native, aircraft, now_s, problem);
  }
  void Arrive(const AircraftPtr& aircraft, double now_s) override {
    methods.Call<void>(kArrive, *this, [&] { ScenarioEngine::Arrive(aircraft, now_s); }, aircraft, now_s);
  }

  // ---- places to wait: bays ----
  std::optional<WaitingRoute> BuildWaitingRoute(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route,
                                                double now_s) override {
    const auto native = [&] { return ScenarioEngine::BuildWaitingRoute(aircraft, flight, route, now_s); };
    return methods.Call<std::optional<WaitingRoute>>(kBuildWaitingRoute, *this, native, aircraft, flight, route, now_s);
  }
  bool NearQueueEntry(const AircraftPtr& aircraft) override {
    return methods.Call<bool>(kNearQueueEntry, *this, [&] { return ScenarioEngine::NearQueueEntry(aircraft); }, aircraft);
  }
  std::vector<TrafficObservation> QueueObservations() override {
    const auto native = [&] { return ScenarioEngine::QueueObservations(); };
    return methods.Call<std::vector<TrafficObservation>>(kQueueObservations, *this, native);
  }
  bool QueueTransferClear(const AircraftPtr& aircraft, const Geodetic& target, const std::optional<Geodetic>& origin) override {
    const auto native = [&] { return ScenarioEngine::QueueTransferClear(aircraft, target, origin); };
    if (!methods.Replaced(kQueueTransferClear)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (origin) named["origin"] = *origin;
    return methods.Call<bool>(kQueueTransferClear, *this, native, aircraft, target, **named);
  }
  bool QueueReturnClear(const AircraftPtr& aircraft) override {
    return methods.Call<bool>(kQueueReturnClear, *this, [&] { return ScenarioEngine::QueueReturnClear(aircraft); }, aircraft);
  }
  Geodetic QueueAnchor(const AircraftPtr& aircraft, const RoutePtr& route) override {
    const auto native = [&] { return ScenarioEngine::QueueAnchor(aircraft, route); };
    return route ? methods.Call<Geodetic>(kQueueAnchor, *this, native, aircraft, route)
                 : methods.Call<Geodetic>(kQueueAnchor, *this, native, aircraft);
  }
  std::int64_t ArrivalQueueRank(const AircraftPtr& aircraft) override {
    const auto native = [&] { return ScenarioEngine::ArrivalQueueRank(aircraft); };
    return methods.Call<std::int64_t>(kArrivalQueueRank, *this, native, aircraft);
  }
  bool HoldingLegClear(const Geodetic& start, const Geodetic& target) const override {
    return methods.Call<bool>(
        kHoldingLegClear, *this, [&] { return ScenarioEngine::HoldingLegClear(start, target); }, start, target);
  }
  // A function in its place gives anything Python can walk through, like QueueCandidates.
  std::vector<BayCandidate> HoldingPlaces(const Geodetic& anchor, std::int64_t rank, double horizontal_m) const override {
    if (!methods.Replaced(kHoldingPlaces)) return ScenarioEngine::HoldingPlaces(anchor, rank, horizontal_m);
    const py::gil_scoped_acquire lock;
    std::vector<BayCandidate> places;
    const auto native = [&] {
      places = ScenarioEngine::HoldingPlaces(anchor, rank, horizontal_m);
      return py::object();
    };
    const py::object given = methods.Call<py::object>(kHoldingPlaces, *this, native, anchor, rank, horizontal_m);
    if (!given) return places;
    WalkedCandidates walk(given);
    while (auto place = walk.Next()) places.push_back(std::move(*place));
    return places;
  }

  // ---- the queue in the air: queue ----
  QueueAnswer QueueInstruction(const AircraftPtr& aircraft, bool waiting, double now_s, double step_s,
                               const std::string& hold_reason, bool pause_return) override {
    const auto native = [&] {
      return ScenarioEngine::QueueInstruction(aircraft, waiting, now_s, step_s, hold_reason, pause_return);
    };
    if (!methods.Replaced(kQueueInstruction)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (!hold_reason.empty()) named["hold_reason"] = hold_reason;
    if (pause_return) named["pause_return"] = pause_return;
    return methods.Call<QueueAnswer>(kQueueInstruction, *this, native, aircraft, waiting, now_s, step_s, **named);
  }

  // ---- how long it still takes: time ----
  bool AtFinalGate(const AircraftPtr& aircraft) override {
    return methods.Call<bool>(kAtFinalGate, *this, [&] { return ScenarioEngine::AtFinalGate(aircraft); }, aircraft);
  }
  double Remaining(const AircraftPtr& aircraft, bool include_queue) override {
    const auto native = [&] { return ScenarioEngine::Remaining(aircraft, include_queue); };
    if (!methods.Replaced(kRemaining)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (!include_queue) named["include_queue"] = include_queue;
    return methods.Call<double>(kRemaining, *this, native, aircraft, **named);
  }
  double ComputeRemaining(const AircraftPtr& aircraft, bool include_queue) override {
    const auto native = [&] { return ScenarioEngine::ComputeRemaining(aircraft, include_queue); };
    if (!methods.Replaced(kComputeRemaining)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (!include_queue) named["include_queue"] = include_queue;
    return methods.Call<double>(kComputeRemaining, *this, native, aircraft, **named);
  }
  double RouteLegEta(const Geodetic& from, const Geodetic& to, const PhasePtr& phase) const override {
    const auto native = [&] { return ScenarioEngine::RouteLegEta(from, to, phase); };
    return methods.Call<double>(kRouteLegEta, *this, native, from, to, phase);
  }

  // ---- a stand for an arrival: gates ----
  RoutePtr ArrivalEntryRoute(const AircraftPtr& aircraft, double remaining_s) override {
    const auto native = [&] { return ScenarioEngine::ArrivalEntryRoute(aircraft, remaining_s); };
    return methods.Call<RoutePtr>(kArrivalEntryRoute, *this, native, aircraft, remaining_s);
  }
  std::vector<std::string> GatePathBlockers(const AircraftPtr& aircraft, const PhasePtr& phase,
                                            const ObservationsPtr& observations, std::optional<double> now_s,
                                            std::optional<double> clear_by_s,
                                            const models::RouteGeometryPtr& geometry) override {
    const auto native = [&] {
      return ScenarioEngine::GatePathBlockers(aircraft, phase, observations, now_s, clear_by_s, geometry);
    };
    if (!methods.Replaced(kGatePathBlockers)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (observations) named["observations"] = observations;
    if (now_s) named["now"] = *now_s;
    if (clear_by_s) named["clear_by_s"] = *clear_by_s;
    if (geometry) named["geometry"] = geometry;
    return methods.Call<std::vector<std::string>>(kGatePathBlockers, *this, native, aircraft, phase, **named);
  }
  void AssignLandedGates(double now_s, const ObservationsPtr& observations) override {
    const auto native = [&] { ScenarioEngine::AssignLandedGates(now_s, observations); };
    if (!methods.Replaced(kAssignLandedGates)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (observations) named["observations"] = observations;
    methods.Call<void>(kAssignLandedGates, *this, native, now_s, **named);
  }
  bool EnsureArrivalGate(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations,
                         std::optional<double> clear_by_s, const ClearBy& clear_by) override {
    const auto native = [&] { return ScenarioEngine::EnsureArrivalGate(aircraft, now_s, observations, clear_by_s, clear_by); };
    if (!methods.Replaced(kEnsureArrivalGate)) return native();
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (clear_by_s) named["clear_by_s"] = *clear_by_s;
    if (clear_by) named["clear_by"] = clear_by;
    return methods.Call<bool>(kEnsureArrivalGate, *this, native, aircraft, now_s, observations, **named);
  }

  // ---- what others are shown: report ----
  std::vector<Json> States() override {
    return methods.Call<std::vector<Json>>(kStates, *this, [&] { return ScenarioEngine::States(); });
  }
  Json State(const AircraftPtr& aircraft) override {
    return methods.Call<Json>(kState, *this, [&] { return ScenarioEngine::State(aircraft); }, aircraft);
  }
  Json Summary() override {
    return methods.Call<Json>(kSummary, *this, [&] { return ScenarioEngine::Summary(); });
  }
  Json FlightDetail(const std::string& flight_id) override {
    return methods.Call<Json>(kFlightDetail, *this, [&] { return ScenarioEngine::FlightDetail(flight_id); }, flight_id);
  }

  // ---- the clock: tick ----
  void Step(double now_s, double step_s) override {
    methods.Call<void>(kStep, *this, [&] { ScenarioEngine::Step(now_s, step_s); }, now_s, step_s);
  }
  void StepObservations(double now_s, double step_s) override {
    methods.Call<void>(kStepObservations, *this, [&] { ScenarioEngine::StepObservations(now_s, step_s); }, now_s, step_s);
  }

  // ---- those whose arguments Python writes in another way ----
  // What a line says besides its head reaches a function of Python by name, as every caller in Python writes it.
  void Record(double now_s, const std::string& kind, const FlightPtr& flight, DetailRecord detail) override {
    if (!methods.Replaced(kRecord)) return ScenarioEngine::Record(now_s, kind, flight, std::move(detail));
    const py::gil_scoped_acquire lock;
    const py::dict named = DictOf(detail);
    methods.Call<void>(
        kRecord, *this, [&] { ScenarioEngine::Record(now_s, kind, flight, std::move(detail)); }, now_s, kind, flight, **named);
  }
  // A function in its place gives anything Python can walk through: a list, a generator.
  std::unique_ptr<BayCandidates> QueueCandidates(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                 const RoutePtr& route) override {
    if (!methods.Replaced(kQueueCandidates)) return ScenarioEngine::QueueCandidates(aircraft, flight, route);
    const py::gil_scoped_acquire lock;
    py::dict named;
    if (flight) named["flight"] = flight;
    if (route) named["route"] = route;
    std::unique_ptr<BayCandidates> own;
    const auto native = [&] {
      own = ScenarioEngine::QueueCandidates(aircraft, flight, route);
      return py::object();
    };
    const py::object given = methods.Call<py::object>(kQueueCandidates, *this, native, aircraft, **named);
    if (own) return own;
    return std::make_unique<WalkedCandidates>(given);
  }
  // `enough` is the session's, and C++: a function in this place has never had it.
  double AdvancePlayback(double to_s, const std::function<bool()>& enough) override {
    const auto native = [&] {
      const Flying flying(*this);
      return ScenarioEngine::AdvancePlayback(to_s, enough);
    };
    return methods.Call<double>(kAdvancePlayback, *this, native, to_s);
  }

  // ---- what only the bindings can answer ----
  // A part on which tests put functions is an object of its Python class, also when C++ makes it.
  std::shared_ptr<PsuSeat> MakePsu() override {
    const py::gil_scoped_acquire lock;
    const auto made = psu_seat.Make<PsuSeat>(ClassOf("psu_sequencing", "PsuSequencer"),
                                             py::arg("tuning") = std::make_shared<Tuning>(TuningOf(policy->psu)));
    if (auto* const own = dynamic_cast<PsuSequencer*>(made.get())) own->AskForStands(StandsQuestion());
    return made;
  }
  std::shared_ptr<TerminalReservations> MakeTerminal(const TerminalRules& rules) override {
    const py::gil_scoped_acquire lock;
    return terminal_slot.Make<TerminalReservations>(
        ClassOf("terminal_reservations", "TerminalReservations"), rules.horizontal_m, rules.vertical_m, rules.enabled,
        py::arg("assume_mixed_separated") = rules.assume_mixed_separated,
        py::arg("assume_distinct_fatos_separated") = rules.assume_distinct_fatos_separated);
  }
  [[nodiscard]] bool HasStatesOfItsOwn() const override { return methods.Replaced(kStates) || methods.Replaced(kState); }
  [[nodiscard]] bool HasProposalsOfItsOwn() const override { return methods.OnObject(kDepartureGroundProposals); }
  void WithoutPythonLock(const std::function<void()>& work) override {
    if (!PyGILState_Check()) return work();
    const py::gil_scoped_release release;
    work();
  }

  // What a step has to ask in Python. Nothing: it never needs the lock.
  [[nodiscard]] std::vector<std::string> PythonParts() const override {
    std::vector<std::string> parts = methods.Names();
    const auto add = [&](const char* name, const auto& part) {
      if (part && part->IsPython()) parts.emplace_back(name);
    };
    add("pilots", pilots);
    add("ground_control", ground_control);
    add("vertiport_operators", vertiport_operators);
    add("psu", psu);
    add("_terminal", terminal);
    add("_elevation", elevation_slot.Face());
    add("obstacles", obstacles_slot.Face());
    return parts;
  }

  // Whose methods Python has changed since is another kind of seat: an object of the program's own class is asked in C++, the
  // same object with a function put on it in Python. So it is looked at again before every run, unless the caller knows better.
  void LookAtSeats() override {
    const py::gil_scoped_acquire lock;
    SetPilots(pilot_seat.Given());
    SetGroundControl(ground_seat.Given());
    SetVertiportOperators(operators_seat.Given());
    if (psu) psu->LookAtSeats();
  }
  void SetPilots(const py::object& given) {
    pilot_seat.Set(given, communication::python::PilotSeatOf(given));
    pilots = pilot_seat.Face();
  }
  void SetGroundControl(const py::object& given) {
    ground_seat.Set(given, communication::python::GroundControlSeatOf(given));
    ground_control = ground_seat.Face();
  }
  void SetVertiportOperators(const py::object& given) {
    operators_seat.Set(given, communication::python::VertiportOperatorSeatOf(given));
    vertiport_operators = operators_seat.Face();
  }

  // One run of the clock. It decides once about the lock of Python: a day that asks something there keeps the lock and gives
  // it back only while it waits for the pilots, any other one flies without it. Taking it question by question would cost
  // more than the whole step beside a second busy thread.
  class Flying {
   public:
    explicit Flying(ReplaceableEngine& engine) : thread_(engine) {
      const bool asks_python = [&] {
        if (!std::exchange(engine.seats_known, false)) engine.LookAtSeats();
        return !engine.PythonParts().empty();
      }();
      if (asks_python && !PyGILState_Check()) kept_.emplace();
      if (!asks_python && PyGILState_Check()) given_back_.emplace();
    }

   private:
    struct Thread {
      explicit Thread(ReplaceableEngine& engine) : of(engine.advancing) {
        engine.CheckThread();
        before = of.exchange(std::this_thread::get_id());  // a function in the place of a step may fly the day as well
      }
      ~Thread() { of = before; }
      Thread(const Thread&) = delete;
      Thread& operator=(const Thread&) = delete;
      std::atomic<std::thread::id>& of;
      std::thread::id before;
    };
    Thread thread_;
    std::optional<py::gil_scoped_acquire> kept_;
    std::optional<py::gil_scoped_release> given_back_;
  };
  // The thread that flies this engine now.
  std::atomic<std::thread::id> advancing{};
  // Every other thread that asks the engine something meanwhile is told so: its tables are changing.
  void CheckThread() const {
    if (const auto flying = advancing.load(); flying != std::thread::id() && flying != std::this_thread::get_id()) {
      throw std::runtime_error("another thread is advancing this day: take the lock of its session first");
    }
  }
  // Begins every method of the binding that is written by hand: the check above, and the way past a function that stands in
  // the place of the method.
  class Asked {
   public:
    Asked(const ReplaceableEngine& engine, Method method) : original_(engine.methods, method) { engine.CheckThread(); }

   private:
    communication::python::Replacements::Original original_;
  };

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(layout_given_.ptr());
    for (const communication::python::HoldsPython* part : Parts()) {
      if (const int answer = part->VisitPython(visit, arg)) return answer;
    }
    return 0;
  }
  void ReleasePython() override {
    for (const communication::python::HoldsPython* part : Parts()) {
      const_cast<communication::python::HoldsPython*>(part)->ReleasePython();
    }
    pilots.reset();  // these only point at the object that is gone
    ground_control.reset();
    vertiport_operators.reset();
    const py::object gone = std::move(layout_given_);
  }

  communication::python::SeatSlot<const models::DaySchedule> schedule_slot;
  communication::python::SeatSlot<Table<models::FlightRow>> flights_slot;
  communication::python::SeatSlot<Vertiports> vertiports_slot;
  communication::python::SeatSlot<const models::RouteNetwork> network_slot;
  communication::python::SeatSlot<const contracts::TerrainSource> elevation_slot;
  communication::python::SeatSlot<const contracts::ObstacleSource> obstacles_slot;
  communication::python::SeatSlot<contracts::PilotSeat> pilot_seat;
  communication::python::SeatSlot<contracts::GroundControlSeat> ground_seat;
  communication::python::SeatSlot<contracts::VertiportOperatorSeat> operators_seat;
  communication::python::SeatSlot<PsuSeat> psu_seat;
  communication::python::SeatSlot<TerminalReservations> terminal_slot;

  // In the order of the enumeration.
  mutable communication::python::Replacements methods{"close",
                                                      "_layout",
                                                      "_ground_height",
                                                      "_stand_place",
                                                      "route",
                                                      "_build_route",
                                                      "_warm_entry_estimates",
                                                      "_record",
                                                      "_audit_clearances",
                                                      "_active_pad_owner",
                                                      "_commit_final_arrival",
                                                      "_release_pads_by_owner",
                                                      "_departure_ground_proposals",
                                                      "_arrival_ground_proposals",
                                                      "_pending_departure_ids",
                                                      "_arrival_departure_capacity",
                                                      "_departure_blockers",
                                                      "_select_fatos",
                                                      "_departure_options",
                                                      "_prepare_departure",
                                                      "_refresh_predictions",
                                                      "_ask_psu",
                                                      "_review_arrival_allocation",
                                                      "_preview_arrival_entry",
                                                      "_meter_arrival_entry",
                                                      "_ground_xy",
                                                      "_ground_observations_now",
                                                      "_pushback_fits",
                                                      "_fly",
                                                      "_observe_native",
                                                      "_native_failed",
                                                      "_arrive",
                                                      "_build_waiting_route",
                                                      "_near_queue_entry",
                                                      "_queue_observations",
                                                      "_queue_transfer_clear",
                                                      "_queue_return_clear",
                                                      "_queue_anchor",
                                                      "_arrival_queue_rank",
                                                      "_holding_leg_clear",
                                                      "_holding_places",
                                                      "_queue_candidates",
                                                      "_queue_instruction",
                                                      "_at_final_gate",
                                                      "_remaining_native",
                                                      "_compute_remaining_native",
                                                      "_route_leg_eta",
                                                      "_arrival_entry_route",
                                                      "_gate_path_blockers",
                                                      "_assign_landed_gates",
                                                      "_ensure_arrival_gate",
                                                      "states",
                                                      "_state",
                                                      "summary",
                                                      "flight_detail",
                                                      "advance_playback",
                                                      "_step",
                                                      "_step_observations"};

 private:
  [[nodiscard]] std::vector<const communication::python::HoldsPython*> Parts() const {
    return {&methods,      &schedule_slot, &flights_slot, &vertiports_slot, &network_slot, &elevation_slot,
            &obstacles_slot, &pilot_seat,  &ground_seat,  &operators_seat,  &psu_seat,     &terminal_slot};
  }

  mutable py::object layout_given_;
  mutable LayoutPtr layout_read_;

  [[nodiscard]] static py::object ClassOf(const char* file, const char* name) {
    return py::module_::import((std::string("engine.simulation.") + file).c_str()).attr(name);
  }
};

}  // namespace aerodt::engine::simulation
