#include "aerodt/engine/dynamics/vdt/vdt_aerodynamics.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/engine/control/vdt_transition.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/math/fused_products.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::math::Matrix3;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::MissingField;
using models::AeroAxis;
using models::ControlSurface;

// Below this airspeed the angles say nothing.
constexpr double kStillAirMps = 0.1;

// The coefficients under the names of the files.
constexpr std::array<std::pair<std::string_view, AeroAxis>, models::kAeroAxisCount> kAxisNames{{
    {"CL", AeroAxis::kLift},
    {"CD", AeroAxis::kDrag},
    {"CS", AeroAxis::kSide},
    {"CMX", AeroAxis::kRoll},
    {"CMY", AeroAxis::kPitch},
    {"CMZ", AeroAxis::kYaw},
}};
constexpr std::array<std::pair<std::string_view, ControlSurface>, models::kControlSurfaceCount> kSurfaceNames{{
    {"ail", ControlSurface::kAileron},
    {"lrv", ControlSurface::kLeftRuddervator},
    {"rrv", ControlSurface::kRightRuddervator},
}};

template <typename Kind, std::size_t kCount>
[[nodiscard]] std::optional<Kind> Named(const std::array<std::pair<std::string_view, Kind>, kCount>& names,
                                        std::string_view name) {
  const auto found = std::find_if(names.begin(), names.end(), [&](const auto& entry) { return entry.first == name; });
  return found != names.end() ? std::optional(found->second) : std::nullopt;
}

template <typename Kind>
[[nodiscard]] constexpr std::size_t Index(Kind kind) {
  return static_cast<std::size_t>(kind);
}

// The row with this name, the last one of several.
[[nodiscard]] std::size_t RowNamed(const DataTable& table, std::string_view column, std::string_view name) {
  for (std::size_t row = table.RowCount(); row-- > 0;) {
    if (table.Cell(row, column) == name) return row;
  }
  throw MissingField(std::string(name));
}

// The different values of a column in ascending order.
[[nodiscard]] std::vector<double> AxisOf(std::vector<double> column) {
  if (std::any_of(column.begin(), column.end(), [](double value) { return std::isnan(value); })) {
    throw std::invalid_argument("a row of a table without its place on an axis");
  }
  std::sort(column.begin(), column.end());
  column.erase(std::unique(column.begin(), column.end()), column.end());
  return column;
}

[[nodiscard]] std::size_t PlaceOn(const std::vector<double>& axis, double value) {
  return static_cast<std::size_t>(std::lower_bound(axis.begin(), axis.end(), value) - axis.begin());
}

}  // namespace

Aerodynamics Aerodynamics::Read(const std::filesystem::path& folder) {
  Aerodynamics model;
  model.ReadConfiguration(ReadDataFile(folder / "1_configuration.csv"));
  model.ReadGeometry(ReadDataFile(folder / "1_geometry.csv"));
  const auto read_if_there = [&](const char* name, void (Aerodynamics::*read)(std::string_view)) {
    const std::filesystem::path path = folder / "aero" / name;
    if (std::filesystem::exists(path)) (model.*read)(ReadDataFile(path));
  };
  read_if_there("aero_clean.csv", &Aerodynamics::ReadAirframe);
  read_if_there("aero_control.csv", &Aerodynamics::ReadSurfaces);
  read_if_there("aero_dynamic.csv", &Aerodynamics::ReadRateDerivatives);
  return model;
}

// Here and in the geometry a word in any row spoils the whole column: pandas makes text of all its numbers.
void Aerodynamics::ReadConfiguration(std::string_view text) {
  const DataTable table = DataTable::FromCsv(text);
  const std::vector<double> values = table.Numbers("value");
  const auto of = [&](std::string_view name) { return values[RowNamed(table, "parameter", name)]; };
  wing_ = {.area_m2 = of("wingarea"), .span_m = of("wingspan"), .chord_m = of("chord")};
}

void Aerodynamics::ReadGeometry(std::string_view text) {
  const DataTable table = DataTable::FromCsv(text);
  const std::vector<double> x = table.Numbers("x"), y = table.Numbers("y"), z = table.Numbers("z");
  const auto station = [&](std::string_view name) {
    const std::size_t row = RowNamed(table, "element", name);
    return Vector3{x[row], y[row], z[row]};
  };
  reference_point_body_m_ = models::ArmFromStation(station("cg"), station("aerorp"));
}

// One row for each pair of angles, in any order. The coefficients of a pair that is missing are not a number.
void Aerodynamics::ReadAirframe(std::string_view text) {
  const DataTable table = DataTable::FromCsv(text);
  const std::vector<double> alpha = table.Numbers("Alpha"), beta = table.Numbers("Beta");
  const std::vector<double> rows = AxisOf(alpha), columns = AxisOf(beta);
  std::vector<std::size_t> places;
  std::vector<bool> taken(rows.size() * columns.size());
  for (std::size_t row = 0; row < table.RowCount(); ++row) {
    const std::size_t place = PlaceOn(rows, alpha[row]) * columns.size() + PlaceOn(columns, beta[row]);
    if (taken[place]) throw std::invalid_argument("Index contains duplicate entries, cannot reshape");
    taken[place] = true;
    places.push_back(place);
  }
  for (const auto& [name, axis] : kAxisNames) {
    if (!table.Has(name)) continue;  // a coefficient without a column is zero
    const std::vector<double> column = table.Numbers(name);
    std::vector<double> values(taken.size(), std::numeric_limits<double>::quiet_NaN());
    for (std::size_t row = 0; row < places.size(); ++row) values[places[row]] = column[row];
    airframe_[Index(axis)] = LookupTable::Surface(rows, columns, std::move(values));
  }
}

// The first column holds the deflections of all surfaces, whatever its name. The others are named COEFFICIENT_SURFACE. Of
// several with one name the first counts.
void Aerodynamics::ReadSurfaces(std::string_view text) {
  const DataTable table = DataTable::FromCsv(text);
  const std::vector<std::string>& names = table.Names();
  for (std::size_t column = 1; column < names.size(); ++column) {
    const std::string_view name = names[column];
    const std::size_t split = name.find('_');
    const bool repeated = std::find(names.begin(), names.end(), name) - names.begin() < static_cast<std::ptrdiff_t>(column);
    if (split == std::string_view::npos || repeated) continue;
    const auto axis = Named(kAxisNames, name.substr(0, split));
    const auto surface = Named(kSurfaceNames, name.substr(split + 1));
    if (!axis || !surface) continue;
    surfaces_[Index(*axis)].push_back({*surface, LookupTable::Curve(table.Numbers(names.front()), table.Numbers(name))});
  }
}

// Rows like `CMXp,-0.598`: a coefficient and the rate it depends on. Others do not count, such as those of CY, which is CS
// under the name of other axes.
void Aerodynamics::ReadRateDerivatives(std::string_view text) {
  const DataTable table = DataTable::FromCsv(text);
  for (std::size_t row = 0; row < table.RowCount(); ++row) {
    const auto name = table.Cell(row, "Coefficient");
    if (!name) throw std::invalid_argument("a rate derivative without a name");
    const auto axis = Named(kAxisNames, name->substr(0, name->size() - 1));
    const std::size_t rate = std::string_view("pqr").find(name->back());
    if (!axis || rate == std::string_view::npos) continue;
    constexpr std::array kRates{&Vector3::x, &Vector3::y, &Vector3::z};
    rate_derivatives_[Index(*axis)].*kRates[rate] = table.Number(row, "value");
  }
}

Airflow Aerodynamics::FlowAt(const Vector3& air_velocity_body_mps, const Vector3& rates_radps, double air_density_kg_m3,
                             const std::optional<RateAxisBlend>& blend) const {
  const auto& [u, v, w] = air_velocity_body_mps;
  Airflow flow;
  flow.airspeed_mps = std::sqrt(Power(u, 2) + Power(v, 2) + Power(w, 2));
  flow.dynamic_pressure_pa = 0.5 * air_density_kg_m3 * Power(flow.airspeed_mps, 2);
  if (flow.airspeed_mps < kStillAirMps) return flow;

  flow.alpha_deg = Degrees(std::atan2(w, u));
  // The length may be rounded to less than one of the sides.
  const double side = v / flow.airspeed_mps;
  flow.beta_deg = Degrees(std::asin(side > 1.0 ? 1.0 : side < -1.0 ? -1.0 : side));
  const double twice = 2 * flow.airspeed_mps;
  flow.rates = {rates_radps.x * wing_.span_m / twice, rates_radps.y * wing_.chord_m / twice,
                rates_radps.z * wing_.span_m / twice};

  if (blend && std::abs(flow.alpha_deg) > blend->low_deg) {
    const double alpha = Radians(flow.alpha_deg);
    const double cosine = std::cos(alpha), sine = std::sin(alpha);
    const double share =
        control::SmoothProgress((std::abs(flow.alpha_deg) - blend->low_deg) / (blend->high_deg - blend->low_deg));
    const double roll = flow.rates.x, yaw = flow.rates.z;
    flow.rates.x = (1.0 - share) * roll + share * (cosine * roll + sine * yaw);
    flow.rates.z = (1.0 - share) * yaw + share * (cosine * yaw - sine * roll);
  }
  return flow;
}

AeroCoefficients Aerodynamics::SurfaceIncrements(const SurfaceAngles& deflections_deg) const {
  AeroCoefficients increments{};
  for (std::size_t axis = 0; axis < increments.size(); ++axis) {
    for (const auto& [surface, table] : surfaces_[axis]) increments[axis] += table.At(deflections_deg[Index(surface)]);
  }
  return increments;
}

AeroCoefficients Aerodynamics::CoefficientsIn(const Airflow& flow, const AeroCoefficients& increments) const {
  AeroCoefficients total{};
  for (std::size_t axis = 0; axis < total.size(); ++axis) {
    const Vector3& per_rate = rate_derivatives_[axis];
    total[axis] = airframe_[axis].At(flow.alpha_deg, flow.beta_deg) + increments[axis] +
                  foundation::math::FusedRow(per_rate.x, per_rate.y, per_rate.z, flow.rates);
  }
  return total;
}

BodyLoads Aerodynamics::LoadsIn(const Airflow& flow, const AeroCoefficients& increments) const {
  const AeroCoefficients total = CoefficientsIn(flow, increments);
  const auto of = [&](AeroAxis axis) { return total[Index(axis)]; };
  const double scale = flow.dynamic_pressure_pa * wing_.area_m2;
  const Vector3 force = scale * Vector3{-of(AeroAxis::kDrag), of(AeroAxis::kSide), -of(AeroAxis::kLift)};
  const Vector3 moment = scale * Vector3{wing_.span_m * of(AeroAxis::kRoll), wing_.chord_m * of(AeroAxis::kPitch),
                                         wing_.span_m * of(AeroAxis::kYaw)};

  const double alpha = Radians(flow.alpha_deg);
  const double cosine = std::cos(alpha), sine = std::sin(alpha);
  const Matrix3 body_to_stability{{{cosine, 0.0, sine, 0.0, 1.0, 0.0, -sine, 0.0, cosine}}};
  const Vector3 body_force = foundation::math::TransposedProduct(body_to_stability, force);
  const Vector3 body_moment = foundation::math::TransposedProduct(body_to_stability, moment);
  return {body_force, body_moment + reference_point_body_m_.Cross(body_force)};
}

}  // namespace aerodt::engine::dynamics::vdt
