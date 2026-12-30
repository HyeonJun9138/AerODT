#include "aerodt/communication/python/cockpit_casters.hpp"

#include <cstddef>
#include <string>

#include "aerodt/communication/python/direct_values.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
using models::FlightMode;
using solutions::aam::mission::AircraftMotion;
using solutions::aam::mission::PilotInput;

const Key& PositionKey() {
  static const Key key("position");
  return key;
}

[[nodiscard]] double NumberOrZero(py::handle record, const Key& name) {
  const py::object value = FieldIf(record, name);
  return Truthy(value) ? Real(value) : 0.0;
}

[[nodiscard]] FlightMode FlightModeOf(py::handle record, const Key& name, FlightMode otherwise) {
  const py::object value = FieldIf(record, name);
  if (!value || !PyUnicode_Check(value.ptr())) return otherwise;
  for (const FlightMode mode : {FlightMode::kMultirotor, FlightMode::kTransition, FlightMode::kFixedWing}) {
    if (Text(value) == models::NameOf(mode)) return mode;
  }
  return otherwise;
}

}  // namespace

foundation::geodesy::Geodetic StartPointOf(py::handle origin) {
  const Items items(origin);
  if (items.Size() < 3) {
    throw py::value_error("not enough values to unpack (expected 3, got " + std::to_string(items.Size()) + ")");
  }
  if (items.Size() > 3) throw py::value_error("too many values to unpack (expected 3)");
  return {Real(items[1]), Real(items[0]), Real(items[2])};
}

PilotInput PilotInputOf(py::handle command) {
  static const Key kThrottle("throttle"), kRoll("roll"), kPitch("pitch"), kYaw("yaw"), kFlightMode("flight_mode"),
      kDirect("direct_power");
  PilotInput pilot{NumberOrZero(command, kThrottle), NumberOrZero(command, kRoll), NumberOrZero(command, kPitch),
                   NumberOrZero(command, kYaw)};
  const py::object mode = FieldIf(command, kFlightMode);
  if (mode && PyUnicode_Check(mode.ptr())) pilot.flight_mode = Text(mode);
  pilot.direct_power = Truthy(FieldIf(command, kDirect));
  return pilot;
}

AircraftMotion AircraftMotionOf(py::handle sample) {
  static const Key kAirborne("airborne"), kMode("mode"), kTilt("tilt_deg"), kHeading("heading_deg"), kSpeed("speed_mps"),
      kVelocity("velocity_ned_mps"), kLatitude("latitude"), kLongitude("longitude"), kAltitude("altitude_m");
  AircraftMotion motion;
  if (const py::object position = FieldIf(sample, PositionKey())) {
    motion.position = {NumberOrZero(position, kLatitude), NumberOrZero(position, kLongitude),
                       NumberOrZero(position, kAltitude)};
  }
  motion.airborne = Truthy(FieldIf(sample, kAirborne));
  // A sample that does not say how it flies is not a multirotor for the holds.
  motion.mode = FlightModeOf(sample, kMode, FlightMode::kFixedWing);
  motion.tilt_deg = NumberOrZero(sample, kTilt);
  motion.heading_deg = NumberOrZero(sample, kHeading);
  motion.speed_mps = NumberOrZero(sample, kSpeed);
  const py::object velocity = FieldIf(sample, kVelocity);
  if (velocity && (PyList_Check(velocity.ptr()) || PyTuple_Check(velocity.ptr()))) {
    const Items items(velocity);
    for (std::size_t i = 0; items.Size() == 3 && i < 3; ++i) motion.velocity_ned_mps[i] = Real(items[i]);
  }
  return motion;
}

void NeedPlace(py::handle sample, std::initializer_list<const char*> members) {
  const py::object position = Field(sample, PositionKey());
  for (const char* const member : members) {
    if (!position.contains(member)) throw py::key_error(member);
  }
}

}  // namespace aerodt::communication::python
