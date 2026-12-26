#pragma once

// What the methods of the day engine take and answer, as Python knows it. Tests and studies put functions of Python in the
// place of such methods.
//
//   a stand               (latitude, longitude, height, heading)       a pad that is taken   ((port, pad), flight)
//   what a pad waits for  {'reason': ..., 'flight_id': ...}            a taxi way            {'route_id', 'points', ...}
//   a picture of a deck   (GroundObservation, ...), one tuple as long as it is one picture
//   the options of a pad  ([(flight, route), ...], [{'departure_fato', 'arrival_fato', 'reason'}, ...])
//
// A binding that uses this file names "scenario_state", "psu_sequencing", "ground_operations" and "mission_phases" among those
// that have to be loaded before it. Include it before any other header of the engine's bindings.

#include <pybind11/functional.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/engine_casters.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/ground_records.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/route_network_face.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/models/flight_schedule_members.hpp"
#include "aerodt/models/network_records.hpp"
#include "psu_casters.hpp"
#include "terminal_casters.hpp"

// No objects of a bound class but converted, by the casters below or those of the headers above.
namespace aerodt::communication::python {
template <>
inline constexpr bool kBoundClass<engine::simulation::PadKey> = false;
template <>
inline constexpr bool kBoundClass<engine::simulation::HoldPlan> = false;
template <>
inline constexpr bool kBoundClass<engine::simulation::CarrierHomes> = false;
template <>
inline constexpr bool kBoundClass<engine::simulation::DepartureOptions> = false;
template <>
inline constexpr bool kBoundClass<engine::simulation::Observations> = false;
template <>
inline constexpr bool kBoundClass<engine::contracts::PilotSample> = false;
template <>
inline constexpr bool kBoundClass<engine::contracts::GroundRouteProposal> = false;
template <>
inline constexpr bool kBoundClass<models::TaxiRoute> = false;
template <>
inline constexpr bool kBoundClass<models::ResolvedAirPath> = false;
}  // namespace aerodt::communication::python

namespace aerodt::engine::simulation {

// The pictures that crossed the border last. Python hands on what C++ gave it, and C++ asks whether it is still the picture of
// this tick: one tuple has to be one picture on both sides.
class LastPictures {
 public:
  static void Keep(const pybind11::object& tuple, const ObservationsPtr& picture) {
    auto& kept = Kept();
    const auto known = std::find_if(kept.begin(), kept.end(), [&](const Entry& entry) { return entry.tuple.is(tuple); });
    if (known != kept.end()) return;
    constexpr std::size_t kMost = 4;
    if (kept.size() == kMost) kept.erase(kept.begin());
    kept.push_back({tuple, picture});
  }
  [[nodiscard]] static ObservationsPtr Of(const pybind11::handle& tuple) {
    for (const Entry& entry : Kept()) {
      if (entry.tuple.is(tuple)) return entry.picture;
    }
    return nullptr;
  }
  [[nodiscard]] static pybind11::object TupleOf(const ObservationsPtr& picture) {
    for (const Entry& entry : Kept()) {
      if (entry.picture == picture) return entry.tuple;
    }
    return {};
  }

 private:
  struct Entry {
    pybind11::object tuple;
    ObservationsPtr picture;
  };
  [[nodiscard]] static std::vector<Entry>& Kept() {
    static auto& kept = *new std::vector<Entry>();  // never taken down: Python would be gone by then
    return kept;
  }
};

[[nodiscard]] inline BlockerReason BlockerReasonOf(const std::optional<std::string>& name) {
  constexpr BlockerReason kAll[]{BlockerReason::kTerminalPathsOverlap,  BlockerReason::kTerminalGeometryMissing,
                                 BlockerReason::kFatoUnavailable,       BlockerReason::kPadOccupied,
                                 BlockerReason::kArrivalWindowTooShort, BlockerReason::kDepartureWindowUnproven,
                                 BlockerReason::kWaitingArrivalPriority};
  for (const BlockerReason reason : kAll) {
    if (name == NameOf(reason)) return reason;
  }
  return BlockerReason::kPadOccupied;  // a word of a test
}

}  // namespace aerodt::engine::simulation

namespace pybind11::detail {

// ---- shared and immutable, one object of Python as long as the value lives ---------------------

template <>
struct type_caster<std::shared_ptr<const aerodt::engine::simulation::Observations>> {
  using Picture = aerodt::engine::simulation::ObservationsPtr;
  PYBIND11_TYPE_CASTER(Picture, const_name("tuple[GroundObservation, ...]"));

  bool load(handle source, bool) {
    namespace python = aerodt::communication::python;
    using namespace aerodt::engine::simulation;
    value.reset();
    if (!source) return false;
    if (source.is_none()) return true;
    const auto given = reinterpret_borrow<object>(source);
    if (PyTuple_Check(source.ptr())) value = LastPictures::Of(source);
    if (value) return true;
    value = std::make_shared<const Observations>(python::ToObservations(given));
    if (PyTuple_Check(source.ptr())) LastPictures::Keep(given, value);
    return true;
  }
  static handle cast(const Picture& picture, return_value_policy, handle) {
    namespace python = aerodt::communication::python;
    if (!picture) return none().release();
    if (object known = aerodt::engine::simulation::LastPictures::TupleOf(picture)) return known.release();
    tuple rows(picture->size());
    for (std::size_t i = 0; i < picture->size(); ++i) rows[i] = python::FromObservation((*picture)[i]);
    aerodt::engine::simulation::LastPictures::Keep(rows, picture);
    return rows.release();
  }
};

template <>
struct type_caster<std::shared_ptr<const aerodt::engine::contracts::GroundRouteProposal>> {
  using Proposal = std::shared_ptr<const aerodt::engine::contracts::GroundRouteProposal>;
  PYBIND11_TYPE_CASTER(Proposal, const_name("GroundRouteProposal"));

  bool load(handle source, bool) {
    value = source.is_none() ? nullptr : aerodt::communication::python::ToProposal(source);
    return true;
  }
  static handle cast(const Proposal& proposal, return_value_policy, handle) {
    if (!proposal) return none().release();
    return aerodt::communication::python::FromProposal(proposal).release();
  }
};

template <>
struct type_caster<std::shared_ptr<const aerodt::models::TaxiRoute>> {
  using Way = std::shared_ptr<const aerodt::models::TaxiRoute>;
  PYBIND11_TYPE_CASTER(Way, const_name("dict"));

  bool load(handle source, bool) {
    namespace python = aerodt::communication::python;
    value = source.is_none() ? nullptr : aerodt::models::schedule_members::TaxiWayFromRecord(python::ToJson(source));
    return true;
  }
  static handle cast(const Way& way, return_value_policy, handle) {
    namespace python = aerodt::communication::python;
    if (!way) return none().release();
    return python::SharedFace(way, [&] { return python::FromTaxiRoute(way); }).release();
  }
};

// The way that a plan names: {nodes, points, ground, links, distance_m, supplied, direct, provisional_waypoints}.
template <>
struct type_caster<std::shared_ptr<const aerodt::models::ResolvedAirPath>> {
  using Way = std::shared_ptr<const aerodt::models::ResolvedAirPath>;
  PYBIND11_TYPE_CASTER(Way, const_name("dict"));

  bool load(handle source, bool) {
    namespace python = aerodt::communication::python;
    if (!source || !PyMapping_Check(source.ptr())) return false;
    const python::PythonRecord record(source);
    auto path = std::make_shared<aerodt::models::ResolvedAirPath>(python::AirPathFrom(record));
    if (const auto distance = record.Find("distance_m")) path->distance_m = distance->AsReal();
    if (const auto names = record.Find("provisional_waypoints")) {
      path->provisional_waypoints = names->Value().cast<std::vector<std::string>>();
    }
    const python::PythonRecord links = record.At("links");
    for (std::size_t i = 0; i < path->links.size(); ++i) {
      if (const auto width = links.At(i).Find("width_m")) path->links[i].width_m = width->AsReal();
    }
    value = std::move(path);
    return true;
  }
  static handle cast(const Way& way, return_value_policy, handle) {
    namespace python = aerodt::communication::python;
    if (!way) return none().release();
    return python::SharedFace(way, [&]() -> object { return python::ResolvedPathRecord(*way); }).release();
  }
};

// (north, east), junction, heading
template <>
struct type_caster<aerodt::foundation::geodesy::GroundPoint> {
  PYBIND11_TYPE_CASTER(aerodt::foundation::geodesy::GroundPoint, const_name("tuple[float, float]"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.north_m, value.east_m); }
  static handle cast(const aerodt::foundation::geodesy::GroundPoint& point, return_value_policy, handle) {
    return pybind11::make_tuple(point.north_m, point.east_m).release();
  }
};
template <>
struct type_caster<aerodt::engine::simulation::CarrierHome> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::CarrierHome, const_name("tuple[tuple[float, float], str, float]"));

  bool load(handle source, bool convert) {
    return LoadTuple(source, convert, value.bay_m, value.junction_id, value.heading_deg);
  }
  static handle cast(const aerodt::engine::simulation::CarrierHome& home, return_value_policy, handle) {
    return pybind11::make_tuple(home.bay_m, home.junction_id, home.heading_deg).release();
  }
};
template <>
struct type_caster<std::shared_ptr<const aerodt::engine::simulation::CarrierHomes>> {
  using Homes = aerodt::engine::simulation::CarrierHomes;
  using Shared = std::shared_ptr<const Homes>;
  PYBIND11_TYPE_CASTER(Shared, const_name("dict"));

  bool load(handle source, bool convert) {
    make_caster<Homes> homes;
    if (!homes.load(source, convert)) return false;
    value = std::make_shared<const Homes>(cast_op<Homes&&>(std::move(homes)));
    return true;
  }
  static handle cast(const Shared& homes, return_value_policy policy, handle parent) {
    namespace python = aerodt::communication::python;
    if (!homes) return none().release();
    return python::SharedFace(homes, [&] {
             return reinterpret_steal<object>(make_caster<Homes>::cast(*homes, policy, parent));
           }).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::RejectedPads> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::RejectedPads, const_name("dict"));

  bool load(handle source, bool) {
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value.departure_fato = row["departure_fato"].cast<std::string>();
    value.arrival_fato = row["arrival_fato"].cast<std::string>();
    value.reason = row["reason"].cast<std::string>();
    return true;
  }
  static handle cast(const aerodt::engine::simulation::RejectedPads& pads, return_value_policy, handle) {
    dict row;
    row["departure_fato"] = pads.departure_fato;
    row["arrival_fato"] = pads.arrival_fato;
    row["reason"] = pads.reason;
    return row.release();
  }
};
template <>
struct type_caster<std::shared_ptr<const aerodt::engine::simulation::DepartureOptions>> {
  using Options = std::shared_ptr<const aerodt::engine::simulation::DepartureOptions>;
  PYBIND11_TYPE_CASTER(Options, const_name("tuple[list, list]"));

  bool load(handle source, bool convert) {
    aerodt::engine::simulation::DepartureOptions options;
    if (!LoadTuple(source, convert, options.available, options.rejected)) return false;
    value = std::make_shared<const aerodt::engine::simulation::DepartureOptions>(std::move(options));
    return true;
  }
  static handle cast(const Options& options, return_value_policy, handle) {
    namespace python = aerodt::communication::python;
    if (!options) return none().release();
    return python::SharedFace(options, [&]() -> object {
             return pybind11::make_tuple(options->available, options->rejected);
           }).release();
  }
};

// ---- places and heights ------------------------------------------------------------------------

template <>
struct type_caster<aerodt::models::HeightDatum> {
  PYBIND11_TYPE_CASTER(aerodt::models::HeightDatum, const_name("str"));

  bool load(handle source, bool) {
    if (!source || !PyUnicode_Check(source.ptr())) return false;
    value = aerodt::models::HeightDatum::FromText(aerodt::communication::python::Text(source));
    return true;
  }
  static handle cast(const aerodt::models::HeightDatum& datum, return_value_policy, handle) {
    return str(datum.Text()).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::StandPlace> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::StandPlace, const_name("tuple[float, float, float, float]"));

  bool load(handle source, bool convert) {
    auto& at = value.position;
    return LoadTuple(source, convert, at.latitude_deg, at.longitude_deg, at.altitude_m, value.heading_deg);
  }
  static handle cast(const aerodt::engine::simulation::StandPlace& place, return_value_policy, handle) {
    const auto& at = place.position;
    return pybind11::make_tuple(at.latitude_deg, at.longitude_deg, at.altitude_m, place.heading_deg).release();
  }
};

// Whole degrees; a test writes them as 90.0.
template <>
struct type_caster<std::set<std::int64_t>> {
  PYBIND11_TYPE_CASTER(std::set<std::int64_t>, const_name("set[int]"));

  bool load(handle source, bool) {
    if (!source || !PyAnySet_Check(source.ptr())) return false;
    value.clear();
    for (const handle item : reinterpret_borrow<object>(source)) {
      if (!PyFloat_Check(item.ptr()) && !PyLong_Check(item.ptr())) return false;
      const double degrees = PyFloat_AsDouble(item.ptr());
      if (degrees != std::floor(degrees)) return false;
      value.insert(static_cast<std::int64_t>(degrees));
    }
    return true;
  }
  static handle cast(const std::set<std::int64_t>& degrees, return_value_policy, handle) {
    pybind11::set told;
    for (const std::int64_t bearing : degrees) told.add(bearing);
    return told.release();
  }
};

// Reading only: nobody in C++ hands a node of the network to Python.
template <>
struct type_caster<aerodt::models::RouteNode> {
  PYBIND11_TYPE_CASTER(aerodt::models::RouteNode, const_name("dict"));

  bool load(handle source, bool) {
    if (!source || !PyMapping_Check(source.ptr())) return false;
    value = aerodt::models::network_records::NodeOf(aerodt::communication::python::PythonRecord(source));
    return true;
  }
};

// ---- pads and departures -----------------------------------------------------------------------

// ((port, pad), flight)
template <>
struct type_caster<aerodt::engine::simulation::HeldResource> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::HeldResource, const_name("tuple[tuple[str, str], str]"));

  bool load(handle source, bool convert) {
    aerodt::engine::simulation::PadKey pad;
    if (!LoadTuple(source, convert, pad, value.holder)) return false;
    auto& [vertiport, fato] = pad;
    value.vertiport = std::move(vertiport);
    value.resource_id = std::move(fato);
    return true;
  }
  static handle cast(const aerodt::engine::simulation::HeldResource& held, return_value_policy, handle) {
    return pybind11::make_tuple(pybind11::make_tuple(held.vertiport, held.resource_id), held.holder).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::PermitBlocker> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::PermitBlocker, const_name("dict"));

  bool load(handle source, bool) {
    using namespace aerodt::engine::simulation;
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value = {};
    value.reason = BlockerReasonOf(TextIf(row, "reason"));
    value.flight_id = TextIf(row, "flight_id").value_or("");
    value.vertiport = TextIf(row, "vertiport").value_or("");
    value.fato = TextIf(row, "fato");
    if (const auto operation = TextIf(row, "operation")) value.operation = PadOperationOf(*operation);
    if (value.reason == BlockerReason::kTerminalPathsOverlap || value.reason == BlockerReason::kTerminalGeometryMissing) {
      value.overlap = ConflictOf(row);
    }
    value.departure_clear_s = RealIf(row, "departure_clear_s");
    value.arrival_guard_s = RealIf(row, "arrival_guard_s");
    return true;
  }
  static handle cast(const aerodt::engine::simulation::PermitBlocker& blocker, return_value_policy, handle) {
    return aerodt::communication::python::FromJson(blocker.ToRecord()).release();
  }
};

// {'fits': True, 'reason': None}, and both times when they are known
template <>
struct type_caster<aerodt::engine::simulation::DepartureWindow> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::DepartureWindow, const_name("dict"));

  bool load(handle source, bool) {
    using namespace aerodt::engine::simulation;
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value = {};
    value.fits = aerodt::communication::python::Truthy(row["fits"]);
    if (const auto reason = TextIf(row, "reason")) value.reason = BlockerReasonOf(reason);
    value.departure_clear_s = RealIf(row, "departure_clear_s");
    value.arrival_guard_s = RealIf(row, "arrival_guard_s");
    return true;
  }
  static handle cast(const aerodt::engine::simulation::DepartureWindow& window, return_value_policy, handle) {
    dict row;
    row["fits"] = window.fits;
    row["reason"] = window.fits ? object(none()) : object(str(aerodt::engine::simulation::NameOf(window.reason)));
    if (window.departure_clear_s) row["departure_clear_s"] = *window.departure_clear_s;
    if (window.arrival_guard_s) row["arrival_guard_s"] = *window.arrival_guard_s;
    return row.release();
  }
};

// A decision of psu_sequencing.py. A test answers with `granted` and a reason only.
template <>
struct type_caster<aerodt::engine::simulation::ArrivalCapacityDecision> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::ArrivalCapacityDecision, const_name("ArrivalCapacityDecision"));

  bool load(handle source, bool) {
    using namespace aerodt::engine::simulation;
    if (!source || !hasattr(source, "granted")) return false;
    value = {};
    value.reason = TextIf(getattr(source, "reason", none())).value_or("");
    if (hasattr(source, "state")) {
      value.state = PermitStateOf(aerodt::communication::python::Text(object(source.attr("state"))));
    } else if (aerodt::communication::python::Truthy(object(source.attr("granted")))) {
      value.state = PermitState::kGranted;
    }
    value.required = getattr(source, "required", int_(0)).cast<std::int64_t>();
    value.available_before = getattr(source, "available_before", int_(0)).cast<std::int64_t>();
    value.available_after = getattr(source, "available_after", int_(0)).cast<std::int64_t>();
    value.pending_departures = getattr(source, "pending_departures", tuple()).cast<std::vector<std::string>>();
    value.blocked_fatos = getattr(source, "blocked_fatos", tuple()).cast<std::vector<std::string>>();
    return true;
  }
  static handle cast(const aerodt::engine::simulation::ArrivalCapacityDecision& decision, return_value_policy, handle) {
    PYBIND11_CONSTINIT static gil_safe_call_once_and_store<object> known;
    const auto load = [] { return object(module_::import("engine.simulation.psu_sequencing").attr("ArrivalCapacityDecision")); };
    const object& made = known.call_once_and_store_result(load).get_stored();
    return made(decision.state, decision.reason, decision.required, decision.available_before, decision.available_after,
                tuple(pybind11::cast(decision.pending_departures)), tuple(pybind11::cast(decision.blocked_fatos)))
        .release();
  }
};

// Who stands and moves on a deck, and what its controller has given away: (observations, (configuration, claims)).
template <>
struct type_caster<aerodt::engine::simulation::DeckStamp> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::DeckStamp, const_name("tuple"));
  using Stamp = aerodt::engine::contracts::GroundReviewStamp;

  bool load(handle source, bool convert) {
    object seen;
    std::pair<std::int64_t, std::vector<std::tuple<std::string, std::string, double, double, double>>> told;
    if (!LoadTuple(source, convert, seen, told)) return false;
    value.observations = aerodt::communication::python::ToObservations(seen);
    auto stamp = std::make_shared<Stamp>();
    stamp->configuration = told.first;
    for (auto& [aircraft_id, route_id, radius_m, start_m, end_m] : told.second) {
      stamp->claims.push_back({std::move(aircraft_id), std::move(route_id), radius_m, start_m, end_m});
    }
    value.claims = std::move(stamp);
    return true;
  }
  static handle cast(const aerodt::engine::simulation::DeckStamp& stamp, return_value_policy, handle) {
    tuple seen(stamp.observations.size());
    for (std::size_t i = 0; i < stamp.observations.size(); ++i) {
      seen[i] = aerodt::communication::python::FromObservation(stamp.observations[i]);
    }
    tuple claims(stamp.claims->claims.size());
    for (std::size_t i = 0; i < stamp.claims->claims.size(); ++i) {
      const Stamp::Claim& claim = stamp.claims->claims[i];
      claims[i] = pybind11::make_tuple(claim.aircraft_id, claim.route_id, claim.radius_m, claim.start_m, claim.end_m);
    }
    return pybind11::make_tuple(seen, pybind11::make_tuple(stamp.claims->configuration, claims)).release();
  }
};

// Two dicts by port: how many stands, how many aircraft are there or on their way. Whole numbers, as they are counted.
template <>
struct type_caster<aerodt::engine::simulation::ParkingBalances> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::ParkingBalances, const_name("tuple[dict, dict]"));

  bool load(handle source, bool convert) {
    dict capacity, demand;
    if (!LoadTuple(source, convert, capacity, demand)) return false;
    value.clear();
    for (const auto& [port, count] : capacity) value[port.cast<std::string>()].capacity = count.cast<double>();
    for (const auto& [port, count] : demand) value[port.cast<std::string>()].demand = count.cast<double>();
    return true;
  }
  static handle cast(const aerodt::engine::simulation::ParkingBalances& balances, return_value_policy, handle) {
    const auto count = [](double number) { return int_(static_cast<std::int64_t>(number)); };
    dict capacity, demand;
    for (const auto& [port, balance] : balances) {
      capacity[str(port)] = count(balance.capacity);
      demand[str(port)] = count(balance.demand);
    }
    return pybind11::make_tuple(capacity, demand).release();
  }
};

// ---- in the air --------------------------------------------------------------------------------

template <>
struct type_caster<aerodt::engine::contracts::ArrivalRequestDecision> {
  PYBIND11_TYPE_CASTER(aerodt::engine::contracts::ArrivalRequestDecision, const_name("dict"));

  bool load(handle source, bool) {
    using namespace aerodt::engine::simulation;
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value = {};
    value.due = aerodt::communication::python::Truthy(row["due"]);
    value.lead_s = RealIf(row, "lead_s").value_or(0.0);
    value.remaining_s = RealIf(row, "remaining_s").value_or(0.0);
    value.reason = TextIf(row, "reason").value_or("");
    if (const auto owner = TextIf(row, "owner")) value.owner = *owner;
    value.source = TextIf(row, "source");
    return true;
  }
  static handle cast(const aerodt::engine::contracts::ArrivalRequestDecision& decision, return_value_policy, handle) {
    return aerodt::communication::python::FromJson(decision.ToRecord()).release();
  }
};

template <>
struct type_caster<aerodt::engine::contracts::PilotSample> {
  PYBIND11_TYPE_CASTER(aerodt::engine::contracts::PilotSample, const_name("dict"));

  bool load(handle source, bool) {
    value = aerodt::communication::python::SampleOf(source);
    return true;
  }
  static handle cast(const aerodt::engine::contracts::PilotSample& sample, return_value_policy, handle) {
    return pybind11::cast(std::make_shared<aerodt::engine::contracts::Telemetry>(sample)).release();  // as the pilots answer
  }
};

template <>
struct type_caster<aerodt::engine::simulation::HoldPlan> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::HoldPlan, const_name("list[Phase]"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.exit, value.hold, value.back); }
  static handle cast(const aerodt::engine::simulation::HoldPlan& plan, return_value_policy, handle) {
    list phases;
    for (const auto& phase : {plan.exit, plan.hold, plan.back}) phases.append(phase);
    return phases.release();
  }
};
template <>
struct type_caster<aerodt::engine::simulation::HoldingFix> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::HoldingFix, const_name("tuple"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.point, value.slot); }
  static handle cast(const aerodt::engine::simulation::HoldingFix& fix, return_value_policy, handle) {
    return pybind11::make_tuple(fix.point, fix.slot).release();
  }
};
template <>
struct type_caster<aerodt::engine::simulation::WaitingRoute> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::WaitingRoute, const_name("tuple"));

  bool load(handle source, bool convert) {
    return LoadTuple(source, convert, value.route, value.reservation, value.created);
  }
  static handle cast(const aerodt::engine::simulation::WaitingRoute& waiting, return_value_policy, handle) {
    using aerodt::communication::python::detail::Give;
    return pybind11::make_tuple(Give(waiting.route), Give(waiting.reservation), waiting.created).release();
  }
};

// (name, place)
template <>
struct type_caster<aerodt::engine::simulation::BayCandidate> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::BayCandidate, const_name("tuple[str, tuple]"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.slot, value.point); }
  static handle cast(const aerodt::engine::simulation::BayCandidate& bay, return_value_policy, handle) {
    return pybind11::make_tuple(bay.slot, bay.point).release();
  }
};

// {'owner', 'position', 'velocity'}; no velocity is none
template <>
struct type_caster<aerodt::engine::simulation::TrafficObservation> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::TrafficObservation, const_name("dict"));
  using Geodetic = aerodt::foundation::geodesy::Geodetic;

  bool load(handle source, bool) {
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value = {};
    value.owner = row["owner"].cast<std::string>();
    value.position = row["position"].cast<Geodetic>();
    if (row.contains("velocity")) {
      const auto [north, east, up] = row["velocity"].cast<Geodetic>();  // three numbers, read the same way
      value.velocity = {north, east, up};
    }
    return true;
  }
  static handle cast(const aerodt::engine::simulation::TrafficObservation& seen, return_value_policy, handle) {
    dict row;
    row["owner"] = seen.owner;
    row["position"] = seen.position;
    row["velocity"] = pybind11::make_tuple(seen.velocity[0], seen.velocity[1], seen.velocity[2]);
    return row.release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::QueueAnswer> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::QueueAnswer, const_name("tuple"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.queued, value.target); }
  static handle cast(const aerodt::engine::simulation::QueueAnswer& answer, return_value_policy, handle) {
    return pybind11::make_tuple(answer.queued, answer.target).release();
  }
};

// (the row of the aircraft that asks, all rows)
template <>
struct type_caster<aerodt::engine::simulation::SeparationPicture> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::SeparationPicture, const_name("tuple[dict, list]"));

  bool load(handle source, bool convert) {
    object own, rows;
    if (!LoadTuple(source, convert, own, rows)) return false;
    value = {};
    for (const handle row : rows) {
      if (row.is(own)) value.own = value.rows.size();
      value.rows.push_back(aerodt::communication::python::SeparationRowOf(row));
    }
    return true;
  }
  static handle cast(const aerodt::engine::simulation::SeparationPicture& picture, return_value_policy, handle) {
    list rows;
    for (const auto& seen : picture.rows) rows.append(RowOf(seen));
    return pybind11::make_tuple(rows[picture.own], rows).release();
  }

 private:
  [[nodiscard]] static dict RowOf(const aerodt::engine::contracts::SeparationRow& seen) {
    dict row;
    const auto put = [&row](const char* name, const auto& number) {
      if (number) row[name] = *number;
    };
    row["aircraft_id"] = seen.aircraft_id;
    row["latitude_deg"] = seen.position.latitude_deg;
    row["longitude_deg"] = seen.position.longitude_deg;
    row["altitude_m"] = seen.position.altitude_m;
    put("heading_deg", seen.motion.heading_deg);
    put("speed_mps", seen.motion.speed_mps);
    put("ground_speed_mps", seen.motion.ground_speed_mps);
    put("north_mps", seen.motion.north_mps);
    put("east_mps", seen.motion.east_mps);
    put("climb_mps", seen.motion.climb_mps);
    row["airborne"] = seen.airborne;
    dict guidance, instruction;
    if (seen.landing_yaw_mutable) guidance["landing_yaw_mutable"] = *seen.landing_yaw_mutable;
    if (seen.traffic_id) instruction["traffic_id"] = *seen.traffic_id;
    row["guidance"] = guidance;
    row["instruction"] = instruction;
    put("separation_target", seen.separation_target);
    return row;
  }
};

template <>
struct type_caster<aerodt::engine::simulation::RouteProjection> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::RouteProjection, const_name("tuple"));

  bool load(handle source, bool convert) {
    return LoadTuple(source, convert, value.phase_index, value.segment_index, value.point, value.phase);
  }
  static handle cast(const aerodt::engine::simulation::RouteProjection& on_route, return_value_policy, handle) {
    using aerodt::communication::python::detail::Give;
    return pybind11::make_tuple(on_route.phase_index, on_route.segment_index, on_route.point, Give(on_route.phase)).release();
  }
};

}  // namespace pybind11::detail
