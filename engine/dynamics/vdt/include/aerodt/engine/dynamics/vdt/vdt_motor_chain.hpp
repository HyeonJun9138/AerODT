#pragma once

// One rotor of the VDT delivery, from its bus to its propeller (vendor/dynamic/physic/propulsion/propulsion.py, class
// EPS). The motor file of the database says which of two chains it is:
//
//   PMSM   battery -> converter -> inverter -> synchronous motor -> gear -> propeller
//   BLDC   speed controller -> brushless motor -> propeller
//
// A channel is given a throttle, takes one time step, and is read. What the delivery has beyond that and AerODT does not
// use is left out: piston engines, holding a speed instead of a throttle, rotors that fail, and the history of every value.

#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <variant>

#include "aerodt/engine/dynamics/vdt/vdt_battery.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_bldc_drive.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_pmsm_drive.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_propeller.hpp"

namespace aerodt::engine::dynamics::vdt {

enum class MotorKind { kPmsm, kBldc };

// The files of one drive. Channels with the same parts share it.
struct DriveDatabase {
  MotorKind kind{};
  ParameterTable motor;
  ParameterTable inverter;  // of a BLDC its speed controller
  ParameterTable propeller;
  LookupTable thrust_coefficient;  // both over the advance ratio and the blade pitch
  LookupTable power_coefficient;
  ParameterTable converter;  // this and the battery only with a PMSM
  BatteryDatabase battery;

  // `folder` holds the database of an aircraft, and its folder `prop` the parts by name: motor_NAME.csv, inverter_NAME.csv
  // and propeller_NAME.csv. Throws std::invalid_argument for a motor that is neither of the two kinds.
  [[nodiscard]] static DriveDatabase Read(const std::filesystem::path& folder, const std::string& motor,
                                          const std::string& inverter, const std::string& propeller);
};

// How the motor of a channel starts. Everything else starts cold and at rest.
struct ChannelStart {
  double speed_rpm{};
  double current_a{};
  double angle_rad{};            // this and the next only of a PMSM
  double converter_current_a{};
};

struct ControlReadings {
  double throttle{};
  double pitch_deg{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("throttle", throttle);
    take("pitch", pitch_deg);
    // Of the ways to control a channel that are left out.
    take("rpm", 0.0);
    take("mixture", 1.0);
    take("magnetos", std::int64_t{3});
  }
};

// What a PMSM channel drew from a shared bus in its last step there, and the limits it met.
struct BusReadings {
  double bus_voltage_v{};
  double drive_voltage_v{};
  double throttle{};
  double throttle_asked{};
  double current_a{};
  double power_w{};
  double drive_loss_w{};
  double motor_power_w{};
  double current_limit_a{};         // zero without a limit
  double inverter_current_max_a{};  // the same
  double motor_current_a{};
  double motor_torque_nm{};
  double motor_speed_rpm{};
  double motor_speed_for_propeller_rpm{};  // the propeller turns with the speed from before the step
  double propeller_speed_rpm{};
  double pitch_deg{};
  double load_torque_nm{};
  double gear_ratio{};
  double gear_efficiency{};
  double propeller_inertia_kg_m2{};
  double reflected_inertia_kg_m2{};
  double inertia_kg_m2{};
  bool voltage_capped{};
  bool throttle_clipped{};
  bool at_inverter_current_max{};
  bool at_motor_current_peak{};
  bool over_motor_continuous_current{};
  bool over_motor_peak_power{};
  bool over_motor_continuous_power{};
  bool over_motor_peak_torque{};
  bool over_motor_continuous_torque{};
  bool over_motor_speed{};
  bool over_propeller_speed{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("shared_bus_voltage", bus_voltage_v);
    take("drive_voltage", drive_voltage_v);
    take("throttle", throttle);
    take("throttle_raw", throttle_asked);
    take("dc_current", current_a);
    take("dc_power", power_w);
    take("drive_loss_power", drive_loss_w);
    take("motor_elec_power", motor_power_w);
    take("current_limit", current_limit_a);
    take("inverter_current_max", inverter_current_max_a);
    take("motor_iq", motor_current_a);
    take("motor_torque", motor_torque_nm);
    take("motor_rpm", motor_speed_rpm);
    take("motor_rpm_for_prop", motor_speed_for_propeller_rpm);
    take("prop_rpm", propeller_speed_rpm);
    take("prop_pitch", pitch_deg);
    take("q_load", load_torque_nm);
    take("gear_ratio", gear_ratio);
    take("gear_efficiency", gear_efficiency);
    take("prop_inertia_raw", propeller_inertia_kg_m2);
    take("prop_inertia_reflected", reflected_inertia_kg_m2);
    take("system_inertia", inertia_kg_m2);
    take("limit_voltage_cap", voltage_capped);
    take("limit_throttle_clip", throttle_clipped);
    take("limit_inverter_current_max", at_inverter_current_max);
    take("limit_motor_current_peak", at_motor_current_peak);
    take("warn_motor_current_cont", over_motor_continuous_current);
    take("limit_motor_power_peak", over_motor_peak_power);
    take("warn_motor_power_cont", over_motor_continuous_power);
    take("limit_motor_torque_peak", over_motor_peak_torque);
    take("warn_motor_torque_cont", over_motor_continuous_torque);
    take("limit_motor_rpm_max", over_motor_speed);
    take("limit_prop_rpm_max", over_propeller_speed);
  }
};

class PmsmChannel {
 public:
  // Throws std::invalid_argument for the database of another kind of motor, and MissingField or std::invalid_argument for
  // a parameter that the model needs and the database does not give as a number.
  PmsmChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s);

  void SetTimeStep(double seconds);
  // Puts every part at its start and runs one step without throttle, so that all of them have something to read. The
  // readings of the shared bus stay those of the last flight, as in the delivery.
  void Initialize(const ChannelStart& start = {});
  void SetControl(double throttle, double pitch_deg = 0.0);
  // One step on the battery and the converter of the channel itself.
  void Run(double inflow_mps = 0.0, double air_density_kg_m3 = kSeaLevelAirDensity);
  // One step on a bus that all channels of an aircraft share. The inverter and the motor cap the voltage unless told not
  // to, and what is not finite counts as zero, the pitch as ten degrees. The battery and the converter stand still.
  void RunFromBus(double bus_voltage_v, double inflow_mps, double pitch_deg,
                  double air_density_kg_m3 = kSeaLevelAirDensity, double back_emf_factor = 1.0, bool cap_voltage = true);

  [[nodiscard]] const DriveDatabase& Database() const { return *database_; }
  [[nodiscard]] const PmsmReadings& MotorNow() const { return motor_.Readings(); }
  [[nodiscard]] const BatteryReadings& BatteryNow() const { return battery_.Readings(); }
  [[nodiscard]] const PropellerReadings& PropellerNow() const { return propeller_now_; }
  [[nodiscard]] const ControlReadings& ControlNow() const { return control_; }
  // Nothing before the first step on a shared bus.
  [[nodiscard]] const std::optional<BusReadings>& BusNow() const { return bus_now_; }

  // Every reading by the names of the delivery and in its order: take(part, name, value).
  template <typename Take>
  void ForEachReading(Take&& take) const {
    const auto part = [&](std::string_view of) {
      return [&take, of](std::string_view name, const auto& value) { take(of, name, value); };
    };
    MotorNow().ForEach(part("motor"));
    BatteryNow().ForEach(part("battery"));
    converter_now_.ForEach(part("converter"));
    inverter_now_.ForEach(part("inverter"));
    propeller_now_.ForEach(part("propeller"));
    control_.ForEach(part("control"));
    if (bus_now_) bus_now_->ForEach(part("eps"));
  }

 private:
  std::shared_ptr<const DriveDatabase> database_;
  ConverterParameters converter_;
  InverterParameters inverter_;
  double motor_voltage_max_v_;
  double voltage_cap_v_;  // of a shared bus, infinite without one
  std::optional<double> current_limit_a_;
  // The gear as the file has it, for Run, and as RunFromBus takes it, never zero or less.
  double gear_ratio_;
  double gear_efficiency_;
  double usable_gear_ratio_;
  double usable_gear_efficiency_;
  double propeller_inertia_kg_m2_;
  double propeller_speed_max_rpm_;
  PmsmMotor motor_;
  Battery battery_;
  Propeller propeller_;
  double converter_current_a_{};
  ConverterReadings converter_now_;
  InverterReadings inverter_now_;
  PropellerReadings propeller_now_;
  ControlReadings control_;
  std::optional<BusReadings> bus_now_;
};

class BldcChannel {
 public:
  // Throws like PmsmChannel.
  BldcChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s);

  void SetTimeStep(double seconds);
  void Initialize(const ChannelStart& start = {});
  void SetControl(double throttle, double pitch_deg = 0.0);
  // One step. Without a bus voltage the nominal one of the speed controller is there.
  void Run(double inflow_mps = 0.0, std::optional<double> bus_voltage_v = std::nullopt,
           double air_density_kg_m3 = kSeaLevelAirDensity);

  [[nodiscard]] const DriveDatabase& Database() const { return *database_; }
  [[nodiscard]] const BldcReadings& MotorNow() const { return motor_.Readings(); }
  [[nodiscard]] const SpeedControllerReadings& ControllerNow() const { return controller_.Readings(); }
  [[nodiscard]] const PropellerReadings& PropellerNow() const { return propeller_now_; }
  [[nodiscard]] const ControlReadings& ControlNow() const { return control_; }

  template <typename Take>
  void ForEachReading(Take&& take) const {
    const auto part = [&](std::string_view of) {
      return [&take, of](std::string_view name, const auto& value) { take(of, name, value); };
    };
    MotorNow().ForEach(part("motor"));
    ControllerNow().ForEach(part("esc"));
    propeller_now_.ForEach(part("propeller"));
    control_.ForEach(part("control"));
  }

 private:
  std::shared_ptr<const DriveDatabase> database_;
  double time_step_s_;
  double propeller_inertia_kg_m2_;
  BldcMotor motor_;
  SpeedController controller_;
  Propeller propeller_;
  PropellerReadings propeller_now_;
  ControlReadings control_;
};

using MotorChannel = std::variant<PmsmChannel, BldcChannel>;
// The channel that the motor of the database asks for.
[[nodiscard]] MotorChannel MakeChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s);

}  // namespace aerodt::engine::dynamics::vdt
