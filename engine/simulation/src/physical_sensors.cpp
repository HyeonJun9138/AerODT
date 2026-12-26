#include "aerodt/engine/simulation/physical_sensors.hpp"

#include <cmath>
#include <cstddef>
#include <utility>

#include "aerodt/engine/simulation/physical_sensor_bias.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::numeric::FloorModulo;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;

constexpr double kGravityMps2 = 9.80665;

[[nodiscard]] SensorSchedule ScheduleOf(const Json& sensor) {
  return {sensor.At("hz").AsNumber(), sensor.At("dropout").AsReal()};
}

// What an ideal IMU on the aircraft would measure.
struct BodyMotion {
  std::array<double, 3> force_mps2{};
  std::array<double, 3> rates_radps{};
};

// From two observations `dt` seconds apart; an aircraft seen for the first time does not accelerate or turn.
[[nodiscard]] BodyMotion BodyMotionOf(const ObservedAircraft& now, const ObservedAircraft& before, double dt) {
  std::array<double, 3> acceleration{};
  std::array<double, 3> turning{};  // roll, pitch, heading
  if (dt > 0) {
    for (std::size_t i = 0; i < 3; ++i) acceleration[i] = (now.velocity_ned_mps[i] - before.velocity_ned_mps[i]) / dt;
    const auto rate = [dt](double angle, double last) { return Radians(FloorModulo(angle - last + 180, 360.0) - 180) / dt; };
    turning = {rate(now.roll_deg, before.roll_deg), rate(now.pitch_deg, before.pitch_deg),
               rate(now.heading_deg, before.heading_deg)};
  }
  const double r = Radians(now.roll_deg);
  const double p = Radians(now.pitch_deg);
  const auto [rr, pr, yr] = turning;
  acceleration[2] -= kGravityMps2;  // the specific force is what is left without gravity
  return {BodyFromNed(acceleration, now.roll_deg, now.pitch_deg, now.heading_deg),
          {rr - yr * std::sin(p), pr * std::cos(r) + yr * std::sin(r) * std::cos(p),
           -pr * std::sin(r) + yr * std::cos(r) * std::cos(p)}};
}

}  // namespace

std::array<double, 3> BodyFromNed(const std::array<double, 3>& vector, double roll_deg, double pitch_deg, double yaw_deg) {
  const double r = Radians(roll_deg), p = Radians(pitch_deg), y = Radians(yaw_deg);
  const double cr = std::cos(r), sr = std::sin(r);
  const double cp = std::cos(p), sp = std::sin(p);
  const double cy = std::cos(y), sy = std::sin(y);
  const auto [n, e, d] = vector;
  return {cp * cy * n + cp * sy * e - sp * d,
          (sr * sp * cy - cr * sy) * n + (sr * sp * sy + cr * cy) * e + sr * cp * d,
          (cr * sp * cy + sr * sy) * n + (cr * sp * sy - sr * cy) * e + cr * cp * d};
}

PhysicalSensorModel PhysicalSensorModel::FromRecord(const Json& model) {
  PhysicalSensorModel result;
  const Json& gnss = model.At("gnss");
  static_cast<SensorSchedule&>(result.gnss) = ScheduleOf(gnss);
  for (std::size_t i = 0; i < 3; ++i) result.gnss.position_sigma_m[i] = gnss.At("position_sigma_m").At(i).AsReal();
  result.gnss.velocity_sigma_mps = gnss.At("velocity_sigma_mps").AsReal();
  result.gnss.bias_sigma_m = gnss.At("bias_sigma_m").AsReal();
  const Json& ahrs = model.At("ahrs");
  static_cast<SensorSchedule&>(result.ahrs) = ScheduleOf(ahrs);
  result.ahrs.sigma_deg = ahrs.At("sigma_deg").AsReal();
  const Json& barometer = model.At("barometer");
  static_cast<SensorSchedule&>(result.barometer) = ScheduleOf(barometer);
  result.barometer.sigma_m = barometer.At("sigma_m").AsReal();
  result.barometer.bias_sigma_m = barometer.At("bias_sigma_m").AsReal();
  const Json& imu = model.At("imu");
  static_cast<SensorSchedule&>(result.imu) = ScheduleOf(imu);
  result.imu.accel_sigma_mps2 = imu.At("accel_sigma_mps2").AsReal();
  result.imu.gyro_sigma_radps = imu.At("gyro_sigma_radps").AsReal();
  result.vehicle = ScheduleOf(model.At("vehicle"));
  return result;
}

PhysicalSensors::PhysicalSensors(const PhysicalSensorModel& model, models::KnownBias known_bias, std::int64_t seed,
                                 models::SensorProfile profile)
    : model_(model), known_bias_(std::move(known_bias)), profile_(profile), random_(seed) {
  for (double& bias : gnss_bias_m_) bias = random_.Gauss(0, model_.gnss.bias_sigma_m);
  barometer_bias_m_ = random_.Gauss(0, model_.barometer.bias_sigma_m);
}

void PhysicalSensors::UseProfile(models::SensorProfile profile) {
  if (profile == profile_) return;
  profile_ = profile;
  latest_ = {};
  for (Clock* const clock : {&clocks_.gnss, &clocks_.ahrs, &clocks_.barometer, &clocks_.imu, &clocks_.vehicle}) {
    clock->due_s = 0.0;
  }
}

PhysicalSensors::Sequence PhysicalSensors::Counted() const {
  return {clocks_.gnss.sequence, clocks_.ahrs.sequence, clocks_.barometer.sequence, clocks_.imu.sequence,
          clocks_.vehicle.sequence};
}

// Whether a reading is due now and arrives. One that is due counts, lost or not. The demonstration of the known error loses
// nothing by chance, and draws no number for it.
bool PhysicalSensors::Arrives(Clock& clock, const SensorSchedule& schedule, double elapsed_s, bool blocked) {
  if (elapsed_s + 1e-7 < clock.due_s) return false;
  clock.due_s = (std::floor((elapsed_s + 1e-7) * schedule.hz) + 1) / schedule.hz;
  ++clock.sequence;
  if (blocked) return false;
  return profile_ == models::SensorProfile::kKnownBias || !(random_.Random() < schedule.dropout);
}

contracts::GnssReading PhysicalSensors::NoisyGnss(const ObservedAircraft& aircraft) {
  const PhysicalSensorModel::Gnss& model = model_.gnss;
  std::array<double, 3> noise{};
  for (std::size_t i = 0; i < 3; ++i) noise[i] = random_.Gauss(0, model.position_sigma_m[i]) + gnss_bias_m_[i];
  contracts::GnssReading reading;
  reading.latitude_deg = aircraft.latitude_deg + noise[0] / 111320;
  reading.longitude_deg = aircraft.longitude_deg + noise[1] / (111320 * std::cos(Radians(aircraft.latitude_deg)));
  reading.altitude_ellipsoid_m = aircraft.altitude_m - noise[2];
  for (std::size_t i = 0; i < 3; ++i) {
    reading.velocity_ned_mps[i] = aircraft.velocity_ned_mps[i] + random_.Gauss(0, model.velocity_sigma_mps);
    reading.position_variance_ned_m2[i] = model.position_sigma_m[i] * model.position_sigma_m[i] + Power(model.bias_sigma_m, 2);
  }
  reading.velocity_variance_m2ps2.fill(Power(model.velocity_sigma_mps, 2));
  return reading;
}

contracts::AhrsReading PhysicalSensors::NoisyAhrs(const ObservedAircraft& aircraft) {
  const double sigma = model_.ahrs.sigma_deg;
  contracts::AhrsReading reading;
  reading.heading_deg = FloorModulo(aircraft.heading_deg + random_.Gauss(0, sigma), 360.0);
  reading.pitch_deg = aircraft.pitch_deg + random_.Gauss(0, sigma);
  reading.roll_deg = aircraft.roll_deg + random_.Gauss(0, sigma);
  reading.attitude_variance_deg2.fill(Power(sigma, 2));
  return reading;
}

contracts::BarometerReading PhysicalSensors::NoisyBarometer(const ObservedAircraft& aircraft) {
  const PhysicalSensorModel::Barometer& model = model_.barometer;
  contracts::BarometerReading reading;
  reading.altitude_ellipsoid_m = aircraft.altitude_m + barometer_bias_m_ + random_.Gauss(0, model.sigma_m);
  reading.pressure_pa = models::PressureAt(reading.altitude_ellipsoid_m);
  reading.altitude_method = "emulated datum-calibrated barometric altitude";
  reading.altitude_variance_m2 = Power(model.sigma_m, 2) + Power(model.bias_sigma_m, 2);
  return reading;
}

contracts::ImuReading PhysicalSensors::NoisyImu(const std::array<double, 3>& force, const std::array<double, 3>& rates) {
  const PhysicalSensorModel::Imu& model = model_.imu;
  contracts::ImuReading reading;
  for (std::size_t i = 0; i < 3; ++i) reading.specific_force_mps2[i] = force[i] + random_.Gauss(0, model.accel_sigma_mps2);
  for (std::size_t i = 0; i < 3; ++i) reading.angular_rate_radps[i] = rates[i] + random_.Gauss(0, model.gyro_sigma_radps);
  reading.accel_variance_m2ps4.fill(Power(model.accel_sigma_mps2, 2));
  reading.gyro_variance_rad2ps2.fill(Power(model.gyro_sigma_radps, 2));
  return reading;
}

std::vector<contracts::SensorReading> PhysicalSensors::Sample(const ObservedAircraft& aircraft, double elapsed_s, double utc_s,
                                                              const std::optional<std::string>& flight_phase) {
  const BodyMotion motion = before_ ? BodyMotionOf(aircraft, before_->aircraft, elapsed_s - before_->elapsed_s)
                                    : BodyMotionOf(aircraft, aircraft, 0.0);
  const bool demonstration = profile_ == models::SensorProfile::kKnownBias;
  std::vector<contracts::SensorReading> readings;
  const auto report = [&](auto& latest, auto reading, const Clock& clock, const SensorSchedule& schedule) {
    reading.sequence = clock.sequence;
    reading.sample_time = utc_s;
    reading.sample_monotonic_s = elapsed_s;
    reading.nominal_hz = schedule.hz;
    if (demonstration) reading.calibration_profile = known_bias_.model_id;
    latest = reading;
    readings.emplace_back(std::move(reading));
  };
  // The demonstration replaces the noisy values; their noise is drawn all the same.
  if (Arrives(clocks_.gnss, model_.gnss, elapsed_s, elapsed_s < gnss_outage_until_s_)) {
    contracts::GnssReading reading = NoisyGnss(aircraft);
    report(latest_.gnss, demonstration ? BiasedGnss(aircraft, known_bias_) : std::move(reading), clocks_.gnss, model_.gnss);
  }
  if (Arrives(clocks_.ahrs, model_.ahrs, elapsed_s, false)) {
    contracts::AhrsReading reading = NoisyAhrs(aircraft);
    report(latest_.ahrs, demonstration ? BiasedAhrs(aircraft, known_bias_) : std::move(reading), clocks_.ahrs, model_.ahrs);
  }
  if (Arrives(clocks_.barometer, model_.barometer, elapsed_s, false)) {
    contracts::BarometerReading reading = NoisyBarometer(aircraft);
    report(latest_.barometer, demonstration ? BiasedBarometer(aircraft, known_bias_) : std::move(reading), clocks_.barometer,
           model_.barometer);
  }
  if (Arrives(clocks_.imu, model_.imu, elapsed_s, false)) {
    contracts::ImuReading reading = NoisyImu(motion.force_mps2, motion.rates_radps);
    report(latest_.imu, demonstration ? ExactImu(motion.force_mps2, motion.rates_radps, known_bias_) : std::move(reading),
           clocks_.imu, model_.imu);
  }
  if (Arrives(clocks_.vehicle, model_.vehicle, elapsed_s, false)) {
    contracts::VehicleReading reading;
    reading.flight_phase = flight_phase;
    reading.tilt_deg = aircraft.tilt_deg;
    reading.rotor_radps = aircraft.rotor_radps;
    reading.grounded = aircraft.grounded;
    reading.route_target_index = aircraft.route_target_index;
    reading.actuator_observation = aircraft.actuator_observation;
    report(latest_.vehicle, std::move(reading), clocks_.vehicle, model_.vehicle);
  }
  before_ = Before{elapsed_s, aircraft};
  return readings;
}

}  // namespace aerodt::engine::simulation
