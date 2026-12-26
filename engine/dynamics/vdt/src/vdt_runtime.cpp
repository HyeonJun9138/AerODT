#include "aerodt/engine/dynamics/vdt/vdt_runtime.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <type_traits>
#include <utility>
#include <variant>

#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "vdt_runtime_parts.hpp"

namespace aerodt::engine::dynamics::vdt {

using control::kRotorCount;
using foundation::math::Vector3;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::records::Json;
using runtime::kGearCount;

namespace {

constexpr double kSettleS = 1.5;
constexpr double kUprightDeg = 90.0;
constexpr double kWingBorneTiltDeg = 85.0;

// The order of the law and of the screens. Another installation has to be mapped before that delivery can fly.
[[nodiscard]] bool IsKp2(const std::vector<RotorInstallation>& rotors) {
  if (rotors.size() != kRotorCount) return false;
  const bool front = rotors[0].tiltable && rotors[0].tilt_actuator == "tilt_R" && rotors[2].tiltable &&
                     rotors[2].tilt_actuator == "tilt_L";
  return front && !rotors[1].tiltable && !rotors[3].tiltable && std::ranges::all_of(rotors, [](const auto& rotor) {
           return rotor.yaw_deg == 0.0 && rotor.pitch_deg == kUprightDeg;
         });
}

[[nodiscard]] constexpr bool IsRear(std::size_t rotor) { return rotor % 2 == 1; }

// How far each wheel is pressed into the ground.
[[nodiscard]] std::array<double, kGearCount> CompressionsOf(const Plant& plant) {
  const BodyMotion& motion = plant.Dynamics().Body().Readings().motion;
  const double roll = motion.attitude_rad.x, pitch = motion.attitude_rad.y;
  const Vector3 down{-std::sin(pitch), std::sin(roll) * std::cos(pitch), std::cos(roll) * std::cos(pitch)};
  std::array<double, kGearCount> compressions{};
  for (std::size_t i = 0; i < kGearCount; ++i) {
    const Vector3& arm = plant.Aircraft().wheels[i].position_body_m;
    compressions[i] = MaxOf(0.0, motion.position_ned_m.z + (down.x * arm.x + down.y * arm.y + down.z * arm.z));
  }
  return compressions;
}

[[nodiscard]] runtime::Kp2FlightSetup SetupOf(std::string identifier, Json profile, const VdtStand& stand, const Plant& plant,
                                              std::shared_ptr<const DeliveredAircraft> aircraft) {
  return {.identifier = std::move(identifier),
          .powertrain = runtime::Kp2Powertrain::kVdt,
          .aircraft = std::move(aircraft),
          .profile = std::move(profile),
          .dt_s = plant.StepSeconds(),
          .datum_m = stand.datum_m,
          .reference_shift_chords = 0.0};
}

// Degrees per second. Throws std::invalid_argument for a motion that is none.
[[nodiscard]] double SurfaceRateDegS(const Json& profile) {
  const Json& motion = profile.At("surface_motion");
  const double rate = motion.At("rate_deg_s").AsReal();
  const Json& ratio = motion.At("load_ratio");
  const double low = ratio.At(0).AsReal(), high = ratio.At(1).AsReal();
  if (!(0 < rate && rate < std::numeric_limits<double>::infinity()) || !(0 <= low && low < high && high <= 1)) {
    throw std::invalid_argument("VDT 조종면의 작동 속도와 동압에 따른 가동 범위를 확인하세요.");
  }
  return rate;
}

}  // namespace

VdtStand StandOnWheels(Plant& plant, const DeliveredAircraft& aircraft, const VdtPlacement& placement) {
  if (!IsKp2(plant.Aircraft().rotors) || plant.Aircraft().wheels.size() != kGearCount) {
    throw std::invalid_argument("KP-2 로터 배치와 틸트 축을 확인하세요.");
  }
  plant.UseHubFlow(aircraft.span_m + 1.5 * aircraft.rotor_diameter_m, aircraft.rotor_diameter_m);
  plant.Dynamics().Body().SetRateAxisBlend(aircraft.incidence_blend);
  // The centre of gravity as high as its lowest wheel reaches down, a little above, and left to settle.
  const auto& [north, east, down] = placement.wind_mps;
  plant.Reset({.altitude_m = aircraft.clearance_m + 0.02,
               .heading_deg = placement.heading_deg,
               .wind_ned_mps = {north, east, down},
               .home = placement.home});
  const Battery* const battery = plant.Dynamics().Propulsion().SharedBattery();
  if (battery == nullptr) throw std::invalid_argument("KP-2 배터리 정의를 확인하세요.");
  VdtStand stand{.placement = placement, .resting_bus_v = battery->Readings().voltage_v};
  const ActuatorCommands idle{.tilt_deg = {kUprightDeg, kUprightDeg}, .shared_blade_pitch_deg = aircraft.blade_min_deg};
  const std::int64_t steps = foundation::numeric::RoundToInteger(kSettleS / plant.StepSeconds());
  for (std::int64_t i = 0; i < steps; ++i) plant.Step(idle);

  stand.datum_m = -plant.Dynamics().Body().Readings().motion.position_ned_m.z;
  const auto compressions = CompressionsOf(plant);
  for (std::size_t i = 0; i < kGearCount; ++i) stand.gear_rest_m[i] = MaxOf(1e-6, compressions[i]);
  return stand;
}

// ---- what the rotors can give -------------------------------------------------------------------------------------------

class VdtRuntime::Authority final : public control::RotorAuthority {
 public:
  explicit Authority(VdtRuntime& flight) : flight_(flight) {}

  [[nodiscard]] Point PointOf(std::size_t rotor, const Point& scheduled) const override {
    const double inflow = MaxOf(0.0, scheduled.axial_mps);
    return {inflow, flight_.BladePitchDeg(rotor, inflow, scheduled.blade_deg)};
  }
  // At the inflow of the plant and the blade angle the rotors will be set to.
  [[nodiscard]] double ThrustLimitN(std::size_t rotor, const simulation::RotorFlow& flow, double bus_v,
                                    double duty_limit) const override {
    const double pitch = flight_.BladePitchDeg(rotor, flow.axial_mps, flow.blade_deg);
    return flight_.drives_[rotor].CapacityN({MaxOf(0.0, flow.axial_mps), pitch, flow.air_density_kgpm3},
                                            {bus_v, duty_limit});
  }

 private:
  VdtRuntime& flight_;  // which owns this
};

double VdtRuntime::BladePitchDeg(std::size_t rotor, double inflow_mps, double scheduled_deg) const {
  if (IsRear(rotor)) return pitch_schedule_->At(inflow_mps);
  const control::Kp2Controller& law = Controller();
  const bool wing_borne = law.request.cruise && law.memory.tilt_deg >= kWingBorneTiltDeg &&
                          plant_->Dynamics().Body().Readings().air_velocity_body_mps.x >= law.Pace().speeds.full_tilt_mps;
  return wing_borne ? scheduled_deg : MaxOf(scheduled_deg, pitch_schedule_->At(inflow_mps));
}

// ---- a flight -----------------------------------------------------------------------------------------------------------

VdtRuntime::VdtRuntime(std::string identifier, Json profile, const VdtStand& stand, std::shared_ptr<Plant> plant,
                       std::shared_ptr<const DeliveredAircraft> aircraft, std::shared_ptr<control::Kp2Controller> controller,
                       runtime::Kp2Wind wind)
    : FlownKp2(SetupOf(std::move(identifier), std::move(profile), stand, *plant, aircraft), std::move(wind)),
      stand_(stand),
      plant_(std::move(plant)),
      aircraft_(std::move(aircraft)),
      rotors_(std::make_shared<Authority>(*this)) {
  surface_step_deg_ = SurfaceRateDegS(Setup().profile) * plant_->StepSeconds();
  cell_reserve_v_ = Setup().profile.RealIf("cell_voltage_reserve_v");

  for (const RotorInstallation& rotor : plant_->Aircraft().rotors) drives_.emplace_back(rotor.drive);
  const double bus_v = stand_.resting_bus_v;
  pitch_schedule_.emplace(drives_[0], aircraft_->blade_min_deg, aircraft_->blade_max_deg, bus_v != 0.0 ? bus_v : 1.0);

  velocity_ned_mps_ = plant_->Dynamics().Body().Readings().velocity_ned_mps;
  plant_->Dynamics().ForEachReading([&](std::string_view group, std::string_view name, const auto& value) {
    using Value = std::remove_cvref_t<decltype(value)>;
    if constexpr (std::is_arithmetic_v<Value>) {
      std::string path = PathOf(group, name);
      if (std::ranges::find(properties_, path) == properties_.end()) properties_.push_back(std::move(path));
    }
  });
  SetController(std::move(controller));
  GivePlantWind(WindSetting().base_mps);
  Controller().Update(Feedback(), {}, *rotors_, runtime::kKp2ControlStepS);
}

std::shared_ptr<void> VdtRuntime::Hold() const {
  {
    const std::scoped_lock lock(holding_);
    RequireOpen();
    ++holders_;
  }
  // Also when the control block cannot be allocated, the deleter runs.
  return {static_cast<void*>(plant_.get()), [this](void*) { LetGo(); }};
}

void VdtRuntime::LetGo() const {
  std::shared_ptr<Plant> released;  // goes after the lock
  const std::scoped_lock lock(holding_);
  if (--holders_ == 0 && !open_) released.swap(plant_);
}

void VdtRuntime::Close() {
  std::shared_ptr<Plant> released;
  const std::scoped_lock lock(holding_);
  open_ = false;
  if (holders_ == 0) released.swap(plant_);
}

void VdtRuntime::SetPlantWind(const runtime::WindVelocity& ned_mps) {
  const auto held = Hold();
  const auto& [north, east, down] = ned_mps;
  plant_->SetWind({north, east, down});
}

double VdtRuntime::BatteryCharge() const {
  const auto held = Hold();
  return plant_->Dynamics().Propulsion().SharedBattery()->Readings().charge;
}

void VdtRuntime::ChargeOnDeck(double charge) {
  const auto held = Hold();
  Battery& battery = *plant_->Dynamics().Propulsion().SharedBattery();
  battery.SetCharge(MinOf(1.0, MaxOf(battery.Charge(), charge)));
}

double VdtRuntime::AdvanceSpeedMps(std::size_t rotor, const Vector3& air_mps, const Vector3& rates_radps,
                                   const models::NacelleValues& tilt_deg) const {
  const double angle = Radians(IsRear(rotor) ? kUprightDeg : rotor == 0 ? tilt_deg.right : tilt_deg.left);
  return MaxOf(0.0, simulation::RotorAxialSpeed(air_mps, rates_radps, aircraft_->rotor_arms_m[rotor], std::cos(angle),
                                                std::sin(angle)));
}

double VdtRuntime::DutyLimit(std::size_t rotor) const {
  return IsRear(rotor) ? Controller().actuation.rear_duty_limit : 1.0;
}

std::array<double, kGearCount> VdtRuntime::GearCompressionsM() const { return CompressionsOf(*plant_); }

runtime::Kp2Measurement VdtRuntime::Feedback() const {
  const auto held = Hold();
  const FlightDynamics& dynamics = plant_->Dynamics();
  const RigidBodyReadings& body = dynamics.Body().Readings();
  const Vector3& air = body.air_velocity_body_mps;
  runtime::Kp2Measurement s;
  s.grounded = body.last_stage.on_wheels;
  s.attitude_rad = body.motion.attitude_rad;
  s.rates_radps = body.motion.rates_radps;
  s.north_mps = body.velocity_ned_mps.x;
  s.east_mps = body.velocity_ned_mps.y;
  s.climb_mps = -body.velocity_ned_mps.z;
  s.north_m = body.motion.position_ned_m.x;
  s.east_m = body.motion.position_ned_m.y;
  s.height_m = -body.motion.position_ned_m.z - stand_.datum_m;
  s.wind_mps = dynamics.Body().Wind();
  s.body_air_mps = air;
  s.forward_mps = air.x;
  s.air_density_kgpm3 = body.environment.density_kg_m3;
  s.dynamic_pressure_pa = 0.5 * s.air_density_kgpm3 * (Power(air.x, 2) + Power(air.y, 2) + Power(air.z, 2));
  s.aero_force_n = body.last_stage.aerodynamic.force_body_n;
  s.aero_moment_nm = body.last_stage.aerodynamic.moment_body_nm;
  s.front_tilts_deg = {90.0 - body.commands.tilt_deg.left, 90.0 - body.commands.tilt_deg.right};
  s.tilt_deg = 0.5 * foundation::numeric::Sum({s.front_tilts_deg.left, s.front_tilts_deg.right});
  for (std::size_t i = 0; i < s.surfaces.size(); ++i) {
    s.surfaces[i] = Quotient(body.commands.surfaces_deg[i], aircraft_->surface_limits_deg[i]);
  }
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const PropellerReadings& propeller = PropellerOf(dynamics, i);
    s.rotor_thrust_n[i] = propeller.thrust_n + plant_->GroundForcesN()[i];
    s.rotor_rpm[i] = propeller.speed_rpm;
    s.rotor_drag_nm[i] = propeller.torque_nm;
  }
  s.bus_v = dynamics.Propulsion().SharedBattery()->Readings().voltage_v;
  return s;
}

void VdtRuntime::Control(const control::Kp2Command& command) {
  const runtime::Kp2Measurement s = Feedback();
  Controller().Update(s, command, *rotors_, runtime::kKp2ControlStepS);
  const auto& actuation = Controller().actuation;
  commands_ = {.tilt_deg = {90.0 - actuation.front_tilts_deg.left, 90.0 - actuation.front_tilts_deg.right},
               .shared_blade_pitch_deg = plant_->Commands().shared_blade_pitch_deg};
  for (std::size_t i = 0; i < commands_.surfaces_deg.size(); ++i) {
    commands_.surfaces_deg[i] = aircraft_->surface_limits_deg[i] * actuation.surfaces[i];
  }
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const double inflow = AdvanceSpeedMps(i, s.body_air_mps, s.rates_radps, commands_.tilt_deg);
    const double pitch = BladePitchDeg(i, inflow, actuation.blade_deg);
    commands_.blade_pitch_deg[i] = pitch;
    drives_[i].Demand(Quotient(actuation.thrusts_n[i], plant_->GroundGains()[i]), {inflow, pitch, s.air_density_kgpm3},
                      {s.bus_v, DutyLimit(i)});
  }
}

void VdtRuntime::StepPlant(int substep) {
  const double step_s = Setup().dt_s;
  const FlightDynamics& dynamics = plant_->Dynamics();
  const RigidBodyReadings& body = dynamics.Body().Readings();
  const Vector3 air = body.air_velocity_body_mps;
  const Vector3 rates = body.motion.rates_radps;
  const double density = body.environment.density_kg_m3;
  const double bus_v = dynamics.Propulsion().SharedBattery()->Readings().voltage_v;

  ActuatorCommands now = commands_;
  // The delivery applies angles at once. Here the surfaces move from where they are in every step, also for the steering and
  // the trim on the ground.
  for (std::size_t i = 0; i < now.surfaces_deg.size(); ++i) {
    now.surfaces_deg[i] = control::Approach(body.commands.surfaces_deg[i], commands_.surfaces_deg[i], surface_step_deg_);
  }
  const auto [left, right] = Controller().Nacelles().AnglesDeg()[static_cast<std::size_t>(substep)];
  now.tilt_deg = {90.0 - left, 90.0 - right};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const RotorPoint point{AdvanceSpeedMps(i, air, rates, now.tilt_deg), *commands_.blade_pitch_deg[i], density};
    now.throttle[i] =
        drives_[i].Advance(PropellerOf(dynamics, i).speed_rpm / 60.0, point, {bus_v, DutyLimit(i)}, step_s);
  }
  plant_->Step(now);

  const Vector3 velocity = body.velocity_ned_mps;
  acceleration_ned_mps2_ = (velocity - velocity_ned_mps_) / step_s;
  velocity_ned_mps_ = velocity;
  energy_wh_ += dynamics.Propulsion().SharedBattery()->Readings().power_w * step_s / 3600.0;
}

}  // namespace aerodt::engine::dynamics::vdt
