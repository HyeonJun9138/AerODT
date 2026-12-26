#pragma once

// What a flight draws from its battery, and the account of that battery. Read-only coupling: the energy demand never changes
// propulsion or goals.
//
// The owner calls Discharge or Charge once per scenario step. The taper of the charger is integrated analytically over the
// state of charge, so results do not depend on the refresh rate of a screen or on time acceleration.

#include <array>
#include <cstddef>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/models_uam_energy.hpp"

namespace aerodt::engine::simulation {

// Electrical power for flying like this right now, in kilowatts.
[[nodiscard]] double DemandKw(const models::EnergyProfile& profile, models::FlightStage stage, double speed_mps,
                              double climb_mps, double tilt_deg, double passengers);

enum class ChargeState { kDisconnected, kConnecting, kCharging, kComplete, kUnavailable };

[[nodiscard]] std::string_view NameOf(ChargeState state);  // "disconnected"
[[nodiscard]] ChargeState ChargeStateOf(std::string_view name);  // throws std::invalid_argument for another name

enum class BatteryLevel { kNormal, kLow, kCritical, kDepleted };

[[nodiscard]] std::string_view NameOf(BatteryLevel level);  // "normal"
[[nodiscard]] BatteryLevel BatteryLevelOf(std::string_view name);  // throws std::invalid_argument for another name

// The charger an aircraft is plugged into, where its socket is, and where the port is on the aircraft.
struct ChargingConnection {
  std::string charger_id;
  std::string vertiport_id;
  double longitude_deg{};
  double latitude_deg{};
  double altitude_m{};
  double port_forward_m{};
  double port_right_m{};
  double port_height_m{};

  // Throws MissingField when a member is not there.
  [[nodiscard]] static ChargingConnection FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const ChargingConnection&, const ChargingConnection&) = default;
};

// The battery of one aircraft through a day. A value: a copy is another battery with the same history. The profile and the
// connection are shared, because neither ever changes: another charger is another connection.
struct BatteryState {
  explicit BatteryState(std::shared_ptr<const models::EnergyProfile> profile, double soc_pct = 100.0);

  // What the pack cannot give is counted as a deficit; the flight goes on.
  void Discharge(double demand_kw, double seconds);
  void Charge(double seconds);

  [[nodiscard]] BatteryLevel Level() const;
  // As it is shown on a screen and kept in the log.
  [[nodiscard]] foundation::records::Json Snapshot() const;

  // Whether the flight under way was warned about a level already.
  [[nodiscard]] bool IsWarned(BatteryLevel level) const { return warned_[static_cast<std::size_t>(level)]; }
  void SetWarned(BatteryLevel level) { warned_[static_cast<std::size_t>(level)] = true; }
  void ClearWarnings() { warned_.fill(false); }

  std::shared_ptr<const models::EnergyProfile> profile;
  double soc_pct;
  double used_kwh{};
  double charged_kwh{};
  double grid_kwh{};
  double deficit_kwh{};
  double power_kw{};  // out of the pack; into it is negative
  double charge_power_kw{};
  ChargeState charge_state{ChargeState::kDisconnected};
  std::shared_ptr<const ChargingConnection> connection;  // null while it is not plugged in
  std::optional<double> parked_at_s;
  std::optional<std::string> flight_id;
  // When the log got its last sample, and in which stage.
  double last_sample_s{-std::numeric_limits<double>::infinity()};
  std::optional<models::FlightStage> last_stage;
  // The account when the flight began.
  double flight_start_used_kwh{};
  double flight_start_deficit_kwh{};
  double flight_start_charged_kwh{};
  double flight_start_grid_kwh{};

 private:
  std::array<bool, 4> warned_{};  // by level
};

}  // namespace aerodt::engine::simulation
