#include "aerodt/solutions/aam/aircraft_analysis/stopping.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Json;

[[nodiscard]] bool Finite(const StoppingRow& row) {
  return std::isfinite(row.speed_mps) && std::isfinite(row.distance_m) && std::isfinite(row.time_s);
}

[[nodiscard]] bool Rises(const StoppingRow& row, const StoppingRow& next) {
  return row.speed_mps < next.speed_mps && row.distance_m < next.distance_m && row.time_s <= next.time_s;
}

[[nodiscard]] bool Usable(const std::vector<StoppingRow>& rows) {
  if (rows.size() < 2) return false;
  const StoppingRow& first = rows.front();
  if (first.speed_mps != 0.0 || first.distance_m != 0.0 || first.time_s != 0.0) return false;
  return std::all_of(rows.begin(), rows.end(), Finite) &&
         std::adjacent_find(rows.begin(), rows.end(), [](const auto& a, const auto& b) { return !Rises(a, b); }) == rows.end();
}

// A member that is there and says something: Python's `record.get(name)` before `or`.
[[nodiscard]] const Json* Filled(const Json* record, const std::string& name) {
  const Json* const found = record ? record->Find(name) : nullptr;
  return found && found->Truthy() ? found : nullptr;
}

}  // namespace

StoppingRow StoppingRow::FromRecord(const Json& record) {
  const auto& values = record.AsList();
  if (values.size() != 3) throw std::invalid_argument("a stopping row is [speed m/s, distance m, time s]");
  return {values[0].AsReal(), values[1].AsReal(), values[2].AsReal()};
}

StoppingTable::StoppingTable(std::vector<StoppingRow> rows) : rows_(std::move(rows)) {
  if (!Usable(rows_)) throw std::invalid_argument("정지 거리표의 속도, 거리와 시간을 확인하세요.");
  const StoppingRow& before = rows_[rows_.size() - 2];
  const StoppingRow& top = rows_.back();
  top_deceleration_mps2_ = MaxOf(0.1, (top.speed_mps * top.speed_mps - before.speed_mps * before.speed_mps) /
                                          MaxOf(1e-6, 2 * (top.distance_m - before.distance_m)));
}

Stop StoppingTable::At(double speed_mps) const {
  if (std::isnan(speed_mps)) return {speed_mps, speed_mps};
  if (speed_mps <= rows_.front().speed_mps) return {};
  const StoppingRow& top = rows_.back();
  if (speed_mps >= top.speed_mps) {
    const double deceleration = top_deceleration_mps2_;
    return {top.distance_m + (speed_mps * speed_mps - top.speed_mps * top.speed_mps) / (2 * deceleration),
            top.time_s + (speed_mps - top.speed_mps) / deceleration};
  }
  const auto next = std::lower_bound(rows_.begin(), rows_.end(), speed_mps,
                                     [](const StoppingRow& row, double value) { return row.speed_mps < value; });
  const StoppingRow& a = *(next - 1);
  const StoppingRow& b = *next;
  const double share = (speed_mps - a.speed_mps) / (b.speed_mps - a.speed_mps);
  return {a.distance_m + share * (b.distance_m - a.distance_m), a.time_s + share * (b.time_s - a.time_s)};
}

double StoppingTable::SpeedAt(double distance_m) const {
  if (std::isnan(distance_m)) return distance_m;
  if (distance_m <= 0.0) return 0.0;
  const StoppingRow& top = rows_.back();
  if (distance_m >= top.distance_m)
    return std::sqrt(top.speed_mps * top.speed_mps + 2 * top_deceleration_mps2_ * (distance_m - top.distance_m));
  const auto next = std::lower_bound(rows_.begin(), rows_.end(), distance_m,
                                     [](const StoppingRow& row, double value) { return row.distance_m < value; });
  const StoppingRow& a = *(next - 1);
  const StoppingRow& b = *next;
  return a.speed_mps + (distance_m - a.distance_m) * (b.speed_mps - a.speed_mps) / (b.distance_m - a.distance_m);
}

double GroundStop(const StoppingTable& table, double ground_speed_mps, double tailwind_mps) {
  if (ground_speed_mps <= 0.0) return 0.0;
  auto [distance, time] = table.At(MaxOf(0.0, ground_speed_mps - tailwind_mps));
  if (tailwind_mps < 0.0) {
    // Ground speed reaches zero with airspeed still equal to the headwind.
    // Integrating all the way to zero airspeed would subtract a backwards leg.
    const Stop remaining = table.At(-tailwind_mps);
    distance -= remaining.distance_m;
    time -= remaining.time_s;
  }
  return MaxOf(0.0, distance + tailwind_mps * time);
}

double CrosswindReserve(const StoppingTable& table, double ground_speed_mps, double tailwind_mps, double crosswind_mps) {
  const double along = ground_speed_mps - tailwind_mps;
  if (ground_speed_mps <= 0.0 || along <= 0.0 || crosswind_mps == 0.0) return 0.0;
  // The measured stop is along the airflow. Scale both velocity arguments
  // so the table sees the full airspeed and the wind still acts for the
  // measured time. Project the resulting distance back onto the route.
  const double projection = along / Hypot(along, crosswind_mps);
  const double projected = projection * GroundStop(table, ground_speed_mps / projection, tailwind_mps / projection);
  return MaxOf(0.0, projected - GroundStop(table, ground_speed_mps, tailwind_mps));
}

double GroundSpeedFor(const StoppingTable& table, double distance_m, double tailwind_mps, double highest_mps) {
  if (distance_m <= 0.0) return 0.0;
  if (tailwind_mps == 0.0) return MinOf(highest_mps, table.SpeedAt(distance_m));
  if (GroundStop(table, highest_mps, tailwind_mps) <= distance_m) return highest_mps;
  double low = 0.0;
  double high = highest_mps;
  for (int halving = 0; halving < 40; ++halving) {
    const double middle = (low + high) / 2;
    if (GroundStop(table, middle, tailwind_mps) < distance_m) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
}

std::string StoppingTableKey(const std::string& model, const std::optional<std::string>& engine) {
  return !engine || *engine == "python" ? model : model + "@" + *engine;
}

std::optional<StoppingTable> StoppingDistances::TableOf(const std::string& model, const std::string& mode,
                                                        const std::optional<std::string>& engine) const {
  const Json* const models = document_.Find("models");
  const Json* methods = Filled(models, StoppingTableKey(model, engine));
  if (!methods) methods = Filled(models, model);
  const Json* entry = Filled(methods, mode);
  if (!entry) entry = Filled(methods, "auto");
  if (!entry) return std::nullopt;
  const auto& measured = entry->At("rows").AsList();
  if (measured.size() < 2) return std::nullopt;
  std::vector<StoppingRow> rows;
  rows.reserve(measured.size());
  for (const Json& row : measured) rows.push_back(StoppingRow::FromRecord(row));
  return StoppingTable(std::move(rows));
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
