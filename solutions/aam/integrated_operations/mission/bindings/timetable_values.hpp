#pragma once

// What the bindings about a day's timetable read out of Python's dicts alike.

#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/models/network_records.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"
#include "aerodt/solutions/aam/mission/timetable_port_records.hpp"

namespace aerodt::solutions::aam::mission::python {

using namespace aerodt::communication::python;

// The vertiports of a list of records. `compared`: their layouts are kept as they are stored, too.
[[nodiscard]] inline std::shared_ptr<const TimetablePorts> PortsFrom(py::handle records, bool compared = false) {
  auto ports = std::make_shared<TimetablePorts>();
  for (const py::handle record : records) {
    TimetablePort& port = ports->emplace_back(port_records::PortOf(PythonRecord(record)));
    if (compared && port.has_layout) port.layout_record = ToJson(record["layout"]);
  }
  return ports;
}

// Layouts by the ids of their vertiports.
[[nodiscard]] inline std::shared_ptr<const TimetablePorts> PortsFromLayouts(const py::dict& layouts) {
  auto ports = std::make_shared<TimetablePorts>();
  for (const auto& [id, layout] : layouts) {
    TimetablePort& port = ports->emplace_back();
    port.vertiport.id = port.name = AnyText(id);
    port_records::ReadLayout(port, PythonRecord(layout));
  }
  return ports;
}

[[nodiscard]] inline models::OperatingProfile ProfileFrom(const py::dict& checked) {
  return models::OperatingProfile::FromRecord(ToJson(checked));
}

}  // namespace aerodt::solutions::aam::mission::python
