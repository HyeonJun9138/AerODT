#include "aerodt/engine/dynamics/vdt/vdt_definition.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstddef>
#include <filesystem>
#include <stdexcept>
#include <utility>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::math::Vector3;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using models::AeroAxis;
using models::ControlSurface;

constexpr std::array<std::string_view, models::kControlSurfaceCount> kSurfaceNames{"ail", "lrv", "rrv"};

[[nodiscard]] DataTable TableIn(const std::filesystem::path& file) { return DataTable::FromCsv(ReadDataFile(file)); }

// The last row with this name, nothing without one.
[[nodiscard]] std::optional<std::size_t> RowNamed(const DataTable& table, std::string_view column, std::string_view name) {
  for (std::size_t row = table.RowCount(); row-- > 0;) {
    if (table.Cell(row, column) == name) return row;
  }
  return std::nullopt;
}

[[nodiscard]] foundation::math::Matrix3 InertiaIn(const DataTable& weights) {
  const auto about = [&](std::string_view name) {
    const auto row = RowNamed(weights, "parameter", name);
    return row ? weights.Number(*row, "value") : 0.0;
  };
  const double xy = about("ixy"), xz = about("ixz"), yz = about("iyz");
  return {{about("ixx"), xy, xz, xy, about("iyy"), yz, xz, yz, about("izz")}};
}

[[nodiscard]] Vector3 AeroReferenceIn(const DataTable& geometry) {
  const auto row = RowNamed(geometry, "element", "aerorp");
  if (!row) throw foundation::records::MissingField("aerorp_x");
  return {geometry.Number(*row, "x"), geometry.Number(*row, "y"), geometry.Number(*row, "z")};
}

// The symmetric travel that the actuator and every table of its increments have.
[[nodiscard]] double SurfaceLimitDeg(const DataTable& actuators, const Aerodynamics& aerodynamics, ControlSurface surface) {
  const std::string name(kSurfaceNames[static_cast<std::size_t>(surface)]);
  const auto row = RowNamed(actuators, "actuator_name", name);
  if (!row) throw foundation::records::MissingField(name);
  std::vector<double> bounds{-actuators.Number(*row, "min"), actuators.Number(*row, "max")};
  bool has_table = false;
  for (std::size_t axis = 0; axis < models::kAeroAxisCount; ++axis) {
    for (const auto& [of, table] : aerodynamics.SurfaceTables(static_cast<AeroAxis>(axis))) {
      if (of != surface) continue;
      has_table = true;
      bounds.push_back(-table.XAxis().front());
      bounds.push_back(table.XAxis().back());
    }
  }
  const bool usable = std::ranges::all_of(bounds, [](double bound) { return std::isfinite(bound) && bound > 0; });
  if (!has_table || !usable || actuators.Cell(*row, "unit") != "deg") {
    throw std::invalid_argument("VDT " + name + " 구동기와 공력표의 조종면 범위를 확인하세요.");
  }
  return *std::ranges::min_element(bounds);
}

void TakeWing(DeliveredAircraft& aircraft, const Aerodynamics& aerodynamics) {
  aircraft.wing_area_m2 = aerodynamics.Wing().area_m2;
  aircraft.span_m = aerodynamics.Wing().span_m;
  aircraft.chord_m = aerodynamics.Wing().chord_m;
  for (std::size_t i = 0; i < models::kAeroAxisCount; ++i) {
    const auto axis = static_cast<AeroAxis>(i);
    const LookupTable& clean = aerodynamics.AirframeTable(axis);
    if (clean.Kind() != LookupTable::Shape::kNone) aircraft.airframe[i] = std::make_shared<const DeliveredTable>(clean);
    for (const auto& [surface, table] : aerodynamics.SurfaceTables(axis)) {
      aircraft.surface[static_cast<std::size_t>(surface)][i] = std::make_shared<const DeliveredTable>(table);
    }
  }
}

// All rotors are built alike, so the first one speaks for them.
void TakeRotors(DeliveredAircraft& aircraft, const AircraftDatabase& database) {
  for (const RotorInstallation& rotor : database.rotors) {
    aircraft.rotor_arms_m.push_back(models::ArmFromStation(database.centre_of_gravity_m, rotor.station_m));
    // The plant turns the reaction torque of a rotor with `direction` (cw +1, ccw -1) about its thrust axis. The sense of the
    // law is the yaw that torque makes on an upright rotor, the opposite sign.
    aircraft.rotor_senses.push_back(-static_cast<int>(foundation::numeric::RoundToInteger(rotor.direction)));
  }
  if (database.rotors.empty()) throw std::out_of_range("list index out of range");
  const DriveDatabase& drive = *database.rotors.front().drive;
  const ParameterTable& propeller = drive.propeller;
  const auto or_else = [](double value, double instead) { return value != 0.0 ? value : instead; };
  const double blades = propeller.NumberOr("num_blades", 2.0);
  if (!(std::fabs(blades) < 1e6)) throw std::invalid_argument("VDT 프로펠러의 깃 수를 확인하세요.");
  aircraft.blades = static_cast<int>(blades);
  aircraft.rotor_diameter_m = propeller.Number("diameter");
  aircraft.gear_ratio = or_else(propeller.NumberOr("gear_ratio", 1.0), 1.0);
  aircraft.propeller_inertia_kgm2 = propeller.NumberOr("ixx", 0.0);
  aircraft.blade_min_deg = propeller.NumberOr("min_pitch", 0.0);
  aircraft.blade_max_deg = or_else(propeller.NumberOr("max_pitch", 0.0), aircraft.blade_min_deg);
  aircraft.thrust_coefficient = std::make_shared<const DeliveredTable>(drive.thrust_coefficient);
  aircraft.power_coefficient = std::make_shared<const DeliveredTable>(drive.power_coefficient);
  aircraft.hover_rps = models::HoverSpeedRps(aircraft.mass_kg, aircraft.rotor_diameter_m,
                                             aircraft.thrust_coefficient->At(0.0, aircraft.blade_min_deg));
  const double motor_rpm = drive.motor.NumberOr("rpm_max", 0.0);
  aircraft.motor_rpm_limit = motor_rpm != 0.0 ? motor_rpm : propeller.Number("max_rpm") * aircraft.gear_ratio;
}

// The number at the end of a name, or -1.
[[nodiscard]] long long VersionOf(std::string_view name) {
  const auto digit = [](char letter) { return letter >= '0' && letter <= '9'; };
  const auto last = std::find_if(name.rbegin(), name.rend(), digit);
  const auto before = std::find_if_not(last, name.rend(), digit);
  long long version = -1;
  std::from_chars(name.data() + (name.rend() - before), name.data() + (name.rend() - last), version);
  return version;
}

}  // namespace

DeliveredAircraft DeliveredAircraft::Read(const std::filesystem::path& folder, const PlantDatabase& database,
                                          const RateAxisBlend& incidence_blend) {
  if (!(0 <= incidence_blend.low_deg && incidence_blend.low_deg < incidence_blend.high_deg && incidence_blend.high_deg <= 90)) {
    throw std::invalid_argument("VDT 받음각 보간 범위를 확인하세요.");
  }
  const AircraftDatabase& parts = *database.aircraft;
  DeliveredAircraft aircraft;
  aircraft.database = parts.id;
  aircraft.incidence_blend = incidence_blend;
  aircraft.mass_kg = parts.mass.mass_kg;
  aircraft.inertia_kgm2 = InertiaIn(TableIn(folder / "2_weight.csv"));
  aircraft.aero_arm_m = models::ArmFromStation(parts.centre_of_gravity_m, AeroReferenceIn(TableIn(folder / "1_geometry.csv")));
  TakeWing(aircraft, *database.aerodynamics);
  TakeRotors(aircraft, parts);

  std::optional<double> lowest, least_grip;
  for (const LandingGear& wheel : parts.wheels) {
    lowest = lowest ? MaxOf(*lowest, wheel.position_body_m.z) : wheel.position_body_m.z;
    least_grip = least_grip ? MinOf(*least_grip, wheel.static_friction) : wheel.static_friction;
  }
  aircraft.clearance_m = lowest.value_or(0.0);
  aircraft.gear_friction = least_grip.value_or(0.0);

  const DataTable actuators = TableIn(folder / "7_actuator.csv");
  for (std::size_t i = 0; i < models::kControlSurfaceCount; ++i) {
    aircraft.surface_limits_deg[i] = SurfaceLimitDeg(actuators, *database.aerodynamics, static_cast<ControlSurface>(i));
  }
  if (parts.battery) {
    const ParameterTable& battery = parts.battery->parameters;
    aircraft.cell_cutoff_v = battery.NumberOr("cutoffvoltage", 0.0);
    aircraft.cell_resistance_ohm = battery.NumberOr("resistance", 0.0);
    aircraft.cell_rate_limit = battery.NumberOr("crate_max", 0.0);
    aircraft.battery_capacity_ah = BatteryParameters::FromTable(battery).capacity_ah;
  }
  return aircraft;
}

std::optional<std::string> DeliveredVersion(const std::filesystem::path& databases, std::string_view name) {
  std::vector<std::string> versions;
  if (!std::filesystem::is_directory(databases)) return std::nullopt;
  for (const auto& entry : std::filesystem::directory_iterator(databases)) {
    if (!std::filesystem::is_regular_file(entry.path() / "0_initial.csv")) continue;
    const std::u8string text = entry.path().filename().u8string();
    versions.emplace_back(text.begin(), text.end());
  }
  std::ranges::sort(versions);
  std::optional<std::string> newest;
  for (const std::string& version : versions) {
    if (version == name) return version;
    if (version.starts_with(name) && (!newest || VersionOf(version) > VersionOf(*newest))) newest = version;
  }
  return newest;
}

}  // namespace aerodt::engine::dynamics::vdt
