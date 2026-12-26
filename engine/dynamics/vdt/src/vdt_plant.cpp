#include "aerodt/engine/dynamics/vdt/vdt_plant.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>
#include <variant>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/engine/simulation/rotor_ground.hpp"
#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::math::Vector3;
using foundation::numeric::CeilToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::SumOf;

constexpr double kElectricalStepS = 0.004;
constexpr double kGroundMarginM = 0.3;
constexpr double kGearStepLimit = 2.0;
// Wheel friction can be stable and still integrate a different heading while the gear takes the load. This keeps clocks of 10,
// 5 and 2.5 ms on the same contact grid.
constexpr double kContactStepS = 0.0025;
constexpr double kUprightDeg = 90.0;

[[nodiscard]] int StepsAsked(int steps, const char* refusal) {
  if (steps < 1) throw std::invalid_argument(refusal);
  return steps;
}

[[nodiscard]] int WholeSteps(double steps) {
  return static_cast<int>(std::max<std::int64_t>(1, CeilToInteger(steps - 1e-9)));
}

[[nodiscard]] int StepsForDrives(const AircraftDatabase& aircraft, double step_s) {
  const bool synchronous =
      std::ranges::any_of(aircraft.rotors, [](const auto& rotor) { return rotor.drive->kind == MotorKind::kPmsm; });
  return synchronous ? WholeSteps(step_s / kElectricalStepS) : 1;
}

// For the timing of the contact and the fastest way the gear damps the aircraft: sinking, rolling or pitching.
[[nodiscard]] int StepsForGear(const AircraftDatabase& aircraft, double step_s) {
  const MassProperties& mass = aircraft.mass;
  const auto damping = [](const LandingGear& wheel) {
    return MaxOf(wheel.compression_damping_n_s_per_m, wheel.rebound_damping_n_s_per_m);
  };
  double fastest = SumOf(aircraft.wheels, damping) / mass.mass_kg;
  const auto turning = [&](double inertia, double Vector3::* arm) {
    if (!(inertia > 0)) return;
    const double about = SumOf(aircraft.wheels, [&](const auto& wheel) {
      return damping(wheel) * Power(wheel.position_body_m.*arm, 2);
    });
    fastest = MaxOf(fastest, about / inertia);
  };
  turning(mass.inertia_xx_kg_m2, &Vector3::y);
  turning(mass.inertia_yy_kg_m2, &Vector3::x);
  return WholeSteps(MaxOf(1.0 / kContactStepS, fastest / kGearStepLimit) * step_s);
}

// The thrust axis of a rotor: its part forward and its part up in the body.
struct ThrustAxis {
  double forward{};
  double up{};

  [[nodiscard]] static ThrustAxis Of(const RotorCommand& command) {
    const double angle = Radians(command.pitch_deg.value_or(kUprightDeg));
    return {std::cos(angle), std::sin(angle)};
  }
};

}  // namespace

PlantDatabase PlantDatabase::Read(const std::filesystem::path& folder, CentreOfGravity centre, std::string id) {
  AircraftDatabase aircraft = AircraftDatabase::Read(folder, std::move(id));
  if (centre == CentreOfGravity::kRotorCentre) aircraft.MoveCentreOfGravityToRotors();
  return {.aircraft = std::make_shared<const AircraftDatabase>(std::move(aircraft)),
          .aerodynamics = std::make_shared<const Aerodynamics>(Aerodynamics::Read(folder)),
          .start = FlightStart::FromCsv(ReadDataFile(folder / "0_initial.csv"))};
}

Plant::Plant(PlantDatabase database, const PlantClocks& clocks)
    : database_(std::move(database)),
      step_s_(clocks.step_s),
      dynamics_(database_.aircraft, database_.aerodynamics, clocks.step_s, database_.start),
      start_(database_.start),
      ground_forces_n_(Aircraft().rotors.size(), 0.0),
      ground_gains_(Aircraft().rotors.size(), 1.0) {
  electrical_steps_ = clocks.electrical_steps
                          ? StepsAsked(*clocks.electrical_steps, "전동계 분할 수는 1 이상의 정수 또는 auto입니다.")
                          : StepsForDrives(Aircraft(), step_s_);
  ground_steps_ = clocks.ground_steps ? StepsAsked(*clocks.ground_steps, "접지 분할 수는 1 이상의 정수 또는 auto입니다.")
                                      : StepsForGear(Aircraft(), step_s_);
  // The shorter contact step already divides the electrical clock. Divide it further only if that is still needed, or asked
  // for.
  ground_electrical_steps_ =
      clocks.electrical_steps ? electrical_steps_ : (electrical_steps_ + ground_steps_ - 1) / ground_steps_;
  Reset({});
}

void Plant::Reset(const PlantStart& start) {
  if (!(start.altitude_m >= -5.0)) throw std::invalid_argument("고도를 확인하세요.");
  if (start.charge) dynamics_.Propulsion().SetInitialCharge(*start.charge);
  start_.motion.position_ned_m = {start.north_m, start.east_m, -start.altitude_m};
  start_.motion.attitude_rad.z = Radians(start.heading_deg);
  if (start.home) start_.origin = *start.home;
  dynamics_.Initialize(start_);
  if (electrical_steps_ > 1) dynamics_.Propulsion().SetTimeStep(step_s_ / electrical_steps_);
  SetWind(start.wind_ned_mps);
  std::ranges::fill(ground_forces_n_, 0.0);
  std::ranges::fill(ground_gains_, 1.0);
}

void Plant::UseHubFlow(double reach_m, double rotor_diameter_m) {
  HubFlow flow{.arms_m = {}, .reach_m = reach_m, .rotor_radius_m = 0.5 * rotor_diameter_m};
  for (const RotorInstallation& rotor : Aircraft().rotors) {
    flow.arms_m.push_back(models::ArmFromStation(Aircraft().centre_of_gravity_m, rotor.station_m));
  }
  hub_flow_ = std::move(flow);
}

bool Plant::NearGround() const {
  const BodyMotion& motion = dynamics_.Body().Readings().motion;
  const double roll = motion.attitude_rad.x, pitch = motion.attitude_rad.y;
  const Vector3 down{-std::sin(pitch), std::sin(roll) * std::cos(pitch), std::cos(roll) * std::cos(pitch)};
  std::optional<double> lowest;
  for (const LandingGear& wheel : Aircraft().wheels) {
    const Vector3& arm = wheel.position_body_m;
    const double below = down.x * arm.x + down.y * arm.y + down.z * arm.z;
    lowest = lowest ? MaxOf(*lowest, below) : below;
  }
  if (!lowest) throw std::invalid_argument("KP-2 착륙장치의 접지점을 확인하세요.");
  return motion.position_ned_m.z + *lowest > 0.0 - kGroundMarginM;
}

void Plant::Step(const ActuatorCommands& commands) {
  RigidBody& body = dynamics_.Body();
  body.SetCommands(commands);
  if (ground_steps_ == 1 || !NearGround()) {
    Integrate(electrical_steps_);
  } else {
    // On or near the ground the step is taken in shorter ones, those of the drives with them.
    const auto set_steps = [&](double body_s, int electrical_steps) {
      body.SetStepSeconds(body_s);
      dynamics_.Propulsion().SetTimeStep(body_s / electrical_steps);
    };
    set_steps(step_s_ / ground_steps_, ground_electrical_steps_);
    try {
      for (int part = 0; part < ground_steps_; ++part) Integrate(ground_electrical_steps_);
    } catch (...) {
      set_steps(step_s_, electrical_steps_);
      throw;
    }
    set_steps(step_s_, electrical_steps_);
  }
  const auto finite = [](const Vector3& part) {
    return std::isfinite(part.x) && std::isfinite(part.y) && std::isfinite(part.z);
  };
  const BodyMotion& motion = body.Readings().motion;
  if (!finite(motion.velocity_body_mps) || !finite(motion.rates_radps) || !finite(motion.attitude_rad) ||
      !finite(motion.position_ned_m)) {
    throw std::runtime_error("VDT 플랜트 상태가 발산했습니다 (t=" + foundation::numeric::FixedText(TimeS(), 2) + " s).");
  }
}

void Plant::Integrate(int electrical_steps) {
  if (!hub_flow_) {
    dynamics_.Step(electrical_steps);
    return;
  }
  dynamics_.Step(
      electrical_steps,
      [&](const PropulsionConditions& conditions, std::span<RotorCommand> commands) {
        const Vector3& rates = dynamics_.Body().Readings().motion.rates_radps;
        for (std::size_t i = 0; i < commands.size(); ++i) {
          const auto [forward, up] = ThrustAxis::Of(commands[i]);
          commands[i].inflow_mps = MaxOf(0.0, simulation::RotorAxialSpeed(conditions.air_velocity_body_mps, rates,
                                                                          hub_flow_->arms_m[i], forward, up));
        }
      },
      [&](const PropulsionConditions& conditions, std::span<const RotorCommand> commands, BodyLoads& loads) {
        PushOffGround(conditions, commands, loads);
      });
}

// Once for each step of the rigid body, after all electrical steps in it.
void Plant::PushOffGround(const PropulsionConditions& conditions, std::span<const RotorCommand> commands, BodyLoads& loads) {
  const double height = HeightM();
  const bool pushed = std::ranges::any_of(ground_forces_n_, [](double force) { return force != 0.0; });
  if (!(height <= hub_flow_->reach_m) && !pushed) return;
  const BodyMotion& motion = dynamics_.Body().Readings().motion;
  Vector3& force = loads.force_body_n;
  Vector3& moment = loads.moment_body_nm;
  for (std::size_t i = 0; i < commands.size(); ++i) {
    const Vector3& arm = hub_flow_->arms_m[i];
    const auto [forward, up] = ThrustAxis::Of(commands[i]);
    const double thrust = std::visit([](const auto& channel) { return channel.PropellerNow().thrust_n; },
                                     dynamics_.Propulsion().Channels()[i]);
    const double gain = simulation::DiskGain({.centre_height_m = height,
                                              .roll_rad = motion.attitude_rad.x,
                                              .pitch_rad = motion.attitude_rad.y,
                                              .arm_m = arm,
                                              .radius_m = hub_flow_->rotor_radius_m,
                                              .axis_forward = forward,
                                              .axis_up = up,
                                              .air_mps = conditions.air_velocity_body_mps,
                                              .rates_radps = motion.rates_radps,
                                              .thrust_n = thrust,
                                              .air_density_kgpm3 = conditions.environment.density_kg_m3});
    ground_gains_[i] = gain;
    const double extra = ground_forces_n_[i] = thrust * (gain - 1.0);
    const double fx = forward * extra;
    const double fz = -up * extra;
    force.x += fx;
    force.z += fz;
    moment.x += arm.y * fz;
    moment.y += arm.z * fx - arm.x * fz;
    moment.z -= arm.y * fx;
  }
}

}  // namespace aerodt::engine::dynamics::vdt
