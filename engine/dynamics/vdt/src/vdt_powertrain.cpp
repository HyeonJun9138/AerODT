#include "aerodt/engine/dynamics/vdt/vdt_powertrain.hpp"

#include <cmath>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::math::Vector3;
using foundation::numeric::ClampOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
// Whatever the weather, the battery stands in air of this temperature.
constexpr double kBatteryAmbientC = 20.0;

[[nodiscard]] double FiniteOr(double value, double fallback) { return std::isfinite(value) ? value : fallback; }

// The angle a propeller without a pitch actuator stands at: the one its file names, or half way between its limits.
[[nodiscard]] double StandardBladePitch(const ParameterTable& propeller) {
  for (const std::string_view name : {"pitch_default", "default_pitch"}) {
    if (propeller.Find(name)) return propeller.FiniteOr(name, 0.0);
  }
  const double lowest = propeller.Find("min_pitch") ? propeller.FiniteOr("min_pitch", kInfinity) : 0.0;
  const double highest = propeller.Find("max_pitch") ? propeller.FiniteOr("max_pitch", kInfinity) : lowest;
  return std::isfinite(lowest) && std::isfinite(highest) ? 0.5 * (lowest + highest) : 0.0;
}

// The mean of the values that are finite.
class FiniteMean {
 public:
  void Add(double value) {
    if (!std::isfinite(value)) return;
    total_.Add(value);
    ++count_;
  }
  [[nodiscard]] bool HasAny() const { return count_ > 0; }
  [[nodiscard]] double OrZero() const { return count_ > 0 ? total_.Value() / static_cast<double>(count_) : 0.0; }

 private:
  foundation::numeric::CompensatedSum total_;
  int count_{};
};

// Nothing without speed controllers.
[[nodiscard]] std::optional<SpeedControllersReadings> SpeedControllersOf(std::span<const MotorChannel> channels) {
  FiniteMean input_voltage;
  FiniteMean output_voltage;
  FiniteMean efficiency;
  double hottest = -kInfinity;
  SpeedControllersReadings all;
  for (const MotorChannel& channel : channels) {
    const BldcChannel* const bldc = std::get_if<BldcChannel>(&channel);
    if (!bldc) continue;
    const SpeedControllerReadings& one = bldc->ControllerNow();
    if (std::isfinite(one.temperature_c)) hottest = MaxOf(hottest, one.temperature_c);
    efficiency.Add(one.efficiency <= 1.0 ? one.efficiency * 100.0 : one.efficiency);
    output_voltage.Add(one.output_voltage_v);
    input_voltage.Add(one.bus_voltage_v);
    all.output_current_a += MaxOf(0.0, one.limited_current_a);
    all.loss_w += MaxOf(0.0, one.loss_w);
  }
  if (!input_voltage.HasAny() && !output_voltage.HasAny() && all.output_current_a <= 0.0) return std::nullopt;
  all.temperature_c = std::isfinite(hottest) ? hottest : 25.0;
  all.input_voltage_v = input_voltage.OrZero();
  all.output_voltage_v = output_voltage.OrZero();
  all.efficiency_pct = efficiency.OrZero();
  return all;
}

}  // namespace

Powertrain::Mounting Powertrain::Mounting::Of(const RotorInstallation& rotor, const Vector3& centre_of_gravity_m) {
  const double yaw = Radians(rotor.yaw_deg);
  return {
      .arm_body_m = models::ArmFromStation(centre_of_gravity_m, rotor.station_m),
      .pitch_deg = rotor.pitch_deg,
      .yaw_cosine = std::cos(yaw),
      .yaw_sine = std::sin(yaw),
      .direction = rotor.direction,
      .blade_pitch_deg = StandardBladePitch(rotor.drive->propeller),
      .controller_voltage_max_v = rotor.drive->inverter.Positive("voltage_nominal").value_or(kInfinity),
  };
}

Powertrain::Powertrain(std::shared_ptr<const AircraftDatabase> aircraft, double time_step_s) : aircraft_(std::move(aircraft)) {
  if (!aircraft_) throw std::invalid_argument("a powertrain without an aircraft");
  for (const RotorInstallation& rotor : aircraft_->rotors) {
    mountings_.push_back(Mounting::Of(rotor, aircraft_->centre_of_gravity_m));
    channels_.push_back(MakeChannel(rotor.drive, time_step_s));
  }
  if (aircraft_->battery) battery_.emplace(*aircraft_->battery);
  SetTimeStep(time_step_s);
  Initialize();
}

void Powertrain::SetTimeStep(double seconds) {
  for (MotorChannel& channel : channels_) std::visit([&](auto& kind) { kind.SetTimeStep(seconds); }, channel);
  if (battery_) battery_->SetTimeStep(seconds);
  harness_.SetTimeStep(seconds);
}

void Powertrain::SetInitialCharge(double charge) { initial_charge_ = ClampOf(FiniteOr(charge, 1.0), 0.0, 1.0); }

void Powertrain::Initialize(std::span<const ChannelStart> starts) {
  for (std::size_t i = 0; i < channels_.size(); ++i) {
    const ChannelStart start = i < starts.size() ? starts[i] : ChannelStart{};
    std::visit([&](auto& kind) { kind.Initialize(start); }, channels_[i]);
  }
  if (battery_) battery_->Initialize(initial_charge_);
  harness_.Initialize();
}

bool Powertrain::HasHarness() const { return !channels_.empty() && std::holds_alternative<BldcChannel>(channels_.front()); }

double Powertrain::Advance(PmsmChannel& channel, const Mounting& mounting, const RotorCommand& command,
                           const Surroundings& around) {
  const double inflow = FiniteOr(command.inflow_mps, 0.0);
  channel.SetControl(FiniteOr(command.throttle, 0.0));
  if (!around.battery_voltage_v) {
    channel.Run(inflow, around.air_density_kg_m3);
    return 0.0;
  }
  const double blade_pitch = command.blade_pitch_deg ? FiniteOr(*command.blade_pitch_deg, 0.0) : mounting.blade_pitch_deg;
  channel.RunFromBus(*around.battery_voltage_v, inflow, blade_pitch, around.air_density_kg_m3);
  return MaxOf(0.0, FiniteOr(channel.BusNow()->current_a, 0.0));
}

double Powertrain::Advance(BldcChannel& channel, const Mounting& mounting, const RotorCommand& command,
                           const Surroundings& around) {
  constexpr double kDeadBusV = 1e-6;
  // The delivery's flight control was tuned at the nominal voltage of the speed controllers, and a full battery lies above
  // it. A battery that runs low still takes voltage from the motors.
  std::optional<double> supply;
  if (around.harness_voltage_v) supply = MinOf(*around.harness_voltage_v, mounting.controller_voltage_max_v);
  channel.SetControl(FiniteOr(command.throttle, 0.0));
  channel.Run(FiniteOr(command.inflow_mps, 0.0), supply, around.air_density_kg_m3);

  // What the motor takes in, as a current at the voltage of the battery.
  const double battery_voltage = around.battery_voltage_v.value_or(0.0);
  if (battery_voltage <= kDeadBusV) return 0.0;
  return MaxOf(0.0, channel.MotorNow().voltage_v * channel.MotorNow().current_a) / battery_voltage;
}

void Powertrain::Run(std::span<const RotorCommand> commands, const Environment& environment, double servo_current_a) {
  Surroundings around{.battery_voltage_v = {}, .harness_voltage_v = {}, .air_density_kg_m3 = environment.density_kg_m3};
  if (battery_ && std::isfinite(battery_->Readings().voltage_v)) {
    around.battery_voltage_v = MaxOf(0.0, battery_->Readings().voltage_v);
    around.harness_voltage_v = harness_.VoltageBehind(*around.battery_voltage_v);
  }

  double current = 0.0;
  for (std::size_t i = 0; i < channels_.size(); ++i) {
    const RotorCommand command = i < commands.size() ? commands[i] : RotorCommand{};
    current += std::visit([&](auto& channel) { return Advance(channel, mountings_[i], command, around); }, channels_[i]);
  }

  if (!battery_) return;
  if (HasHarness() && around.battery_voltage_v) {
    harness_.Run(*around.battery_voltage_v, current, Harness::kStandingCurrentA + MaxOf(0.0, servo_current_a));
    current = harness_.Readings().current_a;
  }
  battery_->Run(current, kBatteryAmbientC,
                {.density_kg_m3 = environment.density_kg_m3, .kinematic_viscosity_m2_s = environment.kinematic_viscosity_m2_s});
}

BodyLoads Powertrain::LoadsAt(std::span<const RotorCommand> commands) const {
  BodyLoads total;
  for (std::size_t i = 0; i < channels_.size(); ++i) {
    const Mounting& mounting = mountings_[i];
    const PropellerReadings& propeller =
        std::visit([](const auto& kind) -> const PropellerReadings& { return kind.PropellerNow(); }, channels_[i]);
    const std::optional<double> tilted = i < commands.size() ? commands[i].pitch_deg : std::nullopt;
    const double pitch = Radians(tilted.value_or(mounting.pitch_deg));
    const Vector3 axis{std::cos(pitch) * mounting.yaw_cosine, std::cos(pitch) * mounting.yaw_sine, -std::sin(pitch)};
    const Vector3 thrust = axis * propeller.thrust_n;
    const Vector3 reaction = axis * (mounting.direction * propeller.torque_nm);
    total.force_body_n = total.force_body_n + thrust;
    total.moment_body_nm = total.moment_body_nm + (mounting.arm_body_m.Cross(thrust) + reaction);
  }
  return total;
}

PowerReadings Powertrain::PowerNow() const {
  PowerReadings now{.harness = harness_.Readings(), .converter = harness_.AvionicsSupply()};
  if (const std::optional<SpeedControllersReadings> controllers = SpeedControllersOf(channels_)) now.converter = *controllers;
  return now;
}

}  // namespace aerodt::engine::dynamics::vdt
