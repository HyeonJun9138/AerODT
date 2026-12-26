#pragma once

// What the filter is asked from Python: a record of the receiver, the aircraft's entity in the last snapshot, the settings.

#include <optional>

#include "aerodt/communication/python/received_sensors.hpp"
#include "aerodt/engine/live_twin/uam/sensor_alignment.hpp"

namespace aerodt::engine::live_twin::uam {

// `previous` is the aircraft's entity in the last snapshot, or anything with its three fields that count.
inline std::optional<NavigationState> StateFrom(const NavigationFilter& filter, py::handle record, double target,
                                                py::handle previous, py::handle settings) {
  namespace python = communication::python;
  using python::Member;
  using python::ReadAttribute;
  contracts::ReceivedSensors received = python::ReceivedFrom(record);
  if (!filter.Calibrate(received)) return std::nullopt;
  const models::AlignmentSettings chosen = python::ChosenSettings(filter.Model().defaults, settings);
  contracts::TwinEntity before;
  const bool has_previous = python::Truthy(previous);
  if (has_previous) {
    ReadAttribute(previous, "entity_id", before.entity_id);
    python::Read(Member<"aircraft_id">(Member<"packet">(record)), received.aircraft_id);
    // The state of another aircraft is not read any further.
    if (before.entity_id == EntityIdOf(received.aircraft_id)) {
      python::Read(Member<"continuity">(record), received.continuity);
      ReadAttribute(previous, "continuity_id", before.continuity_id);
      ReadAttribute(previous, "estimation_state", before.estimation_state);
    }
  }
  return filter.Estimate(received, target, has_previous ? &before : nullptr, chosen);
}

}  // namespace aerodt::engine::live_twin::uam
