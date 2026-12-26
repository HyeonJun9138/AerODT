#include "aerodt/models/models_vdt_kp2.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

namespace aerodt::models {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;

constexpr std::array<std::string_view, kAeroAxisCount> kAxisNames{"CD", "CS", "CL", "Cl", "Cm", "Cn"};
constexpr std::array<std::string_view, kControlSurfaceCount> kSurfaceNames{"ail", "lrv", "rrv"};

constexpr double kGravityMps2 = 9.80665;
constexpr double kSeaLevelDensityKgM3 = 1.225;

}  // namespace

GridInterval Bracket(std::span<const double> grid, double value) {
  if (grid.size() < 2) throw std::out_of_range("list index out of range");
  const auto above = static_cast<std::size_t>(std::upper_bound(grid.begin(), grid.end(), value) - grid.begin());
  const std::size_t first = std::min(grid.size() - 2, above > 0 ? above - 1 : 0);
  return {first, Limit(Quotient(value - grid[first], grid[first + 1] - grid[first]), 0.0, 1.0)};
}

BlendTable::BlendTable(const std::vector<std::vector<double>>& rows) {
  if (rows.size() < 2) throw std::out_of_range("list index out of range");
  const bool has_columns = rows[0].size() != rows[1].size();
  if (has_columns) columns_ = rows[0];
  const std::size_t length = rows[1].size();
  if (length == 0) throw std::out_of_range("list index out of range");
  width_ = length - 1;
  for (std::size_t i = has_columns ? 1 : 0; i < rows.size(); ++i) {
    if (rows[i].size() != length) throw std::invalid_argument("표의 행마다 값의 수가 같아야 합니다.");
    rows_.push_back(rows[i][0]);
    values_.insert(values_.end(), rows[i].begin() + 1, rows[i].end());
  }
}

double BlendTable::At(double row, double column) const {
  const auto [i, down] = Bracket(rows_, row);
  const std::span<const double> above = ValuesOf(i), below = ValuesOf(i + 1);
  if (columns_.empty()) {
    if (width_ == 0) throw std::out_of_range("list index out of range");
    return above[0] + down * (below[0] - above[0]);
  }
  const auto [j, along] = Bracket(columns_, column);
  if (j + 1 >= width_) throw std::out_of_range("list index out of range");
  const double first = above[j] + along * (above[j + 1] - above[j]);
  const double second = below[j] + along * (below[j + 1] - below[j]);
  return first + down * (second - first);
}

void Kp2AircraftModel::SetTable(std::string_view name, Table table) {
  const std::string_view axis_name = name.substr(0, name.find('_'));
  const auto axis = std::find(kAxisNames.begin(), kAxisNames.end(), axis_name);
  if (axis == kAxisNames.end()) return;
  const auto place = static_cast<std::size_t>(axis - kAxisNames.begin());
  if (axis_name.size() == name.size()) {
    airframe[place] = std::move(table);
    return;
  }
  const auto of = std::find(kSurfaceNames.begin(), kSurfaceNames.end(), name.substr(axis_name.size() + 1));
  if (of != kSurfaceNames.end()) surface[static_cast<std::size_t>(of - kSurfaceNames.begin())][place] = std::move(table);
}

void Kp2AircraftModel::Complete(const PartStations& stations) {
  if (stations.wheels.empty()) throw std::invalid_argument("KP-2 착륙장치의 접지점을 확인하세요.");
  rotor_arms_m.clear();
  for (const auto& hub : stations.rotor_hubs) rotor_arms_m.push_back(ArmFromStation(stations.centre_of_gravity, hub));
  clearance_m = stations.centre_of_gravity.z - stations.wheels.front().z;
  for (const auto& wheel : stations.wheels) clearance_m = MaxOf(clearance_m, stations.centre_of_gravity.z - wheel.z);
  hover_rps = HoverSpeedRps(mass_kg, rotor_diameter_m, thrust_coefficient->At(0.0, blade_min_deg));
}

std::array<Kp2AircraftModel::AxisSlopes, kControlSurfaceCount> Kp2AircraftModel::SurfaceSlopes() const {
  std::array<AxisSlopes, kControlSurfaceCount> slopes{};
  for (std::size_t s = 0; s < kControlSurfaceCount; ++s) {
    for (std::size_t axis = 0; axis < kAeroAxisCount; ++axis) {
      const Table& table = surface[s][axis];
      if (table) slopes[s][axis] = (table->At(3.0) - table->At(-3.0)) / 6.0 * surface_limits_deg[s];
    }
  }
  return slopes;
}

double HoverSpeedRps(double mass_kg, double diameter_m, double static_thrust_coefficient) {
  const double square =
      Quotient(mass_kg * kGravityMps2, 4 * kSeaLevelDensityKgM3 * Power(diameter_m, 4) * static_thrust_coefficient);
  if (square < 0.0) throw std::invalid_argument("math domain error");
  return std::sqrt(square);
}

}  // namespace aerodt::models
