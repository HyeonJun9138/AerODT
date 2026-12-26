#pragma once

// Scheduled synthetic sensors over native observations, never aircraft state ownership.
//
// NED navigation, FRD body axes. IMU is specific force and body angular rate; AHRS is an emulated onboard attitude
// solution, not a second raw IMU.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/engine/simulation/observed_aircraft.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/sensor_calibration.hpp"

namespace aerodt::engine::simulation {

[[nodiscard]] std::array<double, 3> BodyFromNed(const std::array<double, 3>& vector, double roll_deg, double pitch_deg,
                                                double yaw_deg);

// How often a sensor reports, and how many of its reports get lost.
struct SensorSchedule {
  contracts::Number hz;
  double dropout{};
};

// The emulated sensors of one kind of aircraft (models/packages/physical_uam_sensors).
struct PhysicalSensorModel {
  struct Gnss : SensorSchedule {
    std::array<double, 3> position_sigma_m{};
    double velocity_sigma_mps{};
    double bias_sigma_m{};
  } gnss;
  struct Ahrs : SensorSchedule {
    double sigma_deg{};
  } ahrs;
  struct Barometer : SensorSchedule {
    double sigma_m{};
    double bias_sigma_m{};
  } barometer;
  struct Imu : SensorSchedule {
    double accel_sigma_mps2{};
    double gyro_sigma_radps{};
  } imu;
  SensorSchedule vehicle;

  [[nodiscard]] static PhysicalSensorModel FromRecord(const foundation::records::Json& model);
};

// The sensors of one aircraft for one flight. The same seed gives the same readings.
class PhysicalSensors {
 public:
  PhysicalSensors(const PhysicalSensorModel& model, models::KnownBias known_bias, std::int64_t seed = 42,
                  models::SensorProfile profile = models::SensorProfile::kStochastic);

  // The readings that are due `elapsed_s` seconds into the flight and arrive, in the order GNSS, AHRS, barometer, IMU,
  // vehicle. `utc_s` is the time they are marked with.
  std::vector<contracts::SensorReading> Sample(const ObservedAircraft& aircraft, double elapsed_s, double utc_s,
                                               const std::optional<std::string>& flight_phase);

  // Gives the sensors another error. Every sensor then reports at the next sample, and counts on.
  void UseProfile(models::SensorProfile profile);
  [[nodiscard]] models::SensorProfile Profile() const { return profile_; }

  // No fix arrives before `elapsed_s`.
  void LoseGnssUntil(double elapsed_s) { gnss_outage_until_s_ = elapsed_s; }
  [[nodiscard]] double GnssOutageUntil() const { return gnss_outage_until_s_; }

  // The newest reading of every sensor since the last change of the profile.
  [[nodiscard]] const contracts::SensorReadings& Latest() const { return latest_; }

  // What a sensor is off by for the whole flight.
  [[nodiscard]] const std::array<double, 3>& GnssBias() const { return gnss_bias_m_; }
  [[nodiscard]] double BarometerBias() const { return barometer_bias_m_; }

  // How many readings were due, lost ones included.
  struct Sequence {
    std::int64_t gnss{0}, ahrs{0}, barometer{0}, imu{0}, vehicle{0};
  };
  [[nodiscard]] Sequence Counted() const;

  // The sender draws the losses and delays of its packets from the same numbers.
  [[nodiscard]] foundation::random::MersenneTwister& Random() { return random_; }

 private:
  struct Clock {
    double due_s{0.0};
    std::int64_t sequence{0};
  };
  struct Clocks {
    Clock gnss, ahrs, barometer, imu, vehicle;
  };

  [[nodiscard]] bool Arrives(Clock& clock, const SensorSchedule& schedule, double elapsed_s, bool blocked);
  [[nodiscard]] contracts::GnssReading NoisyGnss(const ObservedAircraft& aircraft);
  [[nodiscard]] contracts::AhrsReading NoisyAhrs(const ObservedAircraft& aircraft);
  [[nodiscard]] contracts::BarometerReading NoisyBarometer(const ObservedAircraft& aircraft);
  [[nodiscard]] contracts::ImuReading NoisyImu(const std::array<double, 3>& force, const std::array<double, 3>& rates);

  PhysicalSensorModel model_;
  models::KnownBias known_bias_;
  models::SensorProfile profile_;
  foundation::random::MersenneTwister random_;
  std::array<double, 3> gnss_bias_m_{};
  double barometer_bias_m_{};
  double gnss_outage_until_s_{-1.0};
  Clocks clocks_;
  contracts::SensorReadings latest_;
  struct Before {
    double elapsed_s{};
    ObservedAircraft aircraft;
  };
  std::optional<Before> before_;
};

}  // namespace aerodt::engine::simulation
