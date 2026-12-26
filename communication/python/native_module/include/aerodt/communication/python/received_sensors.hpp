#pragma once

// A record of the receiver (data/ingestion/uam_sensor_records.py) and a packet of an externally flown aircraft as C++ reads
// them: the few numbers it needs, straight from the dictionaries. A packet also carries up to a hundred raw samples and a
// thousand points of its route.
//
// The receiver has checked a packet before it gets here (communication/external/physical_uam.py), so all of it is read at
// once: a field that is missing is an error even when the filter would not have come to need it. Three fields that nobody has
// checked can hold anything: the phase of the intent, the rate of the reports and the variance of the attitude. What cannot
// be read there is an error when the filter needs it, not before.

#include <cstddef>
#include <cstdint>
#include <exception>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/dictionary.hpp"
#include "aerodt/engine/contracts/sensor_packet.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/uam_alignment.hpp"

namespace aerodt::communication::python {

namespace contracts = engine::contracts;

// `record.get('aligned_sensors', record['packet']['sensors'])`.
inline py::handle SensorsOf(py::handle record) {
  const py::handle sent = Member<"sensors">(Member<"packet">(record));
  const py::handle aligned = MemberIf<"aligned_sensors">(record);
  return aligned ? aligned : sent;
}

inline py::handle CheckedDict(py::handle value) {
  if (!PyDict_Check(value.ptr())) throw py::type_error("a record expected");
  return value;
}

// A number, or nothing.
inline std::optional<double> RealIf(py::handle value) {
  try {
    return Real(value);
  } catch (const py::error_already_set&) {
    return std::nullopt;
  }
}

// The name of a phase: of none when it is no text, and nothing when it is a list or a dictionary, which cannot be looked up.
inline std::optional<std::string> PhaseIf(py::handle value) {
  if (PyList_Check(value.ptr()) || PyDict_Check(value.ptr())) return std::nullopt;
  return std::string(TextIf(value).value_or(""));
}

inline void ReadSample(py::handle sensor, contracts::SensorSample& sample) {
  Read(Member<"sample_time">(sensor), sample.sample_time);
  // Only a plain number is a time of the emulator's clock.
  const py::handle monotonic = MemberIf<"sample_monotonic_s">(sensor);
  if (monotonic && (PyFloat_CheckExact(monotonic.ptr()) || PyLong_CheckExact(monotonic.ptr()))) {
    Read(monotonic, sample.sample_monotonic_s.emplace());
  }
  if (const py::handle profile = MemberIf<"calibration_profile">(sensor)) {
    sample.calibration_profile.emplace(TextIf(profile).value_or(""));  // what is no text names no profile
  }
}

// `uncertainty.get("attitude_variance_deg2", [0., 0., 0.])`. An angle that a short list does not reach is never compared with
// the one it was held at.
inline contracts::AhrsReading::Variance AttitudeVariance(py::handle uncertainty) {
  contracts::AhrsReading::Variance variance{};
  if (!uncertainty || !PyDict_Check(uncertainty.ptr())) return variance;
  const py::handle given = MemberIf<"attitude_variance_deg2">(uncertainty);
  if (!given) return {0.0, 0.0, 0.0};
  try {
    const Items items(given);
    for (std::size_t i = 0; i < variance.size(); ++i) {
      variance[i] = i < items.Size() ? RealIf(items[i]) : std::numeric_limits<double>::infinity();
    }
  } catch (const py::error_already_set&) {  // it has no items
  }
  return variance;
}

inline void ReadSensor(py::handle sensor, contracts::GnssReading& gnss) {
  ReadSample(sensor, gnss);
  const py::handle values = Member<"values">(sensor), uncertainty = Member<"uncertainty">(sensor);
  Read(Member<"latitude_deg">(values), gnss.latitude_deg);
  Read(Member<"longitude_deg">(values), gnss.longitude_deg);
  Read(Member<"altitude_ellipsoid_m">(values), gnss.altitude_ellipsoid_m);
  Read(Member<"velocity_ned_mps">(values), gnss.velocity_ned_mps);
  Read(Member<"position_variance_ned_m2">(uncertainty), gnss.position_variance_ned_m2);
  Read(Member<"velocity_variance_m2ps2">(uncertainty), gnss.velocity_variance_m2ps2);
}

inline void ReadSensor(py::handle sensor, contracts::AhrsReading& ahrs) {
  ReadSample(sensor, ahrs);
  const py::handle values = Member<"values">(sensor);
  Read(Member<"heading_deg">(values), ahrs.heading_deg);
  Read(Member<"pitch_deg">(values), ahrs.pitch_deg);
  Read(Member<"roll_deg">(values), ahrs.roll_deg);
  ahrs.attitude_variance_deg2 = AttitudeVariance(MemberIf<"uncertainty">(sensor));
  // Taking off a declared error writes a new variance: into something that is no dictionary it cannot.
  if (ahrs.calibration_profile) (void)MemberIf<"attitude_variance_deg2">(Member<"uncertainty">(sensor));
}

inline void ReadSensor(py::handle sensor, contracts::BarometerReading& barometer) {
  ReadSample(sensor, barometer);
  Read(Member<"altitude_ellipsoid_m">(Member<"values">(sensor)), barometer.altitude_ellipsoid_m);
  Read(Member<"altitude_variance_m2">(Member<"uncertainty">(sensor)), barometer.altitude_variance_m2);
}

inline void ReadSensor(py::handle sensor, contracts::ImuReading& imu) {
  ReadSample(sensor, imu);
  Read(Member<"angular_rate_radps">(Member<"values">(sensor)), imu.angular_rate_radps);
}

// What the filter needs of the aircraft's own report. What the picture shows of it: ReadShown().
inline void ReadSensor(py::handle sensor, contracts::VehicleReading& vehicle) {
  ReadSample(sensor, vehicle);
  if (const py::handle values = MemberIf<"values">(sensor)) {
    if (const py::handle phase = MemberIf<"flight_phase">(values)) vehicle.flight_phase.emplace(TextIf(phase).value_or(""));
    const py::handle grounded = MemberIf<"grounded">(values);
    vehicle.grounded = grounded && grounded.ptr() == Py_True;
  }
}

// An empty sensor counts as one that has not reported.
inline contracts::SensorReadings ReadingsOf(py::handle sensors) {
  contracts::SensorReadings readings;
  if (const py::handle sensor = MemberIf<"gnss">(sensors); Truthy(sensor)) ReadSensor(sensor, readings.gnss.emplace());
  if (const py::handle sensor = MemberIf<"ahrs">(sensors); Truthy(sensor)) ReadSensor(sensor, readings.ahrs.emplace());
  if (const py::handle sensor = MemberIf<"barometer">(sensors); Truthy(sensor)) {
    ReadSensor(sensor, readings.barometer.emplace());
  }
  if (const py::handle sensor = MemberIf<"imu">(sensors); Truthy(sensor)) ReadSensor(sensor, readings.imu.emplace());
  if (const py::handle sensor = MemberIf<"vehicle">(sensors); Truthy(sensor)) ReadSensor(sensor, readings.vehicle.emplace());
  return readings;
}

// `packet["operations"]["ground_waiting"]`.
inline bool GroundWaitingOf(py::handle packet) {
  const py::handle operations = MemberIf<"operations">(packet);
  if (!Truthy(operations)) return false;
  const py::handle waiting = MemberIf<"ground_waiting">(operations);
  return waiting && waiting.ptr() == Py_True;
}

// Everything but the identity of the aircraft, which is only read to compare it with an earlier state.
inline contracts::ReceivedSensors ReceivedFrom(py::handle record) {
  contracts::ReceivedSensors received;
  received.calibration_applied = Truthy(MemberIf<"calibration_applied">(record));
  received.readings = ReadingsOf(SensorsOf(record));
  if (const py::handle offset = MemberIf<"clock_offset_s">(record)) Read(offset, received.clock_offset_s);
  if (const py::handle uncertainty = MemberIf<"clock_uncertainty_s">(record)) Read(uncertainty, received.clock_uncertainty_s);
  const py::handle packet = Member<"packet">(record);
  if (const py::handle intent = MemberIf<"intent">(packet)) {
    if (const py::handle phase = MemberIf<"phase">(intent)) received.intent_phase = PhaseIf(phase);
  }
  if (const py::handle deck = MemberIf<"surface_reference">(packet); Truthy(deck)) {
    Read(Member<"altitude_m">(deck), received.deck_altitude_m);
  }
  received.ground_waiting = GroundWaitingOf(packet);
  if (const py::handle rate = MemberIf<"report_hz">(packet)) received.report_hz = RealIf(rate);
  return received;
}

// The settings a calculation begins with, changed by those an operator chose. None and {} change nothing.
inline models::AlignmentSettings ChosenSettings(const models::AlignmentSettings& defaults, py::handle settings) {
  return Truthy(settings) ? defaults.With(GivenSettings(settings)) : defaults;
}

// What the picture shows of the aircraft's own report, `sensor["values"]`: the phase as it was written, or nothing, how its
// rotors stand and what its actuators measured.
inline contracts::VehicleReading ShownOf(py::handle values) {
  contracts::VehicleReading shown;
  const auto read = [](py::handle given, auto& value) {
    if (given && !given.is_none()) Read(given, value.emplace());
  };
  read(MemberIf<"flight_phase">(values), shown.flight_phase);
  read(MemberIf<"tilt_deg">(values), shown.tilt_deg);
  read(MemberIf<"rotor_radps">(values), shown.rotor_radps);
  if (const py::handle actuators = MemberIf<"actuator_observation">(values); actuators && !actuators.is_none()) {
    shown.actuator_observation = contracts::ActuatorObservation::FromRecord(ToJson(actuators));
  }
  return shown;
}

// `packet["surface_reference"]`, nothing when it is not standing on a deck.
inline std::optional<contracts::SurfaceReference> DeckOf(py::handle packet) {
  const py::handle deck = MemberIf<"surface_reference">(packet);
  if (!Truthy(deck)) return std::nullopt;
  contracts::SurfaceReference reference;
  Read(Member<"vertiport_id">(deck), reference.vertiport_id);
  Read(Member<"altitude_m">(deck), reference.altitude_m);
  return reference;
}

// `packet["operations"]["instruction"]["action"]` when it is one the picture shows.
inline std::optional<std::string> GroundActionOf(py::handle packet) {
  const py::handle operations = MemberIf<"operations">(packet);
  if (!Truthy(operations)) return std::nullopt;
  const py::handle instruction = MemberIf<"instruction">(operations);
  if (!Truthy(instruction)) return std::nullopt;
  const py::handle action = MemberIf<"action">(instruction);
  const auto text = action ? TextIf(action) : std::nullopt;
  if (text != "ground_wait" && text != "ground_taxi") return std::nullopt;
  return std::string(*text);
}

// The route the aircraft still has to fly, with the limits its sender flies by. The entity and its time are left open.
inline contracts::UamPredictionIntent RouteOf(py::handle packet) {
  contracts::UamPredictionIntent route;
  const py::handle intent = Member<"intent">(packet);
  const Items points(Member<"waypoints">(intent));
  route.waypoints.reserve(points.Size());
  for (std::size_t i = 0; i < points.Size(); ++i) {
    auto& point = route.waypoints.emplace_back();
    Read(Member<"start">(points[i]), point.start);
    Read(Member<"end">(points[i]), point.end);
    Read(Member<"speed_mps">(points[i]), point.speed_mps);
    Read(Member<"phase">(points[i]), point.phase);
  }
  Read(Member<"mission_id">(packet), route.mission_id);
  // Nobody checked the phase: what is no text names none.
  if (const py::handle phase = Member<"phase">(intent); PyUnicode_Check(phase.ptr())) Read(phase, route.phase);
  route.target_index = static_cast<std::int64_t>(Real(Member<"target_index">(intent)));
  if (const py::handle policy = MemberIf<"policy">(intent)) {
    const auto read = [](py::handle given, double& value) {
      if (given) value = Real(given);
    };
    read(MemberIf<"max_speed_mps">(policy), route.max_speed_mps);
    read(MemberIf<"climb_rate_mps">(policy), route.climb_rate_mps);
    read(MemberIf<"descent_rate_mps">(policy), route.descent_rate_mps);
    read(MemberIf<"landing_rate_mps">(policy), route.landing_rate_mps);
    read(MemberIf<"approach_horizontal_speed_mps">(policy), route.approach_speed_mps);
    read(MemberIf<"hold_speed_mps">(policy), route.hold_speed_mps);
    read(MemberIf<"approach_brake_mps2">(policy), route.brake_mps2);
    read(MemberIf<"reverse_speed_mps">(policy), route.reverse_speed_mps);
    read(MemberIf<"reverse_transition_s">(policy), route.reverse_transition_s);
    read(MemberIf<"reverse_margin_m">(policy), route.reverse_margin_m);
    read(MemberIf<"wing_recover_mps">(policy), route.wing_recover_mps);
  }
  return route;
}

// What `read()` answers, or the error it ended with, kept without anything of Python in it. At the border it becomes the same
// kind of Python error again.
template <typename Value, typename Reader>
[[nodiscard]] contracts::Unchecked<Value> ReadLater(Reader&& read) {
  using foundation::records::Problem;
  using foundation::records::ProblemKind;
  try {
    return contracts::Unchecked<Value>(Value(read()));
  } catch (const py::error_already_set& error) {
    if (error.matches(PyExc_KeyError)) {
      const py::tuple arguments = error.value().attr("args");
      return contracts::Unchecked<Value>(std::make_exception_ptr(
          foundation::records::MissingField(arguments.empty() ? std::string() : std::string(py::str(arguments[0])))));
    }
    if (error.matches(PyExc_ValueError)) {
      return contracts::Unchecked<Value>(std::make_exception_ptr(Problem(ProblemKind::kValue, py::str(error.value()))));
    }
  } catch (const py::value_error& error) {
    return contracts::Unchecked<Value>(std::make_exception_ptr(Problem(ProblemKind::kValue, error.what())));
  } catch (const py::type_error&) {
  } catch (const foundation::records::RecordError&) {
    return contracts::Unchecked<Value>(std::current_exception());
  }
  return contracts::Unchecked<Value>(std::make_exception_ptr(std::bad_optional_access()));  // a TypeError
}

inline contracts::SensorReport ReportOf(std::string_view name, py::handle sensor) {
  contracts::SensorReport report;
  report.name = name;
  Read(Member<"sample_time">(sensor), report.sample_time);
  Read(Member<"sequence">(sensor), report.sequence);
  report.reading = ReadLater<contracts::SensorReading>([&]() -> contracts::SensorReading {
    const auto read = [&](auto reading) {
      ReadSensor(sensor, reading);
      return reading;
    };
    if (name == contracts::GnssReading::kSensorId) return read(contracts::GnssReading());
    if (name == contracts::AhrsReading::kSensorId) return read(contracts::AhrsReading());
    if (name == contracts::BarometerReading::kSensorId) return read(contracts::BarometerReading());
    if (name == contracts::ImuReading::kSensorId) return read(contracts::ImuReading());
    if (name != contracts::VehicleReading::kSensorId) throw py::value_error("Unknown sensor");
    auto vehicle = read(contracts::VehicleReading());
    if (const py::handle values = MemberIf<"values">(sensor)) {
      auto shown = ShownOf(values);
      vehicle.flight_phase = std::move(shown.flight_phase);
      vehicle.tilt_deg = shown.tilt_deg;
      vehicle.rotor_radps = shown.rotor_radps;
      vehicle.actuator_observation = std::move(shown.actuator_observation);
    }
    return vehicle;
  });
  report.sent = ToJson(sensor);
  return report;
}

// A packet that has just arrived.
inline contracts::SensorPacket PacketOf(const py::dict& given) {
  using foundation::records::Json;
  contracts::SensorPacket packet;
  Read(Member<"process_id">(given), packet.process_id);
  Read(Member<"source_started_at">(given), packet.source_started_at);
  Read(Member<"aircraft_id">(given), packet.aircraft_id);
  Read(Member<"sequence">(given), packet.sequence);
  Read(Member<"mission_id">(given), packet.mission_id);
  Read(Member<"mission_started_at">(given), packet.mission_started_at);
  Read(Member<"sent_time">(given), packet.sent_time);
  if (const py::handle own = MemberIf<"aircraft_sequence">(given)) Read(own, packet.aircraft_sequence.emplace());
  if (const py::handle elapsed = MemberIf<"flight_elapsed_s">(given)) Read(elapsed, packet.flight_elapsed_s.emplace());
  for (const auto& [name, sensor] : py::reinterpret_borrow<py::dict>(CheckedDict(Member<"sensors">(given)))) {
    packet.sensors.push_back(std::make_shared<const contracts::SensorReport>(ReportOf(Text(name), sensor)));
  }
  if (const py::handle intent = MemberIf<"intent">(given)) {
    if (const py::handle phase = MemberIf<"phase">(intent)) packet.intent_phase = PhaseIf(phase);
  }
  if (const py::handle rate = MemberIf<"report_hz">(given)) packet.report_hz = RealIf(rate);
  if (const py::handle deck = MemberIf<"surface_reference">(given); Truthy(deck)) {
    Read(Member<"altitude_m">(deck), packet.deck_altitude_m);
  }
  packet.deck = ReadLater<std::optional<contracts::SurfaceReference>>([&] { return DeckOf(given); });
  packet.ground_waiting = GroundWaitingOf(given);
  packet.ground_action = GroundActionOf(given);
  packet.route = ReadLater<contracts::UamPredictionIntent>([&] { return RouteOf(given); });

  Json::Record sent;
  for (const auto& [key, value] : given) {
    const std::string_view name = Text(key);
    if (name == "sensors") {
      sent.Append(std::string(name), Json(Json::Record()));
    } else if (name == "samples") {
      packet.samples = ToJson(value);
      sent.Append(std::string(name), Json(Json::List()));
    } else {
      sent.Append(std::string(name), ToJson(value));
    }
  }
  packet.sent = Json(std::move(sent));
  return packet;
}

}  // namespace aerodt::communication::python
