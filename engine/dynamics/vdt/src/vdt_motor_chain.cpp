#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"

#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr double kRadSPerRpm = 2.0 * kPi / 60.0;

[[nodiscard]] double FiniteOr(double value, double fallback) { return std::isfinite(value) ? value : fallback; }

// The kind of motor is the first one the file names, even in its title row.
[[nodiscard]] std::string MotorTypeIn(std::string_view motor_csv) {
  for (const foundation::records::CsvRow& row : foundation::records::ReadCsv(motor_csv)) {
    if (row.size() < 2 || foundation::text::Stripped(row[0]) != "motor_type") continue;
    std::string type(foundation::text::Stripped(row[1]));
    for (char& letter : type) {
      if (letter >= 'a' && letter <= 'z') letter = static_cast<char>(letter - 'a' + 'A');
    }
    return type;
  }
  return "UNKNOWN";
}

[[nodiscard]] const DriveDatabase& Of(MotorKind kind, const std::shared_ptr<const DriveDatabase>& database) {
  if (!database || database->kind != kind) throw std::invalid_argument("the database of another kind of motor");
  return *database;
}

[[nodiscard]] Propeller PropellerOf(const DriveDatabase& database) {
  return Propeller(database.propeller, database.thrust_coefficient, database.power_coefficient);
}

// Behind a gear the delivery insists on the row alone: a text in it counts as no inertia.
[[nodiscard]] double GearedInertia(const ParameterTable& propeller) {
  return propeller.Find("ixx") ? propeller.FiniteOr("ixx", 0.0) : propeller.Number("ixx");
}

}  // namespace

DriveDatabase DriveDatabase::Read(const std::filesystem::path& folder, const std::string& motor, const std::string& inverter,
                                  const std::string& propeller) {
  const std::filesystem::path parts = folder / "prop";
  const std::string motor_csv = ReadDataFile(parts, "motor_" + motor + ".csv");
  const std::string type = MotorTypeIn(motor_csv);
  if (type != "PMSM" && type != "BLDC") {
    throw std::invalid_argument("Unsupported motor_type: '" + type + "' of the motor " + motor);
  }

  DriveDatabase database;
  database.kind = type == "PMSM" ? MotorKind::kPmsm : MotorKind::kBldc;
  database.motor = ParameterTable::FromCsv(motor_csv);
  database.inverter = ParameterTable::FromCsv(ReadDataFile(parts, "inverter_" + inverter + ".csv"));
  database.propeller = ParameterTable::FromCsv(ReadDataFile(parts, "propeller_" + propeller + ".csv"));
  database.thrust_coefficient = LookupTable::FromCsv(ReadDataFile(parts, "table_CT.csv"));
  database.power_coefficient = LookupTable::FromCsv(ReadDataFile(parts, "table_CP.csv"));
  if (database.kind == MotorKind::kPmsm) {
    database.converter = ParameterTable::FromCsv(ReadDataFile(folder, "3_propulsion_converter.csv"));
    database.battery = BatteryDatabase::Read(folder);
  }
  return database;
}

PmsmChannel::PmsmChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s)
    : database_(std::move(database)),
      converter_(ConverterParameters::FromTable(Of(MotorKind::kPmsm, database_).converter)),
      inverter_(InverterParameters::FromTable(database_->inverter)),
      motor_voltage_max_v_(database_->motor.Number("voltage_max")),
      voltage_cap_v_(MinOf(inverter_.nominal_voltage_v.value_or(kInfinity),
                           database_->motor.Positive("voltage_max").value_or(kInfinity))),
      gear_ratio_(database_->propeller.Number("gear_ratio")),
      gear_efficiency_(database_->motor.Number("gear_efficiency")),
      usable_gear_ratio_(MaxOf(FiniteOr(gear_ratio_, 1.0), 1e-9)),
      usable_gear_efficiency_(MaxOf(FiniteOr(gear_efficiency_, 1.0), 1e-9)),
      propeller_inertia_kg_m2_(GearedInertia(database_->propeller)),
      propeller_speed_max_rpm_(database_->propeller.Positive("max_rpm").value_or(kInfinity)),
      motor_(PmsmParameters::FromTable(database_->motor)),
      battery_(database_->battery),
      propeller_(PropellerOf(*database_)) {
  const double limit = MinOf(motor_.Parameters().current_peak_a, inverter_.current_max_a.value_or(kInfinity));
  if (limit < kInfinity) current_limit_a_ = limit;
  SetTimeStep(time_step_s);
}

void PmsmChannel::SetTimeStep(double seconds) {
  motor_.SetTimeStep(seconds);
  battery_.SetTimeStep(seconds);
}

void PmsmChannel::Initialize(const ChannelStart& start) {
  battery_.Initialize();
  converter_current_a_ = start.converter_current_a;
  motor_.SetState(start.current_a, start.speed_rpm * kRadSPerRpm, start.angle_rad);
  SetControl(0.0);
  Run();
}

void PmsmChannel::SetControl(double throttle, double pitch_deg) { control_ = {.throttle = throttle, .pitch_deg = pitch_deg}; }

void PmsmChannel::Run(double inflow_mps, double air_density_kg_m3) {
  battery_.Run(converter_current_a_);
  converter_current_a_ = motor_.CurrentA();
  converter_now_ = Convert(converter_, battery_.Readings().voltage_v, motor_voltage_max_v_, motor_.CurrentA());
  inverter_now_ = Invert(inverter_, control_.throttle, converter_now_.output_voltage_v, motor_.CurrentA());
  motor_.RunElectrical(inverter_now_.output_voltage_v);

  const double propeller_rpm = Quotient(motor_.Readings().speed_rpm, gear_ratio_);
  propeller_now_ = propeller_.Run(propeller_rpm, inflow_mps, control_.pitch_deg, air_density_kg_m3);
  const double load_torque = Quotient(propeller_now_.torque_nm, gear_ratio_ * gear_efficiency_);
  motor_.RunMechanical(load_torque, propeller_inertia_kg_m2_, gear_ratio_);
}

void PmsmChannel::RunFromBus(double bus_voltage_v, double inflow_mps, double pitch_deg, double air_density_kg_m3,
                             double back_emf_factor, bool cap_voltage) {
  constexpr double kDeadBusV = 1e-6;
  const PmsmReadings& motor = motor_.Readings();  // changes with each of the two steps the motor takes below
  BusReadings now;
  now.bus_voltage_v = MaxOf(0.0, FiniteOr(bus_voltage_v, 0.0));
  now.drive_voltage_v = cap_voltage ? MinOf(now.bus_voltage_v, voltage_cap_v_) : now.bus_voltage_v;
  now.voltage_capped = now.drive_voltage_v < now.bus_voltage_v;
  now.throttle_asked = FiniteOr(control_.throttle, 0.0);
  now.throttle = MinOf(MaxOf(now.throttle_asked, 0.0), 1.0);
  now.throttle_clipped = now.throttle != now.throttle_asked;
  now.pitch_deg = FiniteOr(pitch_deg, 10.0);
  SetControl(now.throttle, now.pitch_deg);

  inverter_now_ = Invert(inverter_, now.throttle, now.drive_voltage_v, motor_.CurrentA());
  motor_.RunElectrical(inverter_now_.output_voltage_v, back_emf_factor, current_limit_a_);

  now.gear_ratio = usable_gear_ratio_;
  now.gear_efficiency = usable_gear_efficiency_;
  now.motor_speed_for_propeller_rpm = FiniteOr(motor.speed_rpm, 0.0);
  now.propeller_speed_rpm = now.motor_speed_for_propeller_rpm / now.gear_ratio;
  propeller_now_ = propeller_.Run(now.propeller_speed_rpm, FiniteOr(inflow_mps, 0.0), now.pitch_deg, air_density_kg_m3);
  now.load_torque_nm = propeller_now_.torque_nm / (now.gear_ratio * now.gear_efficiency);
  motor_.RunMechanical(now.load_torque_nm, propeller_inertia_kg_m2_, now.gear_ratio);

  const double motor_power = FiniteOr(motor.electric_power_w, 0.0);
  const double drive_loss = FiniteOr(inverter_now_.loss_w, 0.0);
  if (now.bus_voltage_v > kDeadBusV && now.drive_voltage_v > kDeadBusV) {
    now.power_w = MaxOf(0.0, motor_power + drive_loss);
    now.current_a = now.power_w / now.bus_voltage_v;
  }
  now.drive_loss_w = MaxOf(0.0, drive_loss);
  now.motor_power_w = MaxOf(0.0, motor_power);
  now.current_limit_a = current_limit_a_.value_or(0.0);
  now.inverter_current_max_a = inverter_.current_max_a.value_or(0.0);
  now.motor_current_a = motor.current_a;
  now.motor_torque_nm = FiniteOr(motor.torque_nm, 0.0);
  now.motor_speed_rpm = FiniteOr(motor.speed_rpm, 0.0);
  now.propeller_inertia_kg_m2 = motor.propeller_inertia_kg_m2;
  now.reflected_inertia_kg_m2 = FiniteOr(motor.reflected_inertia_kg_m2, 0.0);
  now.inertia_kg_m2 = FiniteOr(motor.inertia_kg_m2, 0.0);
  now.at_inverter_current_max =
      inverter_.current_max_a.has_value() && motor.at_current_limit && now.current_limit_a == now.inverter_current_max_a;
  now.at_motor_current_peak = motor.at_current_peak;
  now.over_motor_continuous_current = motor.over_continuous_current;
  now.over_motor_peak_power = motor.over_peak_power;
  now.over_motor_continuous_power = motor.over_continuous_power;
  now.over_motor_peak_torque = motor.over_peak_torque;
  now.over_motor_continuous_torque = motor.over_continuous_torque;
  now.over_motor_speed = now.motor_speed_rpm > motor_.Parameters().speed_max_rpm;
  now.over_propeller_speed = now.propeller_speed_rpm > propeller_speed_max_rpm_;
  bus_now_ = now;
}

BldcChannel::BldcChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s)
    : database_(std::move(database)),
      time_step_s_(time_step_s),
      propeller_inertia_kg_m2_(Of(MotorKind::kBldc, database_).propeller.NumberOr("ixx", 1e-4)),
      motor_(BldcParameters::FromTable(database_->motor)),
      controller_(SpeedControllerParameters::FromTable(database_->inverter)),
      propeller_(PropellerOf(*database_)) {
  SetTimeStep(time_step_s);
}

void BldcChannel::SetTimeStep(double seconds) {
  time_step_s_ = seconds;
  motor_.SetTimeStep(seconds);
  controller_.SetTimeStep(seconds);
}

void BldcChannel::Initialize(const ChannelStart& start) {
  controller_.Initialize();
  motor_.Initialize(start.current_a, start.speed_rpm * kRadSPerRpm);
  SetControl(0.0);
  Run();
}

void BldcChannel::SetControl(double throttle, double pitch_deg) { control_ = {.throttle = throttle, .pitch_deg = pitch_deg}; }

void BldcChannel::Run(double inflow_mps, std::optional<double> bus_voltage_v, double air_density_kg_m3) {
  controller_.Run(control_.throttle, bus_voltage_v);
  motor_.Run(controller_.Readings().output_voltage_v);
  controller_.SetCurrent(motor_.CurrentA());
  propeller_now_ = propeller_.Run(motor_.Readings().speed_rpm, inflow_mps, 0.0, air_density_kg_m3);

  const double excess_torque = motor_.Readings().torque_nm - propeller_now_.torque_nm;
  motor_.Accelerate(Quotient(excess_torque, propeller_inertia_kg_m2_) * time_step_s_);
}

MotorChannel MakeChannel(std::shared_ptr<const DriveDatabase> database, double time_step_s) {
  if (database && database->kind == MotorKind::kBldc) return BldcChannel(std::move(database), time_step_s);
  return PmsmChannel(std::move(database), time_step_s);
}

}  // namespace aerodt::engine::dynamics::vdt
