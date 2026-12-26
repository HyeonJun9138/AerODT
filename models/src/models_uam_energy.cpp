#include "aerodt/models/models_uam_energy.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <stdexcept>
#include <string_view>
#include <system_error>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::records::Json;

namespace {

std::int64_t SeatsOf(const std::string& name) {
  std::int64_t seats = 0;
  const char* const end = name.data() + name.size();
  const auto [stopped, problem] = std::from_chars(name.data(), end, seats);
  if (problem != std::errc{} || stopped != end) throw std::invalid_argument("a cabin size is a whole number: '" + name + "'");
  return seats;
}

}  // namespace

EnergyProfile EnergyProfile::FromRecord(const Json& record) {
  EnergyProfile profile;
  const auto number = [&](std::string_view name) { return record.At(name).AsReal(); };
  profile.model_id = record.At("model_id").AsText();
  profile.capacity_kwh = number("capacity_kwh");
  profile.reference_capacity_kwh = number("reference_capacity_kwh");
  profile.reference_mass_kg = number("reference_mass_kg");
  profile.passenger_mass_kg = number("passenger_mass_kg");
  profile.reference_passengers = number("reference_passengers");
  profile.reference_cruise_mps = number("reference_cruise_mps");
  const Json& power = record.At("power_kw");
  profile.stage_power_kw.fill(power.At("hold").AsReal());
  for (const auto& [name, power_kw] : power.AsRecord().Members()) {
    const FlightStage stage = StageOf(name);
    if (stage != FlightStage::kOther) profile.stage_power_kw[static_cast<std::size_t>(stage)] = power_kw.AsReal();
  }
  profile.auxiliary_kw = number("auxiliary_kw");
  profile.charger_kw = number("charger_kw");
  profile.max_charge_c = number("max_charge_c");
  profile.charge_efficiency = number("charge_efficiency");
  profile.taper_start_pct = number("taper_start_pct");
  profile.taper_end_fraction = number("taper_end_fraction");
  profile.charge_target_pct = number("charge_target_pct");
  profile.connect_delay_s = number("connect_delay_s");
  profile.low_pct = number("low_pct");
  profile.critical_pct = number("critical_pct");
  profile.sample_interval_s = number("sample_interval_s");
  profile.connector_right_m = number("connector_right_m");
  profile.connector_height_m = number("connector_height_m");
  profile.record = record;
  return profile;
}

EnergyTable::EnergyTable(const Json& definition) {
  for (const auto& [name, capacity_kwh] : definition.At("capacity_kwh_by_seats").AsRecord().Members()) {
    Json record = definition;
    record.Set("capacity_kwh", capacity_kwh);
    classes_.emplace_back(SeatsOf(name), std::make_shared<const EnergyProfile>(EnergyProfile::FromRecord(record)));
  }
  if (classes_.empty()) throw std::invalid_argument("the energy table has no cabin size");
  std::sort(classes_.begin(), classes_.end(), [](const auto& first, const auto& second) { return first.first < second.first; });
}

const std::shared_ptr<const EnergyProfile>& EnergyTable::ForSeats(double seats) const {
  const auto cabin = std::find_if(classes_.begin(), classes_.end(),
                                  [&](const auto& entry) { return static_cast<double>(entry.first) >= seats; });
  return cabin != classes_.end() ? cabin->second : classes_.back().second;
}

ChargeStepResult ChargeStep(const EnergyProfile& profile, double soc_pct, double seconds, std::optional<double> target_pct) {
  const double target = target_pct ? MinOf(100.0, MaxOf(0.0, *target_pct)) : profile.charge_target_pct;
  if (seconds <= 0 || soc_pct >= target) return {soc_pct, 0.0};
  const double capacity = profile.capacity_kwh, efficiency = profile.charge_efficiency;
  const double gross = MinOf(profile.charger_kw * efficiency, capacity * profile.max_charge_c);
  const double aux = profile.auxiliary_kw;
  if (gross * profile.taper_end_fraction <= aux) return {soc_pct, 0.0};
  const double rate = Quotient(100, capacity * 3600);
  const double start = soc_pct, knee = profile.taper_start_pct;
  double soc = soc_pct, active_s = 0.0;
  if (soc < knee) {
    const double step_s = MinOf(seconds, Quotient(MinOf(knee, target) - soc, rate * (gross - aux)));
    soc += step_s * rate * (gross - aux);
    seconds -= step_s;
    active_s += step_s;
  }
  if (seconds > 0 && soc < target) {
    const double slope = Quotient(1 - profile.taper_end_fraction, 100 - knee);
    // Where the taper would hold the charge for ever.
    const double equilibrium = knee + Quotient(1 - Quotient(aux, gross), slope);
    const double k = rate * gross * slope;
    const double left = Quotient(equilibrium - soc, equilibrium - target);
    if (left <= 0) throw std::invalid_argument("math domain error");
    const double step_s = MinOf(seconds, Quotient(std::log(left), k));
    soc = equilibrium - (equilibrium - soc) * std::exp(-k * step_s);
    active_s += step_s;
  }
  soc = MinOf(target, soc);
  return {soc, Quotient((soc - start) / 100 * capacity + aux * active_s / 3600, efficiency)};
}

}  // namespace aerodt::models
