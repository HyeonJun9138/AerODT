#include "aerodt/engine/simulation/simulation_uam_energy.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using models::EnergyProfile;
using models::FlightStage;

namespace {

constexpr std::array<std::string_view, 5> kChargeStateNames{"disconnected", "connecting", "charging", "complete",
                                                            "unavailable"};
constexpr std::array<std::string_view, 4> kLevelNames{"normal", "low", "critical", "depleted"};

template <typename Kind, std::size_t count>
Kind KindOf(const std::array<std::string_view, count>& names, std::string_view name) {
  const auto found = std::find(names.begin(), names.end(), name);
  if (found == names.end()) throw std::invalid_argument("unknown state of a battery: '" + std::string(name) + "'");
  return static_cast<Kind>(found - names.begin());
}

}  // namespace

double DemandKw(const EnergyProfile& profile, FlightStage stage, double speed_mps, double climb_mps, double tilt_deg,
                double passengers) {
  if (stage == FlightStage::kParked) return 0.0;  // Powered down; connected ground loads belong to charging.
  const double scale = profile.capacity_kwh / profile.reference_capacity_kwh;
  double power = profile.PowerKw(stage) * scale;
  if (stage == FlightStage::kGateIn || stage == FlightStage::kGateOut) return speed_mps > .05 ? power : profile.auxiliary_kw;
  const double mass = profile.reference_mass_kg * scale;
  const double load =
      MaxOf(.7, (mass + profile.passenger_mass_kg * (passengers - profile.reference_passengers * scale)) / mass);
  // A slow/rotors-up cruise or approach is not an efficient wingborne cruise.
  if (stage == FlightStage::kCruise || stage == FlightStage::kDescent || stage == FlightStage::kClimb) {
    const double wing = MinOf(1.0, MaxOf(0.0, tilt_deg / 90)) * MinOf(1.0, MaxOf(0.0, speed_mps / 25));
    const double drag = MaxOf(.6, MinOf(2.0, .4 + .6 * Power(MaxOf(0.0, speed_mps) / profile.reference_cruise_mps, 3)));
    power = wing * power * drag + (1 - wing) * profile.PowerKw(FlightStage::kHold) * scale;
  }
  // The reference takeoff/climb powers already include nominal ascent.
  const double excess_climb = MaxOf(0.0, climb_mps - 3.0);
  return power * Power(load, 1.5) + mass * 9.80665 * excess_climb / 850;
}

std::string_view NameOf(ChargeState state) { return kChargeStateNames[static_cast<std::size_t>(state)]; }
ChargeState ChargeStateOf(std::string_view name) { return KindOf<ChargeState>(kChargeStateNames, name); }
std::string_view NameOf(BatteryLevel level) { return kLevelNames[static_cast<std::size_t>(level)]; }
BatteryLevel BatteryLevelOf(std::string_view name) { return KindOf<BatteryLevel>(kLevelNames, name); }

ChargingConnection ChargingConnection::FromRecord(const Json& record) {
  return {.charger_id = record.At("charger_id").AsText(),
          .vertiport_id = record.At("vertiport_id").AsText(),
          .longitude_deg = record.At("longitude_deg").AsReal(),
          .latitude_deg = record.At("latitude_deg").AsReal(),
          .altitude_m = record.At("altitude_m").AsReal(),
          .port_forward_m = record.At("port_forward_m").AsReal(),
          .port_right_m = record.At("port_right_m").AsReal(),
          .port_height_m = record.At("port_height_m").AsReal()};
}

Json ChargingConnection::ToRecord() const {
  return Json::Object({{"charger_id", charger_id},
                       {"vertiport_id", vertiport_id},
                       {"longitude_deg", longitude_deg},
                       {"latitude_deg", latitude_deg},
                       {"altitude_m", altitude_m},
                       {"port_forward_m", port_forward_m},
                       {"port_right_m", port_right_m},
                       {"port_height_m", port_height_m}});
}

BatteryState::BatteryState(std::shared_ptr<const EnergyProfile> profile, double soc_pct)
    : profile(std::move(profile)), soc_pct(MaxOf(0.0, MinOf(100.0, soc_pct))) {
  if (!this->profile) throw std::invalid_argument("a battery needs an energy profile");
}

void BatteryState::Discharge(double demand_kw, double seconds) {
  const double capacity = profile->capacity_kwh;
  const double demand = MaxOf(0.0, demand_kw) * MaxOf(0.0, seconds) / 3600;
  const double remaining = soc_pct / 100 * capacity;
  used_kwh += demand;
  deficit_kwh += MaxOf(0.0, demand - remaining);
  soc_pct = MaxOf(0.0, remaining - demand) / capacity * 100;
  power_kw = MaxOf(0.0, demand_kw);
  charge_power_kw = 0.0;
}

void BatteryState::Charge(double seconds) {
  const auto [reached_pct, taken_kwh] = models::ChargeStep(*profile, soc_pct, seconds);
  const double stored = (reached_pct - soc_pct) / 100 * profile->capacity_kwh;
  soc_pct = reached_pct;
  charged_kwh += stored;
  grid_kwh += taken_kwh;
  charge_power_kw = seconds > 0 ? stored * 3600 / seconds : 0.0;
  power_kw = -charge_power_kw;
}

BatteryLevel BatteryState::Level() const {
  if (soc_pct <= 0) return BatteryLevel::kDepleted;
  if (soc_pct <= profile->critical_pct) return BatteryLevel::kCritical;
  return soc_pct <= profile->low_pct ? BatteryLevel::kLow : BatteryLevel::kNormal;
}

Json BatteryState::Snapshot() const {
  Json::Record record;
  record.Append("model_id", profile->model_id);
  record.Append("basis", "representative_estimate");
  record.Append("policy", "record_only");
  record.Append("soc_pct", RoundToDigits(soc_pct, 3));
  record.Append("capacity_kwh", profile->capacity_kwh);
  record.Append("remaining_kwh", RoundToDigits(soc_pct / 100 * profile->capacity_kwh, 4));
  record.Append("power_kw", RoundToDigits(power_kw, 3));
  record.Append("charge_power_kw", RoundToDigits(charge_power_kw, 3));
  record.Append("used_kwh", RoundToDigits(used_kwh, 5));
  record.Append("charged_kwh", RoundToDigits(charged_kwh, 5));
  record.Append("grid_kwh", RoundToDigits(grid_kwh, 5));
  record.Append("deficit_kwh", RoundToDigits(deficit_kwh, 5));
  record.Append("flight_used_kwh", RoundToDigits(used_kwh - flight_start_used_kwh, 5));
  record.Append("flight_deficit_kwh", RoundToDigits(deficit_kwh - flight_start_deficit_kwh, 5));
  record.Append("flight_charged_kwh", RoundToDigits(charged_kwh - flight_start_charged_kwh, 5));
  record.Append("flight_grid_kwh", RoundToDigits(grid_kwh - flight_start_grid_kwh, 5));
  record.Append("charge_state", NameOf(charge_state));
  record.Append("target_pct", profile->charge_target_pct);
  record.Append("warning", NameOf(Level()));
  return record;
}

}  // namespace aerodt::engine::simulation
