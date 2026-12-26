#pragma once

// Versioned representative energy parameters of the airframes, independent of any battery that is being used, and the
// charging curve that planning and scenario accounting share.
//
// The numbers have one source, energy.json of the airframe. Whoever reads that file makes one EnergyTable of it; the
// profiles in it never change and are shared by every battery and plan.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace aerodt::models {

// The pack of one airframe with its charger, and what the airframe draws from it.
struct EnergyProfile {
  std::string model_id;
  double capacity_kwh{};
  // Power and mass below belong to an airframe with this pack; the others are scaled by their capacity.
  double reference_capacity_kwh{};
  double reference_mass_kg{};
  double passenger_mass_kg{};
  double reference_passengers{};
  double reference_cruise_mps{};
  // By stage; a stage that has no power of its own needs what a hold needs.
  std::array<double, static_cast<std::size_t>(FlightStage::kOther) + 1> stage_power_kw{};
  double auxiliary_kw{};
  double charger_kw{};
  double max_charge_c{};
  double charge_efficiency{};
  double taper_start_pct{};     // from here on the charging power falls in a straight line over the state of charge ...
  double taper_end_fraction{};  // ... to this share of it when the pack is full
  double charge_target_pct{};
  double connect_delay_s{};
  double low_pct{};
  double critical_pct{};
  double sample_interval_s{};
  double connector_right_m{};
  double connector_height_m{};
  foundation::records::Json record;  // as it was read, with the notes about its origin

  [[nodiscard]] double PowerKw(FlightStage stage) const { return stage_power_kw[static_cast<std::size_t>(stage)]; }
  // Throws MissingField when a number is not there.
  [[nodiscard]] static EnergyProfile FromRecord(const foundation::records::Json& record);
};

// The profiles of the airframes by the number of seats.
class EnergyTable {
 public:
  explicit EnergyTable(const foundation::records::Json& definition);  // the content of energy.json

  // The pack of the airframe that seats this many: the smallest class that does, else the largest.
  [[nodiscard]] const std::shared_ptr<const EnergyProfile>& ForSeats(double seats) const;

 private:
  std::vector<std::pair<std::int64_t, std::shared_ptr<const EnergyProfile>>> classes_;  // small to large
};

struct ChargeStepResult {
  double soc_pct{};
  double grid_kwh{};  // taken from the grid, more than what was stored
};

// The state of charge after this long on the charger: constant power up to the knee, then the taper, solved exactly, so one
// long step gives what many short ones give. Without a target the profile's own applies. A division by zero, which only a
// made-up profile can cause, throws numeric::ZeroDivision.
[[nodiscard]] ChargeStepResult ChargeStep(const EnergyProfile& profile, double soc_pct, double seconds,
                                          std::optional<double> target_pct = std::nullopt);

}  // namespace aerodt::models
