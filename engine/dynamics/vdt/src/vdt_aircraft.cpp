#include "aerodt/engine/dynamics/vdt/vdt_aircraft.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <initializer_list>
#include <map>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <utility>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::math::Vector3;
using foundation::numeric::ShortestText;
using foundation::records::MissingField;
using foundation::records::Problem;
using foundation::records::ProblemKind;
using foundation::records::RealFromText;
using foundation::text::Stripped;

// Those of the wings belong to a complete database as well.
constexpr std::array<std::string_view, 8> kRequiredFiles{
    "1_configuration.csv", "1_geometry.csv",      "2_weight.csv",          "3_propulsion_rotors.csv",
    "6_landing_gear.csv",  "aero/aero_clean.csv", "aero/aero_control.csv", "aero/aero_dynamic.csv",
};

[[nodiscard]] std::string TextOf(std::filesystem::path path) {
  const std::u8string text = path.make_preferred().u8string();
  return {text.begin(), text.end()};
}

void RequireDatabase(const std::filesystem::path& folder) {
  if (!std::filesystem::exists(folder)) {
    throw Problem(ProblemKind::kSystem, "Aircraft database directory does not exist: " + TextOf(folder));
  }
  if (!std::filesystem::is_directory(folder)) {
    throw Problem(ProblemKind::kSystem, "Aircraft database path is not a directory: " + TextOf(folder));
  }
  std::string missing;
  for (const std::string_view file : kRequiredFiles) {
    if (!std::filesystem::exists(folder / file)) missing += "\n  - " + TextOf(folder / file);
  }
  if (!missing.empty()) {
    throw Problem(ProblemKind::kSystem, "Aircraft database is missing required Dynamic runtime files:" + missing);
  }
}

[[nodiscard]] DataTable TableIn(const std::filesystem::path& file) { return DataTable::FromCsv(ReadDataFile(file)); }

// One whose columns are looked at right away. What stands in them comes up only where it is used.
[[nodiscard]] DataTable TableWith(const std::filesystem::path& file, std::initializer_list<std::string_view> columns) {
  DataTable table = TableIn(file);
  if (table.RowCount() == 0) return table;
  for (const std::string_view name : columns) {
    if (!table.Has(name)) throw MissingField(std::string(name));
  }
  return table;
}

enum class ColumnKind { kWords, kWholeNumbers, kNumbers };

// The delivery reads its tables with pandas, which makes numbers of a column that holds nothing else, and whole ones only
// where no cell is missing.
[[nodiscard]] ColumnKind KindOf(const DataTable& table, std::string_view name) {
  bool whole = true;
  for (std::size_t row = 0; row < table.RowCount(); ++row) {
    const std::optional<std::string_view> cell = table.Cell(row, name);
    if (cell && !RealFromText(*cell)) return ColumnKind::kWords;
    whole = whole && cell && cell->find_first_of(".eEnN") == std::string_view::npos;
  }
  return whole ? ColumnKind::kWholeNumbers : ColumnKind::kNumbers;
}

// A cell as the delivery turns it into a text: "nan" for a missing one, and for a 1 among numbers "1" or "1.0".
[[nodiscard]] std::string TextIn(const DataTable& table, std::size_t row, std::string_view name) {
  const std::optional<std::string_view> cell = table.Cell(row, name);
  if (!cell) return "nan";
  const ColumnKind kind = KindOf(table, name);
  if (kind == ColumnKind::kWords) return std::string(*cell);
  const double number = NumberIn(*cell);
  return kind == ColumnKind::kWholeNumbers ? std::to_string(std::llround(number)) : ShortestText(number);
}

[[nodiscard]] std::string LowerCase(std::string_view text) {
  std::string lower(text);
  for (char& letter : lower) {
    if (letter >= 'A' && letter <= 'Z') letter = static_cast<char>(letter - 'A' + 'a');
  }
  return lower;
}

[[nodiscard]] std::string_view LastCharacterOf(std::string_view text) {
  std::size_t start = 0;
  for (std::size_t next = 0; next < text.size();) {
    start = next;
    static_cast<void>(foundation::text::NextCharacter(text, next));
  }
  return text.substr(start);
}

[[nodiscard]] Vector3 StationIn(const DataTable& table, std::size_t row) {
  return {table.Number(row, "x"), table.Number(row, "y"), table.Number(row, "z")};
}

// The number of a column in the row that has this name, the last one of several. A text anywhere in the column makes texts of
// all its numbers for the delivery, and with those it cannot fly.
[[nodiscard]] std::optional<double> NumberOf(const DataTable& table, std::string_view names, std::string_view name,
                                             std::string_view column) {
  for (std::size_t row = table.RowCount(); row-- > 0;) {
    if (table.Cell(row, names) == name) return table.Numbers(column)[row];
  }
  return std::nullopt;
}

[[nodiscard]] MassProperties MassIn(const DataTable& table) {
  const auto value_of = [&](std::string_view name) { return NumberOf(table, "parameter", name, "value"); };
  const std::optional<double> mass = value_of("mtow");
  if (!mass) throw MissingField("mass");
  return {.mass_kg = *mass,
          .inertia_xx_kg_m2 = value_of("ixx").value_or(0.0),
          .inertia_yy_kg_m2 = value_of("iyy").value_or(0.0),
          .inertia_zz_kg_m2 = value_of("izz").value_or(0.0),
          .inertia_xz_kg_m2 = value_of("ixz").value_or(0.0)};
}

[[nodiscard]] std::optional<Vector3> CentreOfGravityIn(const DataTable& table) {
  const auto along = [&](std::string_view axis) { return NumberOf(table, "element", "cg", axis); };
  const std::optional<double> x = along("x"), y = along("y"), z = along("z");
  return x && y && z ? std::optional(Vector3{*x, *y, *z}) : std::nullopt;
}

[[nodiscard]] double DirectionIn(std::string_view cell) {
  const std::string text = LowerCase(Stripped(cell));
  if (text == "cw") return 1.0;
  if (text == "ccw") return -1.0;
  return RealFromText(text).value_or(1.0);
}

[[nodiscard]] bool IsYes(std::string_view cell) {
  const std::string text = LowerCase(Stripped(cell));
  return text == "true" || text == "1" || text == "t" || text == "yes";
}

// The drives of an aircraft by their parts, so that each is read once.
class DriveShelf {
 public:
  explicit DriveShelf(std::filesystem::path folder) : folder_(std::move(folder)) {}

  [[nodiscard]] std::shared_ptr<const DriveDatabase> Take(const std::string& motor, const std::string& inverter,
                                                          const std::string& propeller) {
    std::shared_ptr<const DriveDatabase>& drive = drives_[{motor, inverter, propeller}];
    if (!drive) drive = std::make_shared<const DriveDatabase>(DriveDatabase::Read(folder_, motor, inverter, propeller));
    return drive;
  }

 private:
  std::filesystem::path folder_;
  std::map<std::tuple<std::string, std::string, std::string>, std::shared_ptr<const DriveDatabase>> drives_;
};

[[nodiscard]] RotorInstallation RotorIn(const DataTable& table, std::size_t row, DriveShelf& drives) {
  const auto text_or = [&](std::string_view name, std::string_view fallback) {
    return table.Has(name) ? TextIn(table, row, name) : std::string(fallback);
  };
  const std::optional<std::string_view> id = table.Cell(row, "element");
  RotorInstallation rotor;
  rotor.drive = drives.Take(TextIn(table, row, "motor"), TextIn(table, row, "inverter"), TextIn(table, row, "propeller"));
  rotor.direction = DirectionIn(TextIn(table, row, "direction"));
  rotor.station_m = StationIn(table, row);
  rotor.pitch_deg = table.Number(row, "pitch");
  rotor.roll_deg = table.Number(row, "roll");
  rotor.yaw_deg = table.Number(row, "yaw");
  if (!id || KindOf(table, "element") != ColumnKind::kWords) throw std::invalid_argument("a rotor without a name in words");
  rotor.id = *id;
  rotor.throttle_actuator = Stripped(text_or("throttle_actuator", "throttle" + std::string(LastCharacterOf(rotor.id))));
  rotor.tiltable = IsYes(text_or("is_tiltable", "False"));
  rotor.tilt_actuator = Stripped(text_or("tilt_actuator", "none"));
  rotor.hover_pitch_deg = table.Has("mc_pitch") ? table.Number(row, "mc_pitch") : rotor.pitch_deg;
  rotor.cruise_pitch_deg = table.Has("fw_pitch") ? table.Number(row, "fw_pitch") : rotor.pitch_deg;
  rotor.runs_in_hover = IsYes(text_or("mc_active", "True"));
  rotor.runs_in_cruise = IsYes(text_or("fw_active", "False"));
  return rotor;
}

// A name that comes again takes the place of the first one.
[[nodiscard]] std::vector<RotorInstallation> RotorsIn(const std::filesystem::path& folder) {
  const DataTable table = TableIn(folder / "3_propulsion_rotors.csv");
  DriveShelf drives(folder);
  std::vector<RotorInstallation> rotors;
  for (std::size_t row = 0; row < table.RowCount(); ++row) {
    RotorInstallation rotor = RotorIn(table, row, drives);
    const auto known = std::find_if(rotors.begin(), rotors.end(), [&](const auto& other) { return other.id == rotor.id; });
    if (known == rotors.end()) {
      rotors.push_back(std::move(rotor));
    } else {
      *known = std::move(rotor);
    }
  }
  return rotors;
}

// One battery feeds all rotors. Without rotors there is nothing to feed, without its file every channel has a supply of
// its own.
[[nodiscard]] std::optional<BatteryDatabase> BatteryIn(const std::filesystem::path& folder,
                                                       const std::vector<RotorInstallation>& rotors) {
  if (rotors.empty()) return std::nullopt;
  const MotorKind kind = rotors.front().drive->kind;
  if (std::any_of(rotors.begin(), rotors.end(), [&](const auto& rotor) { return rotor.drive->kind != kind; })) {
    throw std::invalid_argument(
        "Mixed electric rotor motor types are not supported for a shared aircraft battery bus: ['BLDC', 'PMSM']");
  }
  if (!std::filesystem::exists(folder / "3_propulsion_battery.csv")) return std::nullopt;
  return BatteryDatabase::Read(folder);
}

[[nodiscard]] std::vector<LandingGear> WheelsIn(const DataTable& table, const Vector3& centre_of_gravity_m) {
  std::vector<LandingGear> wheels;
  for (std::size_t row = 0; row < table.RowCount(); ++row) {
    wheels.push_back({
        .name = TextIn(table, row, "name"),
        .position_body_m = models::ArmFromStation(centre_of_gravity_m, StationIn(table, row)),
        .spring_n_per_m = table.Number(row, "spring_coeff"),
        .compression_damping_n_s_per_m = table.Number(row, "damping_coeff"),
        .rebound_damping_n_s_per_m = table.Number(row, "damping_coeff_rebound"),
        .static_friction = table.Number(row, "static_friction"),
        .dynamic_friction = table.Number(row, "dynamic_friction"),
    });
  }
  return wheels;
}

}  // namespace

AircraftDatabase AircraftDatabase::Read(const std::filesystem::path& folder, std::string id) {
  RequireDatabase(folder);
  AircraftDatabase aircraft;
  aircraft.id = id.empty() ? TextOf(std::filesystem::canonical(folder).filename()) : std::move(id);
  const DataTable weight = TableWith(folder / "2_weight.csv", {"parameter", "value"});
  const DataTable geometry = TableWith(folder / "1_geometry.csv", {"element", "x", "y", "z"});
  aircraft.rotors = RotorsIn(folder);
  aircraft.battery = BatteryIn(folder, aircraft.rotors);
  const DataTable gear = TableIn(folder / "6_landing_gear.csv");
  // Of several faults the delivery names the one it meets first: a mass or a centre of gravity that is not there comes last.
  const std::optional<Vector3> centre_of_gravity_m = CentreOfGravityIn(geometry);
  aircraft.wheels = WheelsIn(gear, centre_of_gravity_m.value_or(Vector3{}));
  aircraft.mass = MassIn(weight);
  if (!centre_of_gravity_m) throw MissingField("cg_x");
  aircraft.centre_of_gravity_m = *centre_of_gravity_m;
  return aircraft;
}

void AircraftDatabase::MoveCentreOfGravityToRotors() {
  if (rotors.empty()) return;
  const auto mean = [&](double Vector3::* axis) {
    const double total = foundation::numeric::SumOf(rotors, [&](const auto& rotor) { return rotor.station_m.*axis; });
    return total / static_cast<double>(rotors.size());
  };
  const Vector3 centre{mean(&Vector3::x), mean(&Vector3::y), mean(&Vector3::z)};
  const Vector3 shift = centre - centre_of_gravity_m;
  centre_of_gravity_m = centre;
  for (LandingGear& wheel : wheels) wheel.position_body_m = wheel.position_body_m + Vector3{shift.x, -shift.y, shift.z};
}

}  // namespace aerodt::engine::dynamics::vdt
