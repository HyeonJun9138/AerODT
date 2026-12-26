#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <functional>
#include <limits>
#include <queue>
#include <stdexcept>

#include "aerodt/engine/simulation/terminal_flow.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using models::FloorPoint;

namespace {

constexpr int kSearchRings = 11;      // how far to look for an open cell beside something
constexpr double kDiagonal = 1.4142;  // in cells
constexpr double kTurnM2 = 1e-6;      // less is no turn

}  // namespace

TerminalFloor::TerminalFloor(const models::TerminalDesign& terminal)
    : width_m_(terminal.width_m),
      depth_m_(terminal.depth_m),
      grid_m_(width_m_ * depth_m_ <= kFineGridAreaM2 ? kTerminalGridM : kTerminalCoarseGridM),
      columns_(static_cast<int>(std::ceil(width_m_ / grid_m_))),
      rows_(static_cast<int>(std::ceil(depth_m_ / grid_m_))),
      blocked_(static_cast<std::size_t>(columns_) * static_cast<std::size_t>(rows_)) {
  std::vector<FloorPoint> probes{{0.0, 0.0}};
  if (grid_m_ != kTerminalGridM) {
    const double quarter = grid_m_ / 4;
    probes = {{-quarter, -quarter}, {-quarter, quarter}, {quarter, -quarter}, {quarter, quarter}};
  }
  for (const models::Facility& item : terminal.facilities) {
    if (item.kind == models::FacilityKind::kQueuePost) continue;  // people walk between them
    const models::FloorRectangle ring = item.Footprint();
    FloorPoint low = ring[0];
    FloorPoint high = ring[0];
    for (const auto& [x, y] : ring) {
      low = {MinOf(low[0], x), MinOf(low[1], y)};
      high = {MaxOf(high[0], x), MaxOf(high[1], y)};
    }
    const int last_column = std::min(columns_ - 1, ColumnAt(high[0]));
    const int last_row = std::min(rows_ - 1, RowAt(high[1]));
    for (int column = std::max(0, ColumnAt(low[0])); column <= last_column; ++column) {
      for (int row = std::max(0, RowAt(low[1])); row <= last_row; ++row) {
        const auto [x, y] = CentreOf({column, row});
        const bool covered = std::any_of(probes.begin(), probes.end(), [&](const FloorPoint& probe) {
          return models::RingContains(ring, {x + probe[0], y + probe[1]});
        });
        if (covered) blocked_[IndexOf({column, row})] = 1;
      }
    }
  }
}

FloorPoint TerminalFloor::CentreOf(const Cell& cell) const {
  return {-width_m_ / 2 + (cell.column + 0.5) * grid_m_, -depth_m_ / 2 + (cell.row + 0.5) * grid_m_};
}

bool TerminalFloor::IsOpen(const FloorPoint& point) const {
  const Cell cell{ColumnAt(point[0]), RowAt(point[1])};
  return Holds(cell) && !blocked_[IndexOf(cell)];
}

TerminalFloor::Cell TerminalFloor::CellOf(const FloorPoint& point) const {
  if (blocked_.empty()) throw std::out_of_range("a floor without any area has no place to stand on");
  const Cell own{std::min(columns_ - 1, std::max(0, ColumnAt(point[0]))), std::min(rows_ - 1, std::max(0, RowAt(point[1])))};
  if (!blocked_[IndexOf(own)]) return own;
  for (int ring = 1; ring <= kSearchRings; ++ring) {
    std::optional<Cell> nearest;
    int least = 0;
    for (int di = -ring; di <= ring; ++di) {
      const int step = std::abs(di) == ring ? 1 : 2 * ring;  // the whole side, or its two ends
      for (int dj = -ring; dj <= ring; dj += step) {
        const Cell cell{own.column + di, own.row + dj};
        const int distance = di * di + dj * dj;
        if (!Holds(cell) || blocked_[IndexOf(cell)] || (nearest && distance >= least)) continue;
        nearest = cell;
        least = distance;
      }
    }
    if (nearest) return *nearest;
  }
  return own;
}

// Two targets that round alike share the field of the one that was asked for first, across passengers and runs.
const std::vector<double>& TerminalFloor::FieldTo(const FloorPoint& target) {
  const auto [known, added] = fields_.try_emplace({RoundToDigits(target[0], 2), RoundToDigits(target[1], 2)});
  std::vector<double>& distances = known->second;
  if (!added) return distances;
  distances.assign(blocked_.size(), std::numeric_limits<double>::infinity());
  struct Reached {
    double distance;
    Cell cell;
    [[nodiscard]] bool operator>(const Reached& other) const { return distance > other.distance; }
  };
  std::priority_queue<Reached, std::vector<Reached>, std::greater<>> open;
  const Cell start = CellOf(target);
  distances[IndexOf(start)] = 0.0;
  open.push({0.0, start});
  while (!open.empty()) {
    const auto [distance, here] = open.top();
    open.pop();
    if (distance > distances[IndexOf(here)]) continue;
    for (int di = -1; di <= 1; ++di) {
      for (int dj = -1; dj <= 1; ++dj) {
        const Cell next{here.column + di, here.row + dj};
        if ((di == 0 && dj == 0) || !Holds(next) || blocked_[IndexOf(next)]) continue;
        const bool diagonal = di != 0 && dj != 0;
        // No cutting a corner.
        if (diagonal && (blocked_[IndexOf({next.column, here.row})] || blocked_[IndexOf({here.column, next.row})])) continue;
        const double candidate = distance + (diagonal ? kDiagonal : 1.0);
        double& best = distances[IndexOf(next)];
        if (!(candidate < best)) continue;
        best = candidate;
        open.push({candidate, next});
      }
    }
  }
  return distances;
}

std::vector<FloorPoint> TerminalFloor::Path(const FloorPoint& start, const FloorPoint& target) {
  const std::vector<double>& distances = FieldTo(target);
  Cell here = CellOf(start);
  if (!std::isfinite(distances[IndexOf(here)])) return {start, target};
  std::vector<Cell> cells{here};
  while (distances[IndexOf(here)] > 0) {
    std::optional<Cell> best;
    for (int di = -1; di <= 1; ++di) {
      for (int dj = -1; dj <= 1; ++dj) {
        const Cell next{here.column + di, here.row + dj};
        if ((di == 0 && dj == 0) || !Holds(next)) continue;
        if (!best || distances[IndexOf(next)] < distances[IndexOf(*best)]) best = next;
      }
    }
    if (!best || distances[IndexOf(*best)] >= distances[IndexOf(here)]) break;
    here = *best;
    cells.push_back(here);
  }
  std::vector<FloorPoint> points{start};
  for (std::size_t i = 1; i + 1 < cells.size(); ++i) points.push_back(CentreOf(cells[i]));
  points.push_back(target);
  std::vector<FloorPoint> turns{start};
  for (std::size_t i = 1; i + 1 < points.size(); ++i) {
    const FloorPoint& a = turns.back();
    const FloorPoint& b = points[i];
    const FloorPoint& c = points[i + 1];
    if (std::abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > kTurnM2) turns.push_back(b);
  }
  turns.push_back(target);
  return turns;
}

}  // namespace aerodt::engine::simulation
