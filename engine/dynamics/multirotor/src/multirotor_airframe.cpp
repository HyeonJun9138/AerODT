#include "aerodt/engine/dynamics/multirotor/multirotor_airframe.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::multirotor {
namespace {

using foundation::math::Matrix3;
using foundation::math::Vector3;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Interpolate;
using foundation::numeric::kPi;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::SumOf;
using foundation::numeric::Trapezoid;
using foundation::numeric::ZeroDivision;
using foundation::records::Json;
using foundation::records::MissingField;

[[nodiscard]] Vector3 VectorOf(const Json& three) {
  if (three.AsList().size() != 3) throw std::invalid_argument("three coordinates are needed");
  return {three.At(0).AsReal(), three.At(1).AsReal(), three.At(2).AsReal()};
}
[[nodiscard]] Vector3 VectorOr(const Json& record, std::string_view key, const Vector3& otherwise = {}) {
  const Json* three = record.Find(key);
  return three ? VectorOf(*three) : otherwise;
}
[[nodiscard]] std::vector<double> ColumnOf(const Json& list) {
  std::vector<double> values;
  for (const Json& value : list.AsList()) values.push_back(value.AsReal());
  return values;
}

// A name or a shape in an error text, whatever stands there.
[[nodiscard]] std::string Said(const Json& value) {
  return value.IsText() ? value.AsText() : value.IsNull() ? "None" : value.Dump();
}

// scale * (square * E - d d^T): how far mass lies from the axes through a point, for a direction or a distance `d`.
[[nodiscard]] Matrix3 AboutAxes(double scale, double square, const Vector3& d) {
  const double along[3] = {d.x, d.y, d.z};
  Matrix3 result;
  for (int row = 0; row < 3; ++row) {
    for (int column = 0; column < 3; ++column) {
      result.values[static_cast<std::size_t>(row * 3 + column)] =
          scale * ((row == column ? square : 0.0) - along[row] * along[column]);
    }
  }
  return result;
}

[[nodiscard]] Matrix3 Box(double mass_kg, const Vector3& size_m) {
  const double xx = size_m.x * size_m.x, yy = size_m.y * size_m.y, zz = size_m.z * size_m.z;
  return Matrix3::Diagonal((yy + zz) * mass_kg / 12.0, (xx + zz) * mass_kg / 12.0, (xx + yy) * mass_kg / 12.0);
}

// A thin uniform rod about its middle.
[[nodiscard]] Matrix3 Rod(double mass_kg, double length_m, const Vector3& direction) {
  return AboutAxes(mass_kg * length_m * length_m / 12.0, 1.0, direction / direction.Norm());
}

[[nodiscard]] double SpinOf(const Json& rotor) {
  std::string turning = rotor.At("spin").AsText();
  std::transform(turning.begin(), turning.end(), turning.begin(),
                 [](char letter) { return letter >= 'A' && letter <= 'Z' ? static_cast<char>(letter - 'A' + 'a') : letter; });
  if (turning == "ccw") return 1.0;
  if (turning == "cw") return -1.0;
  throw MissingField(turning);
}

// The part that makes the difference to another flying mass, at the payload's centre.
[[nodiscard]] std::optional<MassProperties> PayloadChange(const Json& masses, double base_kg, double mass_kg) {
  if (!(masses.At("empty_kg").AsReal() < mass_kg && mass_kg <= masses.At("maximum_kg").AsReal())) {
    throw std::invalid_argument("비행 질량은 빈 무게보다 크고 최대 이륙 질량 이하여야 합니다.");
  }
  CompensatedSum weight;
  Vector3 moment;
  bool carried = false;
  for (const Json& entry : masses.At("breakdown").AsList()) {
    if (!entry.Flag("payload")) continue;
    const double kg = entry.At("kg").AsReal();
    weight.Add(kg);
    moment = moment + kg * VectorOf(entry.At("at_m"));
    carried = true;
  }
  if (!carried) throw ZeroDivision("division by zero");
  const double difference = mass_kg - base_kg;
  if (difference == 0.0) return std::nullopt;
  return MassProperties{difference, moment / weight.Value(), {}};
}

// From the aircraft frame (z up) to the body frame (z down). Adding to zero leaves no zero with a minus sign.
[[nodiscard]] Vector3 Turned(const Vector3& up) { return {0.0 + up.x, 0.0 + up.y, 0.0 - up.z}; }
[[nodiscard]] std::vector<Vector3> AboutCentre(const std::vector<Vector3>& points_up, const Vector3& centre) {
  std::vector<Vector3> body;
  for (const Vector3& point : points_up) body.push_back(Turned(point - centre));
  return body;
}

}  // namespace

std::vector<MassProperties> PartsOf(const Json& entry, std::span<const Vector3> hubs_m) {
  const double mass = entry.At("kg").AsReal();
  const Vector3 at = VectorOr(entry, "at_m");
  const std::string shape = Said(entry.Get("shape", "point"));
  if (shape == "point") return {{mass, at, {}}};
  if (shape == "box") return {{mass, at, Box(mass, VectorOf(entry.At("size_m")))}};
  if (shape == "ring") {  // thin horizontal ring
    const double radius = entry.At("radius_m").AsReal();
    const double whole = mass * radius * radius;
    return {{mass, at, Matrix3::Diagonal(whole * 0.5, whole * 0.5, whole)}};
  }
  if (shape == "spokes") {  // thin rods out from the centre in the horizontal plane
    const double count = std::trunc(entry.At("count").AsReal());
    const double inner = entry.At("from_m").AsReal();
    const double outer = entry.At("to_m").AsReal();
    const double each = Quotient(mass, count);
    const double middle = 0.5 * (inner + outer);
    const double start = entry.RealOr("start_deg", 0.0);
    std::vector<MassProperties> rods;
    for (int k = 0; k < count; ++k) {
      const double angle = Radians(start + 360.0 * k / count);
      const Vector3 outward{std::cos(angle), std::sin(angle), 0.0};
      rods.push_back({each, at + middle * outward, Rod(each, outer - inner, outward)});
    }
    return rods;
  }
  if (shape == "skids") {  // two rods along x
    const double half = 0.5 * entry.At("track_m").AsReal();
    const Matrix3 rod = Rod(0.5 * mass, entry.At("length_m").AsReal(), {1.0, 0.0, 0.0});
    return {{0.5 * mass, at + Vector3{0.0, -half, 0.0}, rod}, {0.5 * mass, at + Vector3{0.0, half, 0.0}, rod}};
  }
  if (shape == "per_rotor") {  // the same part at every hub
    const double each = Quotient(mass, static_cast<double>(hubs_m.size()));
    const Vector3 offset = VectorOr(entry, "offset_m");
    Matrix3 own;
    if (const Json* disc = entry.Find("disc_m")) {  // turning blades: a rod's inertia averaged over a turn
      const double diameter = disc->AsReal();
      const double across = each * diameter * diameter / 24.0;
      own = Matrix3::Diagonal(across, across, across * 2.0);
    }
    std::vector<MassProperties> parts;
    for (const Vector3& hub : hubs_m) parts.push_back({each, hub + offset, own});
    return parts;
  }
  throw std::invalid_argument("질량 항목의 모양을 확인하세요: " + Said(entry.Get("name")) + " (" + shape + ")");
}

MassProperties MassPropertiesOf(const Json& breakdown, std::span<const Vector3> hubs_m,
                                const std::optional<MassProperties>& extra) {
  std::vector<MassProperties> parts;
  for (const Json& entry : breakdown.AsList()) {
    for (MassProperties& part : PartsOf(entry, hubs_m)) parts.push_back(part);
  }
  if (extra) parts.push_back(*extra);
  if (parts.empty()) throw ZeroDivision("division by zero");

  MassProperties whole;
  whole.mass_kg = SumOf(parts, [](const MassProperties& part) { return part.mass_kg; });
  Vector3 moment;
  for (const MassProperties& part : parts) moment = moment + part.mass_kg * part.centre_m;
  whole.centre_m = moment / whole.mass_kg;
  for (const MassProperties& part : parts) {
    const Vector3 away = part.centre_m - whole.centre_m;
    const Matrix3 moved = AboutAxes(part.mass_kg, away.NormSquared(), away);
    for (std::size_t i = 0; i < whole.inertia_kgm2.values.size(); ++i) {
      whole.inertia_kgm2.values[i] += part.inertia_kgm2.values[i] + moved.values[i];
    }
  }
  return whole;
}

RotorLayout RotorLayout::FromRecord(const Json& rotors) {
  RotorLayout layout;
  for (const Json& rotor : rotors.AsList()) {
    const Json* place = rotor.Find("xyz_m");
    layout.hubs_m.push_back(place ? VectorOf(*place)
                                  : Vector3{rotor.At("x_m").AsReal(), rotor.At("y_m").AsReal(), rotor.At("z_m").AsReal()});
    const double cant = Radians(rotor.RealOr("cant_deg", 0.0));
    const double toward = Radians(rotor.RealOr("cant_toward_deg", 0.0));  // the azimuth the thrust axis leans to
    layout.axes.push_back({std::sin(cant) * std::cos(toward), std::sin(cant) * std::sin(toward), std::cos(cant)});
    layout.spin.push_back(SpinOf(rotor));
  }
  return layout;
}

Airframe Airframe::FromRecord(Json data, Json profile, std::optional<double> mass_kg) {
  const Json& r = data.At("rotors");
  RotorLayout layout = RotorLayout::FromRecord(r.At("layout"));
  const Json& masses = data.At("mass");
  const Json& breakdown = masses.At("breakdown");
  MassProperties whole = MassPropertiesOf(breakdown, layout.hubs_m);
  if (mass_kg) whole = MassPropertiesOf(breakdown, layout.hubs_m, PayloadChange(masses, whole.mass_kg, *mass_kg));
  if (layout.hubs_m.empty()) throw std::invalid_argument("로터가 하나 이상 있어야 합니다.");

  Airframe airframe;
  airframe.mass_kg = whole.mass_kg;
  airframe.centre_m = whole.centre_m;
  const auto& up = whole.inertia_kgm2.values;
  airframe.inertia_kgm2 = {{{0.0 + up[0], 0.0 + up[1], 0.0 - up[2],  //
                             0.0 + up[3], 0.0 + up[4], 0.0 - up[5],  //
                             0.0 - up[6], 0.0 - up[7], 0.0 + up[8]}}};

  airframe.rotors = RotorSet({.diameter_m = r.At("diameter_m").AsReal(),
                              .solidity = r.At("solidity").AsReal(),
                              .lift_slope_per_rad = r.At("lift_slope_per_rad").AsReal(),
                              .pitch_75_rad = Radians(r.At("pitch_75_deg").AsReal()),
                              .profile_drag = r.At("profile_drag").AsReal(),
                              .induced_factor = r.At("induced_power_factor").AsReal(),
                              .descent_limit_mps = r.At("descent_limit_mps").AsReal()});
  const Json& m = data.At("motor");
  airframe.motors = {.rotor_inertia_kgm2 = r.At("inertia_kgm2").AsReal() + m.At("rotor_inertia_kgm2").AsReal(),
                     .time_constant_s = m.At("speed_time_constant_s").AsReal(),
                     .torque_constant_nm_per_a = m.At("torque_constant_nm_per_a").AsReal(),
                     .resistance_ohm = m.At("resistance_ohm").AsReal(),
                     .peak_torque_nm = m.At("peak_torque_nm").AsReal(),
                     .modulation = m.At("modulation").AsReal(),
                     .drag_nm_per_radps = m.At("drag_nm_per_radps").AsReal(),
                     .controller_efficiency = m.At("controller_efficiency").AsReal()};

  const Json& skids = data.At("skids");
  const double half = 0.5 * skids.At("track_m").AsReal();
  std::vector<Vector3> contacts_up;
  for (const Json& x : skids.At("contact_x_m").AsList()) {
    contacts_up.push_back({x.AsReal(), -half, 0.0});
    contacts_up.push_back({x.AsReal(), half, 0.0});
  }
  if (contacts_up.empty()) throw std::invalid_argument("스키드가 땅에 닿는 점이 있어야 합니다.");

  const Json& drag = data.At("drag");
  airframe.id = data.At("id").AsText();
  airframe.name = data.At("name").AsText();
  for (const Json& rotor : r.At("layout").AsList()) airframe.rotor_ids.push_back(rotor.At("id").AsText());
  airframe.layout.hubs_m = AboutCentre(layout.hubs_m, whole.centre_m);
  for (const Vector3& axis : layout.axes) airframe.layout.axes.push_back(Turned(axis));
  airframe.layout.spin = std::move(layout.spin);
  airframe.contacts_m = AboutCentre(contacts_up, whole.centre_m);
  airframe.drag_area_m2 = {drag.At("area_x_m2").AsReal(), drag.At("area_y_m2").AsReal(), drag.At("area_z_m2").AsReal()};
  airframe.drag_centre_m = Turned(VectorOf(drag.At("centre_m")) - whole.centre_m);
  airframe.download_share = data.At("download").At("share").AsReal();
  airframe.download_fade_mps = data.At("download").At("fade_mps").AsReal();
  airframe.hotel_load_w = data.At("hotel_load_w").AsReal();
  airframe.data = std::move(data);
  airframe.profile = std::move(profile);
  return airframe;
}

double Airframe::HoverSpeed(double density_kgm3) const {
  const double each = Quotient(Weight(), static_cast<double>(RotorCount()) * (1.0 - download_share));
  return rotors.SpeedFor(each, 0.0, 0.0, density_kgm3);
}

double Airframe::AeroTorqueCoefficient(double density_kgm3) const {
  constexpr double kSpeed = 100.0;
  return rotors.Loads(kSpeed, 0.0, 0.0, density_kgm3).torque_nm / (kSpeed * kSpeed);
}

double Airframe::BusVoltage(double soc) const {
  const Json& battery = data.At("battery");
  const std::vector<double> nodes = ColumnOf(battery.At("soc"));
  return Interpolate(soc, nodes, ColumnOf(battery.At("cell_ocv_v"))) * battery.At("cells_series").AsReal();
}

Json Airframe::Derived(double density_kgm3) const {
  const double count = static_cast<double>(RotorCount());
  const double hover = HoverSpeed(density_kgm3);
  const Json& battery = data.At("battery");
  const double limiting_bus_v = BusVoltage(battery.At("design_soc_for_limits").AsReal());
  const double top = motors.TopSpeed(limiting_bus_v, AeroTorqueCoefficient(density_kgm3));
  const RotorLoad at_hover = rotors.Loads(hover, 0.0, 0.0, density_kgm3);
  const RotorLoad at_top = rotors.Loads(top, 0.0, 0.0, density_kgm3);
  const std::vector<double> cell_ocv_v = ColumnOf(battery.At("cell_ocv_v"));
  const double kwh = battery.At("capacity_ah").AsReal() * battery.At("cells_series").AsReal() *
                     Trapezoid(cell_ocv_v, ColumnOf(battery.At("soc"))) / 1000.0;
  const auto rounded = [](double value, int digits) { return RoundToDigits(value, digits) + 0.0; };
  return Json::Object({
      {"mass_kg", RoundToDigits(mass_kg, 1)},
      {"cg_m", Json::Array({rounded(centre_m.x, 3), rounded(centre_m.y, 3), rounded(centre_m.z, 3)})},
      {"inertia_kgm2", Json::Object({{"ixx", RoundToInteger(inertia_kgm2(0, 0))},
                                     {"iyy", RoundToInteger(inertia_kgm2(1, 1))},
                                     {"izz", RoundToInteger(inertia_kgm2(2, 2))},
                                     {"ixz", RoundToInteger(inertia_kgm2(0, 2))}})},
      {"disc_loading_n_m2", RoundToDigits(Quotient(Weight(), count * rotors.Area()), 1)},
      {"hover_rpm", RoundToInteger(hover * 30.0 / kPi)},
      {"hover_tip_speed_mps", RoundToDigits(hover * rotors.Radius(), 1)},
      {"hover_thrust_per_rotor_n", RoundToDigits(at_hover.thrust_n, 1)},
      {"weight_per_rotor_n", RoundToDigits(Weight() / count, 1)},
      {"hover_shaft_power_kw", RoundToDigits(count * at_hover.power_w / 1000.0, 1)},
      // Ideal (momentum theory) over actual power of one rotor at its hover thrust.
      {"figure_of_merit",
       RoundToDigits(
           Quotient(at_hover.thrust_n * std::sqrt(at_hover.thrust_n / (2.0 * density_kgm3 * rotors.Area())), at_hover.power_w),
           3)},
      {"top_rpm", RoundToInteger(top * 30.0 / kPi)},
      {"max_thrust_per_rotor_n", RoundToDigits(at_top.thrust_n, 1)},
      {"max_thrust_to_weight", RoundToDigits(count * at_top.thrust_n / Weight(), 3)},
      {"max_thrust_to_weight_at_maximum_mass",
       RoundToDigits(Quotient(count * at_top.thrust_n, data.At("mass").At("maximum_kg").AsReal() * kGravityMps2), 3)},
      {"battery_kwh", RoundToDigits(kwh, 2)},
      {"battery_bus_v_full", RoundToDigits(BusVoltage(1.0), 1)},
  });
}

}  // namespace aerodt::engine::dynamics::multirotor
