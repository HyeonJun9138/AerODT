#pragma once

// Who is in the way at a pad, as a row for the log and the screen: {'reason', 'horizontal_m', 'vertical_gap_m', 'stages',
// 'flight_id', 'operation', 'vertiport', 'fato'}.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/engine/simulation/terminal_reservations.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

[[nodiscard]] inline std::optional<std::string> TextIf(const pybind11::handle& value) {
  if (!value || value.is_none()) return std::nullopt;
  return std::string(communication::python::Text(value));
}
[[nodiscard]] inline std::optional<std::string> TextIf(const pybind11::dict& row, const char* name) {
  return row.contains(name) ? TextIf(row[name]) : std::nullopt;
}
[[nodiscard]] inline std::optional<double> RealIf(const pybind11::dict& row, const char* name) {
  if (!row.contains(name) || row[name].is_none()) return std::nullopt;
  return row[name].cast<double>();
}

// One that a test wrote may leave most of it out.
[[nodiscard]] inline models::TerminalConflict ConflictOf(const pybind11::dict& row) {
  models::TerminalConflict conflict;
  conflict.geometry_missing = TextIf(row, "reason") == "terminal_geometry_missing";
  conflict.horizontal_m = RealIf(row, "horizontal_m").value_or(0.0);
  conflict.vertical_gap_m = RealIf(row, "vertical_gap_m").value_or(0.0);
  if (row.contains("stages")) {
    const auto [first, second] = row["stages"].cast<std::pair<std::string, std::string>>();
    conflict.first_stage = models::StageOf(first);
    conflict.second_stage = models::StageOf(second);
  }
  return conflict;
}

}  // namespace aerodt::engine::simulation

namespace pybind11::detail {

template <>
struct type_caster<aerodt::engine::simulation::TerminalBlocker> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::TerminalBlocker, const_name("dict"));

  bool load(handle source, bool) {
    using namespace aerodt::engine::simulation;
    if (!source || !PyDict_Check(source.ptr())) return false;
    const auto row = reinterpret_borrow<dict>(source);
    value = {};
    value.conflict = ConflictOf(row);
    value.owner.flight_id = TextIf(row, "flight_id").value_or("");
    value.owner.operation = TextIf(row, "operation") == "departure" ? TerminalOperation::kDeparture : TerminalOperation::kArrival;
    value.owner.vertiport = TextIf(row, "vertiport").value_or("");
    value.owner.fato = TextIf(row, "fato");
    return true;
  }
  static handle cast(const aerodt::engine::simulation::TerminalBlocker& blocker, return_value_policy, handle) {
    return aerodt::communication::python::FromJson(blocker.ToRecord()).release();
  }
};

}  // namespace pybind11::detail
