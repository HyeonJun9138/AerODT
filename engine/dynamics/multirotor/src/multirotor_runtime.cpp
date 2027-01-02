#include "aerodt/engine/dynamics/multirotor/multirotor_runtime.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::multirotor {
namespace {

using contracts::VelocityCommand;
using contracts::WindVelocity;
using foundation::math::Vector3;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::RoundToInteger;
using foundation::records::Json;

constexpr double kSettleS = 0.5;
constexpr double kNanosecondsPerSecond = 1e9;
constexpr double kLongestStepS = 30.0;
constexpr double kFastestCommandMps = 100.0;
constexpr double kFastestTurnDegS = 720.0;

// The pilot layer.
constexpr double kHoldGain = 0.65;  // per second
constexpr double kHoldLimitMps = 1.5;
constexpr double kHeightHoldLimitMps = 0.85;
constexpr double kLeadShare = 0.8;  // of the acceleration within the response time, added to the shaped velocity

[[nodiscard]] std::array<double, 2> WithinLength(double x, double y, double length) {
  const double norm = Hypot(x, y);
  if (norm <= length || norm == 0.0) return {x, y};
  return {x * length / norm, y * length / norm};
}

[[nodiscard]] double Slewed(double value, double target, double most) {
  return value + MaxOf(-most, MinOf(most, target - value));
}

[[nodiscard]] Vector3 VectorOf(const WindVelocity& wind) { return {wind[0], wind[1], wind[2]}; }
[[nodiscard]] WindVelocity PartsOf(const Vector3& wind) { return {wind.x, wind.y, wind.z}; }

[[nodiscard]] runtime::GustProfile GustsNamed(const std::string& profile) {
  const auto gusts = runtime::GustProfileNamed(profile);
  if (!gusts) throw std::invalid_argument("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.");
  return *gusts;
}

void RequireInBounds(const VelocityCommand& command, double elapsed_s) {
  const auto& [north, east, climb, yaw_rate] = command;
  const bool finite = std::isfinite(north) && std::isfinite(east) && std::isfinite(climb) && std::isfinite(yaw_rate) &&
                      std::isfinite(elapsed_s);
  if (!finite || !(0.0 <= elapsed_s && elapsed_s <= kLongestStepS) ||
      std::sqrt(north * north + east * east + climb * climb) > kFastestCommandMps || std::abs(yaw_rate) > kFastestTurnDegS) {
    throw std::invalid_argument("Drone command outside native bounds.");
  }
}

}  // namespace

MultirotorRuntime::MultirotorRuntime(std::shared_ptr<MultirotorPlant> plant,
                                     std::shared_ptr<control::MultirotorController> controller, const FlightStart& start)
    : plant_(std::move(plant)),
      controller_(std::move(controller)),
      airframe_(plant_->Aircraft()),
      home_(start.home),
      degree_(foundation::geodesy::DegreeLengthsAt(start.home.latitude_deg)),
      base_wind_mps_(start.wind_ned_mps),
      wind_profile_(start.wind_profile),
      wind_estimate_mps_(VectorOf(start.wind_ned_mps)),
      landed_(start.altitude_m <= 0),
      failures_seen_(airframe_->RotorCount(), false),
      failed_since_s_(airframe_->RotorCount()) {
  const Vector3 home{home_.latitude_deg, home_.longitude_deg, home_.altitude_m};
  if (!home.IsFinite() || !wind_estimate_mps_.IsFinite() || !std::isfinite(start.heading_deg) ||
      !std::isfinite(start.altitude_m) || start.altitude_m < 0) {
    throw std::invalid_argument("GPS origin, wind, heading and altitude must be finite.");
  }
  gusts_ = GustsNamed(wind_profile_);

  const Json& profile = airframe_->profile;
  const Json& response = profile.At("pilot_response");
  response_ = {.acceleration_mps2 = response.At("acceleration_mps2").AsReal(),
               .brake_mps2 = response.At("brake_mps2").AsReal(),
               .vertical_mps2 = response.At("vertical_mps2").AsReal(),
               .yaw_acceleration_deg_s2 = response.At("yaw_acceleration_deg_s2").AsReal(),
               .response_time_s = response.At("response_time_s").AsReal()};
  wind_filter_s_ = profile.At("estimator").At("wind_time_constant_s").AsReal();
  report_delay_s_ = profile.At("fault").At("report_delay_s").AsReal();
  const double step_s = plant_->StepSeconds();
  control_ticks_ = std::max<std::int64_t>(1, RoundToInteger(profile.At("control_step_s").AsReal() / step_s));
  control_step_s_ = static_cast<double>(control_ticks_) * step_s;
  step_ns_ = RoundToInteger(step_s * kNanosecondsPerSecond);

  MultirotorStart placed{.heading_deg = start.heading_deg, .velocity_ned_mps = {}, .wind_ned_mps = wind_estimate_mps_,
                         .rotor_speeds_radps = std::nullopt};
  plant_->Reset(placed);
  for (std::int64_t i = RoundToInteger(kSettleS / step_s); i > 0; --i) plant_->Step();
  datum_m_ = -plant_->Motion().position_ned_m.z;
  if (start.altitude_m > 0) {
    placed.altitude_m = start.altitude_m + datum_m_ - airframe_->CentreHeight();
    plant_->Reset(placed);
  }
  plant_->SetTime(0.0);
  ResetPilot();
}

// ---- the seat ------------------------------------------------------------------------------------------------------------

void MultirotorRuntime::RequireOpen() const {
  if (!plant_) throw std::runtime_error("Drone runtime is closed.");
}

void MultirotorRuntime::Close() {
  const std::lock_guard lock(one_at_a_time_);
  plant_.reset();
}

void MultirotorRuntime::ChargeOnDeck(double share) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  Battery& pack = plant_->Pack();
  pack.SetStateOfCharge(std::max(pack.State().soc, std::clamp(share, 0.0, 1.0)));
}

void MultirotorRuntime::SetCruise(bool enabled) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  if (enabled) throw std::invalid_argument("Cruise requires a winged VTOL.");
}

std::int64_t MultirotorRuntime::Tick() const {
  const std::lock_guard lock(one_at_a_time_);
  return tick_;
}

std::optional<contracts::AircraftWind> MultirotorRuntime::Wind() const {
  const std::lock_guard lock(one_at_a_time_);
  return contracts::AircraftWind{.ned_mps = base_wind_mps_, .local_ned_mps = std::nullopt, .profile = wind_profile_};
}

WindVelocity MultirotorRuntime::WindNow() const {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  const Vector3& wind = plant_->Wind();
  return {wind.x, wind.y, wind.z};
}

void MultirotorRuntime::SetWind(const WindVelocity& ned_mps) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  Change(ned_mps, wind_profile_);
}

void MultirotorRuntime::ChangeWind(const WindVelocity& ned_mps, const std::string& profile) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  Change(ned_mps, profile);
}

void MultirotorRuntime::TransitionWind(const WindVelocity& ned_mps, const std::string& profile) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  Change(ned_mps, profile, true);
}

void MultirotorRuntime::Change(const WindVelocity& ned_mps, const std::string& profile, bool gradual) {
  const runtime::GustProfile gusts = GustsNamed(profile);
  if (gradual) previous_wind_ = PartsOf(plant_->Wind());
  else {
    plant_->SetWind(VectorOf(ned_mps));
    previous_wind_.reset();
  }
  base_wind_mps_ = ned_mps;
  wind_profile_ = profile;
  gusts_ = gusts;
  wind_start_tick_ = tick_;
}

MultirotorRuntime::ObservationPointer MultirotorRuntime::SetFailedRotors(std::span<const int> rotors, bool seized) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  plant_->SetFailedRotors(rotors, seized);
  return Report();
}

MultirotorRuntime::ObservationPointer MultirotorRuntime::Look() {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  return Report();
}

MultirotorRuntime::ObservationPointer MultirotorRuntime::Fly(const VelocityCommand& command, double elapsed_s,
                                                             std::vector<contracts::CameraImuSample>* samples) {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  RequireInBounds(command, elapsed_s);
  remainder_ns_ += RoundToInteger(elapsed_s * kNanosecondsPerSecond);
  while (remainder_ns_ >= step_ns_) {
    if (tick_ % control_ticks_ == 0) {
      UpdateWind();
      Control(command);
    }
    plant_->Step();
    ++tick_;
    remainder_ns_ -= step_ns_;
    if (samples) {
      const MultirotorState& now = plant_->Motion();
      samples->push_back({.sequence = static_cast<std::uint64_t>(tick_),
                          .time_s = plant_->Time(),
                          .angular_velocity_radps = PartsOf(now.rates_radps),
                          .specific_force_mps2 = SpecificForce(BodyToNed(now.attitude))});
    }
  }
  return Report();
}

Json MultirotorRuntime::ModelInfo() const {
  const std::lock_guard lock(one_at_a_time_);
  RequireOpen();
  const std::size_t count = airframe_->RotorCount();
  return Json::Object({{"model", airframe_->id},
                       {"airframe", "multirotor-" + std::to_string(count)},
                       {"mass_kg", airframe_->mass_kg},
                       {"step_ns", step_ns_},
                       {"powered_rotor_count", count},
                       {"tilt_count", 0},
                       {"rotor_ids", Json::List(airframe_->rotor_ids.begin(), airframe_->rotor_ids.end())},
                       {"rotor_spin", TurningDirections(*airframe_)},
                       {"engine", plant_->EngineId()},
                       {"controller", "aerodt_multirotor"}});
}

// ---- one control sample ----------------------------------------------------------------------------------------------------

// The air at the aircraft now: the base wind, or its gusts on the simulation clock.
void MultirotorRuntime::UpdateWind() {
  if (gusts_ == runtime::GustProfile::kSteady && !previous_wind_) return;
  const double seconds = static_cast<double>(tick_ - wind_start_tick_) * plant_->StepSeconds();
  auto wind = runtime::WindAt(base_wind_mps_, gusts_, seconds);
  if (previous_wind_) {
    wind = runtime::BlendWind(*previous_wind_, wind, seconds);
    if (seconds >= runtime::kWindBlendSeconds) previous_wind_.reset();
  }
  plant_->SetWind(VectorOf(wind));
}

void MultirotorRuntime::Control(const VelocityCommand& command) {
  ReportFaults();
  if (command.climb_mps > 0) {
    landed_ = false;
  } else if (landed_ || plant_->Loads().contact_n > 0.0) {
    // A bounce as the skids take the weight must not lift the aircraft back into a hover.
    landed_ = true;
    ResetPilot();
    plant_->SetTargets(std::vector<double>(airframe_->RotorCount(), 0.0));
    return;
  }
  pilot_.yaw_rate_deg_s =
      Slewed(pilot_.yaw_rate_deg_s, command.yaw_rate_deg_s, response_.yaw_acceleration_deg_s2 * control_step_s_);
  const VelocityCommand shaped = Shape(command.north_mps, command.east_mps, command.climb_mps);
  EstimateWind();
  plant_->ReadFlow(flow_);
  const MultirotorState& now = plant_->Motion();
  plant_->SetTargets(controller_->Update({.attitude_rad = plant_->Attitude(),
                                          .rates_radps = now.rates_radps,
                                          .velocity_ned_mps = now.velocity_ned_mps,
                                          .wind_ned_mps = wind_estimate_mps_,
                                          .density_kgm3 = plant_->Density(),
                                          .rotor_axial_mps = flow_.axial_mps,
                                          .rotor_edge_mps = flow_.edge_mps,
                                          .rotor_speed_radps = now.rotor_speeds_radps,
                                          .bus_v = plant_->Pack().State().voltage_v},
                                         shaped, control_step_s_));
}

void MultirotorRuntime::ReportFaults() {
  const std::vector<bool>& failed = plant_->FailedRotors();
  std::vector<bool> reported = controller_->FailedRotors();
  for (std::size_t i = 0; i < failed.size(); ++i) {
    std::optional<double>& since = failed_since_s_[i];
    if (failed[i] != failures_seen_[i]) since = plant_->Time();
    if (since && plant_->Time() - *since >= report_delay_s_ - 1e-9) {
      reported[i] = failed[i];
      since.reset();
    }
  }
  failures_seen_ = failed;
  controller_->SetFailedRotors(reported);
}

void MultirotorRuntime::EstimateWind() {
  const double share = wind_filter_s_ > 0 ? 1.0 - std::exp(-control_step_s_ / wind_filter_s_) : 1.0;
  wind_estimate_mps_ = wind_estimate_mps_ + share * (plant_->Wind() - wind_estimate_mps_);
}

void MultirotorRuntime::ResetPilot() {
  pilot_ = {};
  controller_->ResetHeading(plant_->Attitude().z);
}

VelocityCommand MultirotorRuntime::Shape(double north, double east, double climb) {
  const Vector3 place = plant_->Motion().position_ned_m, velocity = plant_->Motion().velocity_ned_mps;
  auto& [shaped_north, shaped_east, shaped_down] = pilot_.velocity_ned_mps;
  const double change_north = north - shaped_north, change_east = east - shaped_east;
  const double rate = change_north * shaped_north + change_east * shaped_east < 0 ? response_.brake_mps2
                                                                                 : response_.acceleration_mps2;
  const auto [step_north, step_east] = WithinLength(change_north, change_east, rate * control_step_s_);
  shaped_north = shaped_north + step_north;
  shaped_east = shaped_east + step_east;
  shaped_down = Slewed(shaped_down, -climb, response_.vertical_mps2 * control_step_s_);

  const double response_s = response_.response_time_s;
  const auto [lead_north, lead_east] =
      WithinLength(north - shaped_north, east - shaped_east, rate * kLeadShare * response_s);
  if (north * north + east * east > 1e-8) {
    pilot_.hover_point_m.reset();
  } else if (!pilot_.hover_point_m && shaped_north * shaped_north + shaped_east * shaped_east < 0.01) {
    const Vector3& acceleration = plant_->Loads().acceleration_ned_mps2;
    const double speed_squared = velocity.x * velocity.x + velocity.y * velocity.y;
    if (speed_squared < 0.06 ||
        (speed_squared < 2.25 && Power(acceleration.x, 2) + Power(acceleration.y, 2) < 0.01)) {
      pilot_.hover_point_m = {place.x + velocity.x * response_s, place.y + velocity.y * response_s};
    }
  }
  std::array<double, 2> hold{};
  if (const auto& point = pilot_.hover_point_m) {
    hold = WithinLength(((*point)[0] - place.x) * kHoldGain, ((*point)[1] - place.y) * kHoldGain, kHoldLimitMps);
  }

  if (std::abs(climb) > 1e-4) {
    pilot_.held_down_m.reset();
  } else if (!pilot_.held_down_m && std::abs(shaped_down) < 0.06 && std::abs(velocity.z) < 0.16 && !Grounded()) {
    pilot_.held_down_m = place.z;
  }
  double back_down = 0.0;
  if (pilot_.held_down_m) {
    back_down = MaxOf(-kHeightHoldLimitMps, MinOf(kHeightHoldLimitMps, (*pilot_.held_down_m - place.z) * kHoldGain));
  }
  return {.north_mps = shaped_north + lead_north + hold[0],
          .east_mps = shaped_east + lead_east + hold[1],
          .climb_mps = -(shaped_down + back_down),
          .yaw_rate_deg_s = pilot_.yaw_rate_deg_s};
}

// On the skids: the ground carries weight and the aircraft is all but still.
bool MultirotorRuntime::Grounded() {
  return plant_->Loads().contact_n > 0.05 * airframe_->Weight() && plant_->Motion().velocity_ned_mps.NormSquared() < 0.25;
}

}  // namespace aerodt::engine::dynamics::multirotor
