#pragma once

// What the sensors of one aircraft reported: measured or emulated on the sending side, received by the twin.
//
// Navigation is NED, the body FRD. A reading keeps the time and the number its sensor gave it for as long as it is held and
// wherever it is corrected: holding an earlier observation never makes it a new one. None of it is the true state of an
// aircraft, and the receiver never sees that.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <variant>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/engine/contracts/field.hpp"

namespace aerodt::engine::contracts {

// What every reading has.
struct SensorSample {
  std::int64_t sequence{};
  double sample_time{};                      // UTC seconds by the sender's clock
  std::optional<double> sample_monotonic_s;  // seconds of flight, from an emulator that runs at its own speed
  Number nominal_hz;
  std::optional<std::string> calibration_profile;  // the known error the sensor declares (models/sensor_calibration)
};

// Each kind of sensor with the names it has in a packet.
struct GnssReading : SensorSample {
  static constexpr std::string_view kSensorId = "gnss";
  static constexpr std::string_view kFrame = "WGS84_ellipsoid/NED";
  static constexpr std::string_view kUnits = "deg,m,m/s";

  double latitude_deg{};
  double longitude_deg{};
  double altitude_ellipsoid_m{};
  std::array<double, 3> velocity_ned_mps{};
  std::int64_t fix_type{3};
  std::int64_t satellites{18};
  std::array<double, 3> position_variance_ned_m2{};
  std::array<double, 3> velocity_variance_m2ps2{};
};

struct AhrsReading : SensorSample {
  static constexpr std::string_view kSensorId = "ahrs";
  static constexpr std::string_view kFrame = "body_FRD_to_NED";
  static constexpr std::string_view kUnits = "deg";

  double heading_deg{};
  double pitch_deg{};
  double roll_deg{};
  // Nothing where a packet has something else than a number: nobody checks this one on the way in (see ReceivedSensors).
  using Variance = std::array<std::optional<double>, 3>;
  Variance attitude_variance_deg2{0.0, 0.0, 0.0};  // heading, pitch, roll
};

struct BarometerReading : SensorSample {
  static constexpr std::string_view kSensorId = "barometer";
  static constexpr std::string_view kFrame = "WGS84_ellipsoid_calibrated";
  static constexpr std::string_view kUnits = "m,Pa";

  double altitude_ellipsoid_m{};
  double pressure_pa{};
  std::string altitude_method;
  double altitude_variance_m2{};
};

struct ImuReading : SensorSample {
  static constexpr std::string_view kSensorId = "imu";
  static constexpr std::string_view kFrame = "body_FRD";
  static constexpr std::string_view kUnits = "m/s^2,rad/s";

  std::array<double, 3> specific_force_mps2{};
  std::array<double, 3> angular_rate_radps{};
  std::array<double, 3> accel_variance_m2ps4{};
  std::array<double, 3> gyro_variance_rad2ps2{};
};

// What the aircraft says about itself.
struct VehicleReading : SensorSample {
  static constexpr std::string_view kSensorId = "vehicle";
  static constexpr std::string_view kFrame = "onboard_report";
  static constexpr std::string_view kUnits = "deg,rad/s";

  // Nothing where it does not report one.
  std::optional<std::string> flight_phase;
  std::optional<Number> tilt_deg;
  std::optional<Number> rotor_radps;
  bool grounded{false};
  std::int64_t route_target_index{};
  SharedPart<ActuatorObservation> actuator_observation;
};

using SensorReading = std::variant<GnssReading, AhrsReading, BarometerReading, ImuReading, VehicleReading>;

// The newest reading of every sensor that has reported.
struct SensorReadings {
  std::optional<GnssReading> gnss;
  std::optional<AhrsReading> ahrs;
  std::optional<BarometerReading> barometer;
  std::optional<ImuReading> imu;
  std::optional<VehicleReading> vehicle;
};

// What the receiver holds of one aircraft when the twin asks for its state.
//
// The receiver checks a packet, but not all of it. `intent_phase`, `report_hz` and the variance of the attitude are nothing
// when the packet has something there that cannot be read. That is no error until a calculation needs the field: then
// std::bad_optional_access.
struct ReceivedSensors {
  std::string aircraft_id;
  std::int64_t continuity{};  // another number for every flight: nothing is carried over from one to the next
  SensorReadings readings;
  bool calibration_applied{false};  // the known errors have already been taken off the readings
  double clock_offset_s{0.0};       // to add to a time of the sender
  Number clock_uncertainty_s{0};
  std::optional<std::string> intent_phase{""};  // the phase its mission is in, for a vehicle that does not report one
  std::optional<double> deck_altitude_m;        // of the vertiport it stands on, in the simulation's own datum
  bool ground_waiting{false};                   // it was told to wait on the ground
  std::optional<double> report_hz{10.0};
};

}  // namespace aerodt::engine::contracts
