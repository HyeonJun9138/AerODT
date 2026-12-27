#pragma once

// The words, keys, tables and rows of the traffic manager (PSU) as Python knows them: 'arrival', 'granted', ('VP001', 'F1').

#include <pybind11/gil_safe_call_once.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <cstddef>
#include <limits>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"

namespace pybind11::detail {

// `kValueOf` throws for a word that is none of them.
template <typename Value, Value (*kValueOf)(std::string_view)>
struct word_caster {
  PYBIND11_TYPE_CASTER(Value, const_name("str"));

  bool load(handle source, bool) {
    if (!source || !PyUnicode_Check(source.ptr())) return false;
    value = kValueOf(aerodt::communication::python::Text(source));
    return true;
  }
  static handle cast(Value word, return_value_policy, handle) {
    static PyObject* texts[4]{};  // each made once: these words are compared all day
    PyObject*& text = texts[static_cast<std::size_t>(word)];
    if (!text) text = PyUnicode_InternFromString(aerodt::engine::simulation::NameOf(word).data());
    return handle(text).inc_ref();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::PadOperation>
    : word_caster<aerodt::engine::simulation::PadOperation, &aerodt::engine::simulation::PadOperationOf> {};
template <>
struct type_caster<aerodt::engine::simulation::PermitState>
    : word_caster<aerodt::engine::simulation::PermitState, &aerodt::engine::simulation::PermitStateOf> {};
template <>
struct type_caster<aerodt::engine::simulation::ApproachMode>
    : word_caster<aerodt::engine::simulation::ApproachMode, &aerodt::engine::simulation::ApproachModeOf> {};

// A key of two members is a tuple.
template <typename Key, typename First, typename Second>
struct pair_key_caster {
  PYBIND11_TYPE_CASTER(Key, const_name("tuple[str, str]"));

  bool load(handle source, bool convert) {
    make_caster<std::pair<First, Second>> pair;
    if (!pair.load(source, convert)) return false;
    auto [first, second] = cast_op<std::pair<First, Second>>(std::move(pair));
    value = Key{std::move(first), std::move(second)};
    return true;
  }
  static handle cast(const Key& key, return_value_policy, handle) {
    const auto& [first, second] = key;
    return pybind11::make_tuple(first, second).release();
  }
};

template <>
struct type_caster<aerodt::engine::simulation::PadKey>
    : pair_key_caster<aerodt::engine::simulation::PadKey, std::string, std::string> {};
template <>
struct type_caster<aerodt::engine::simulation::PermitKey>
    : pair_key_caster<aerodt::engine::simulation::PermitKey, std::string, aerodt::engine::simulation::PadOperation> {};

}  // namespace pybind11::detail

namespace aerodt::engine::simulation {

// A row of the engine, or a message: a dict, or a record of C++ that reads like one.
[[nodiscard]] inline bool IsMapping(pybind11::handle value) {
  if (PyDict_Check(value.ptr())) return true;
  PYBIND11_CONSTINIT static pybind11::gil_safe_call_once_and_store<pybind11::object> mapping;
  const auto load = [] { return pybind11::object(pybind11::module_::import("collections.abc").attr("Mapping")); };
  return pybind11::isinstance(value, mapping.call_once_and_store_result(load).get_stored());
}

// A number of a row; nothing for what is missing or no number, and a yes is none.
[[nodiscard]] inline std::optional<double> NumberIf(const pybind11::handle& row, const communication::python::Key& name) {
  const pybind11::object value = communication::python::FieldIf(row, name);
  if (!value || PyBool_Check(value.ptr()) || !(PyFloat_Check(value.ptr()) || PyLong_Check(value.ptr()))) return std::nullopt;
  return communication::python::Real(value);
}

// How an arrival flies now: {'eta_s': ..., 'remaining_s': ..., ...}. A time that is missing or no number is not a number, and
// nothing is predicted from such a row.
[[nodiscard]] inline contracts::ArrivalObservation ArrivalObservationOf(const pybind11::handle& row) {
  using communication::python::FieldIf;
  using communication::python::Key;
  static const Key kEta("eta_s"), kRemaining("remaining_s"), kPadAvailable("pad_available_s"), kManual("manual");
  static const Key kReady("approach_ready"), kWaitReason("approach_wait_reason"), kDuration("unimpeded_duration_s");
  static const Key kDescent("final_descent_s"), kVacate("pad_vacate_s"), kTouchdownSoc("unimpeded_touchdown_soc_pct");
  static const Key kHoldSoc("hold_soc_pct_per_s"), kReserveSoc("reserve_soc_pct"), kCriticalSoc("critical_soc_pct");
  static const Key kGateCost("gate_cost_pct"), kHolding("holding");
  constexpr double kNoNumber = std::numeric_limits<double>::quiet_NaN();
  contracts::ArrivalObservation seen;
  if (!IsMapping(row)) {
    seen.eta_s = kNoNumber;
    return seen;
  }
  seen.eta_s = NumberIf(row, kEta).value_or(kNoNumber);
  seen.remaining_s = NumberIf(row, kRemaining).value_or(kNoNumber);
  if (PySequence_Contains(row.ptr(), kPadAvailable.ptr()) == 1) {
    seen.pad_available_s = NumberIf(row, kPadAvailable).value_or(kNoNumber);
  }
  if (const auto ready = FieldIf(row, kReady); ready.ptr() == Py_False) seen.approach_ready = false;
  if (const auto reason = FieldIf(row, kWaitReason)) seen.approach_wait_reason = communication::python::Text(reason);
  seen.holding = communication::python::Truthy(FieldIf(row, kHolding));
  seen.manual = communication::python::Truthy(FieldIf(row, kManual));
  seen.unimpeded_duration_s = NumberIf(row, kDuration);
  seen.final_descent_s = NumberIf(row, kDescent);
  seen.pad_vacate_s = NumberIf(row, kVacate);
  seen.gate_cost_pct = NumberIf(row, kGateCost);
  seen.unimpeded_touchdown_soc_pct = NumberIf(row, kTouchdownSoc);
  seen.hold_soc_pct_per_s = NumberIf(row, kHoldSoc);
  seen.reserve_soc_pct = NumberIf(row, kReserveSoc);
  seen.critical_soc_pct = NumberIf(row, kCriticalSoc);
  return seen;
}

// {('VP001', 'G1'): who}
[[nodiscard]] inline pybind11::dict HoldersOf(std::span<const HeldResource> rows) {
  pybind11::dict holders;
  for (const HeldResource& held : rows) holders[pybind11::make_tuple(held.vertiport, held.resource_id)] = held.holder;
  return holders;
}

}  // namespace aerodt::engine::simulation
