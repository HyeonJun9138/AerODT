#pragma once

// The small keys and pairs of the day engine as Python knows them. For every binding that takes or gives records of
// scenario_state.hpp.
//
//   a planned flight        (row, route)                   a place in the rings    (bearing, tier, ring)
//   a queue at an entry     ('VP1',) or ('VP1', 'F1')       a stretch of taxi way   (from_m, to_m)
//   a point of a track      (time, latitude, longitude, altitude)
//
// A binding that uses this file names "flight_schedule", "mission_phases" and "skid_transport" among those that have to be
// loaded before it.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/route_casters.hpp"
#include "aerodt/engine/simulation/scenario_state.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"

namespace aerodt::communication::python {

// `aircraft.external`: the leg that somebody flies by hand, which reads and writes like a dict. A dict becomes a new leg; None
// and an empty dict are nobody. False for anything else.
[[nodiscard]] bool TakeLeg(pybind11::handle given, std::shared_ptr<engine::simulation::HandFlownLeg>& leg);
[[nodiscard]] pybind11::object GiveLeg(const std::shared_ptr<engine::simulation::HandFlownLeg>& leg);

}  // namespace aerodt::communication::python

namespace pybind11::detail {

// What C++ shares as immutable and Python knows by the one class it is bound as. None is null.
template <typename Class>
struct shared_const_caster {
  PYBIND11_TYPE_CASTER(std::shared_ptr<const Class>, make_caster<Class>::name);

  bool load(handle source, bool convert) {
    make_caster<std::shared_ptr<Class>> inner;
    if (!inner.load(source, convert)) return false;
    value = cast_op<std::shared_ptr<Class>&>(inner);
    return true;
  }
  static handle cast(const std::shared_ptr<const Class>& object, return_value_policy, handle) {
    return aerodt::communication::python::detail::Give(object).release();
  }
};
template <>
struct type_caster<std::shared_ptr<const aerodt::engine::simulation::Phase>>
    : shared_const_caster<aerodt::engine::simulation::Phase> {};
template <>
struct type_caster<std::shared_ptr<const aerodt::engine::simulation::Route>>
    : shared_const_caster<aerodt::engine::simulation::Route> {};
template <>
struct type_caster<std::shared_ptr<const aerodt::models::RouteGeometry>>
    : shared_const_caster<aerodt::models::RouteGeometry> {};

// The members of a tuple with a type each. False when there are more or fewer.
template <typename... Members>
bool LoadTuple(handle source, bool convert, Members&... members) {
  if (!source || !PySequence_Check(source.ptr()) || PyUnicode_Check(source.ptr())) return false;
  const auto items = reinterpret_steal<object>(PySequence_Fast(source.ptr(), "a tuple is needed"));
  if (!items) throw error_already_set();
  if (PySequence_Fast_GET_SIZE(items.ptr()) != static_cast<Py_ssize_t>(sizeof...(Members))) return false;
  Py_ssize_t at = 0;
  const auto load_one = [&](auto& member) {
    using Member = std::remove_reference_t<decltype(member)>;
    make_caster<Member> caster;
    if (!caster.load(PySequence_Fast_GET_ITEM(items.ptr(), at++), convert)) return false;
    member = cast_op<Member>(std::move(caster));
    return true;
  };
  return (load_one(members) && ...);
}

template <>
struct type_caster<aerodt::engine::simulation::HoldSlot> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::HoldSlot, const_name("tuple[int, int, int]"));

  // Two numbers are a place in the innermost ring.
  bool load(handle source, bool convert) {
    value.ring = 0;
    return LoadTuple(source, convert, value.bearing, value.tier, value.ring) ||
           LoadTuple(source, convert, value.bearing, value.tier);
  }
  static handle cast(const aerodt::engine::simulation::HoldSlot& slot, return_value_policy, handle) {
    return pybind11::make_tuple(slot.bearing, slot.tier, slot.ring).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::TaxiGrant> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::TaxiGrant, const_name("tuple[float, float]"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.from_m, value.to_m); }
  static handle cast(const aerodt::engine::simulation::TaxiGrant& grant, return_value_policy, handle) {
    return pybind11::make_tuple(grant.from_m, grant.to_m).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::TrailPoint> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::TrailPoint, const_name("tuple[float, float, float, float]"));

  bool load(handle source, bool convert) {
    return LoadTuple(source, convert, value.time_s, value.latitude, value.longitude, value.altitude);
  }
  static handle cast(const aerodt::engine::simulation::TrailPoint& point, return_value_policy, handle) {
    return pybind11::make_tuple(point.time_s, point.latitude, point.longitude, point.altitude).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::EntryKey> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::EntryKey, const_name("tuple[str, ...]"));

  bool load(handle source, bool convert) {
    std::string fato;
    if (LoadTuple(source, convert, value.vertiport)) {
      value.fato.reset();
      return true;
    }
    if (!LoadTuple(source, convert, value.vertiport, fato)) return false;
    value.fato = std::move(fato);
    return true;
  }
  static handle cast(const aerodt::engine::simulation::EntryKey& key, return_value_policy, handle) {
    return (key.fato ? pybind11::make_tuple(key.vertiport, *key.fato) : pybind11::make_tuple(key.vertiport)).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::PlannedFlight> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::PlannedFlight, const_name("tuple[FlightRow, Route]"));

  bool load(handle source, bool convert) { return LoadTuple(source, convert, value.flight, value.route); }
  static handle cast(const aerodt::engine::simulation::PlannedFlight& planned, return_value_policy, handle) {
    using aerodt::communication::python::detail::Give;
    return pybind11::make_tuple(Give(planned.flight), Give(planned.route)).release();
  }
};

// The key of an arrival review: (pad, stand, where the approach goes on, the first point of the present descent, the points of
// it that stay).
template <>
struct type_caster<aerodt::engine::simulation::ReviewedRouteKey> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::ReviewedRouteKey, const_name("tuple[str, str, tuple, tuple, tuple]"));
  using Geodetic = aerodt::foundation::geodesy::Geodetic;

  bool load(handle source, bool convert) {
    Geodetic rejoin, descent_start;
    std::vector<Geodetic> kept;
    if (!LoadTuple(source, convert, value.fato, value.stand, rejoin, descent_start, kept)) return false;
    value.rejoin = {rejoin.latitude_deg, rejoin.longitude_deg, rejoin.altitude_m};
    value.descent_start = {descent_start.latitude_deg, descent_start.longitude_deg, descent_start.altitude_m};
    value.kept.clear();
    for (const Geodetic& point : kept) value.kept.push_back({point.latitude_deg, point.longitude_deg, point.altitude_m});
    return true;
  }
  static handle cast(const aerodt::engine::simulation::ReviewedRouteKey& key, return_value_policy, handle) {
    const auto place = [](const std::array<double, 3>& at) { return pybind11::make_tuple(at[0], at[1], at[2]); };
    pybind11::tuple kept(key.kept.size());
    for (std::size_t at = 0; at < key.kept.size(); ++at) kept[at] = place(key.kept[at]);
    return pybind11::make_tuple(key.fato, key.stand, place(key.rejoin), place(key.descent_start), kept).release();
  }
};

template <>
struct type_caster<std::shared_ptr<aerodt::engine::simulation::HandFlownLeg>> {
  using HandFlownLeg = aerodt::engine::simulation::HandFlownLeg;
  PYBIND11_TYPE_CASTER(std::shared_ptr<HandFlownLeg>, const_name("HandLeg | None"));

  bool load(handle source, bool) { return aerodt::communication::python::TakeLeg(source, value); }
  static handle cast(const std::shared_ptr<HandFlownLeg>& leg, return_value_policy, handle) {
    return aerodt::communication::python::GiveLeg(leg).release();
  }
};

}  // namespace pybind11::detail
