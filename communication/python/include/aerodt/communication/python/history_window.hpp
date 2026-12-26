#pragma once

// The evenly spaced past of a flight (data/simulation/prediction_history.hpp) as the forecast and the page read it.

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/data/simulation/prediction_history.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline py::dict WindowRecord(const data::simulation::HistoryWindow& window) {
  py::dict record;
  record["status"] = window.rows ? "ready" : "warming_up";
  record["rows"] = ToPython(window.rows);
  record["history_seconds"] = window.history_s;
  record["available_history_seconds"] = window.available_history_s;
  record["reason"] = window.reason;
  return record;
}

}  // namespace aerodt::communication::python
