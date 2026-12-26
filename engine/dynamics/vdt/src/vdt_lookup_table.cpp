#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::CsvRow;

// The two refusals of numpy.interp, in its order.
void RequirePairs(std::size_t nodes, std::size_t values) {
  if (nodes == 0) throw std::invalid_argument("array of sample points is empty");
  if (values != nodes) throw std::invalid_argument("fp and xp are not of the same length.");
}

void RequireAscending(const std::vector<double>& axis) {
  for (std::size_t i = 0; i < axis.size(); ++i) {
    if (std::isnan(axis[i]) || (i > 0 && axis[i] < axis[i - 1])) throw std::invalid_argument("the axis of a table must ascend");
  }
}

// The upper one of the two nodes around a place on an axis, and how far the place lies between them.
struct Interval {
  std::size_t upper{};
  double share{};
};

[[nodiscard]] Interval IntervalAt(const std::vector<double>& axis, double place) {
  // In this order what is not a number goes to the first node.
  place = MaxOf(axis.front(), MinOf(place, axis.back()));
  const auto found = std::lower_bound(axis.begin(), axis.end(), place);
  const std::size_t upper = std::clamp<std::size_t>(static_cast<std::size_t>(found - axis.begin()), 1, axis.size() - 1);
  const double width = axis[upper] - axis[upper - 1];
  return {upper, width != 0 ? (place - axis[upper - 1]) / width : 0.0};
}

}  // namespace

double Interpolate(std::span<const double> nodes, std::span<const double> values, double x) {
  RequirePairs(nodes.size(), values.size());
  if (nodes.size() == 1) return values.front();
  if (std::isnan(x)) return x;
  if (x > nodes.back()) return values.back();
  if (x < nodes.front()) return values.front();
  const std::size_t above = static_cast<std::size_t>(std::upper_bound(nodes.begin(), nodes.end(), x) - nodes.begin());
  const std::size_t at = above - 1;
  if (above == nodes.size() || nodes[at] == x) return values[at];
  const double slope = (values[above] - values[at]) / (nodes[above] - nodes[at]);
  double value = slope * (x - nodes[at]) + values[at];
  // With an infinite value at one end only the other end may know the line.
  if (std::isnan(value)) {
    value = slope * (x - nodes[above]) + values[above];
    if (std::isnan(value) && values[at] == values[above]) value = values[at];
  }
  return value;
}

LookupTable::LookupTable() {
  static const auto nothing = std::make_shared<const Nodes>();
  nodes_ = nothing;
}

LookupTable::LookupTable(Shape shape, Nodes nodes)
    : shape_(shape), nodes_(std::make_shared<const Nodes>(std::move(nodes))) {
  RequireAscending(nodes_->x);
  RequireAscending(nodes_->y);
}

LookupTable LookupTable::Curve(std::vector<double> x, std::vector<double> values) {
  if (values.size() != x.size()) RequirePairs(x.size(), values.size());  // an empty curve refuses the first question
  return LookupTable(Shape::kCurve, {.x = std::move(x), .y = {}, .values = std::move(values)});
}

LookupTable LookupTable::Surface(std::vector<double> x, std::vector<double> y, std::vector<double> values) {
  if (values.size() != x.size() * y.size()) throw std::invalid_argument("a surface has one value for each pair of nodes");
  return LookupTable(Shape::kSurface, {.x = std::move(x), .y = std::move(y), .values = std::move(values)});
}

LookupTable LookupTable::FromCsv(std::string_view text) {
  const std::vector<CsvRow> rows = foundation::records::ReadCsv(text);
  if (rows.empty()) throw std::invalid_argument("a table without a first row");
  const CsvRow& title = rows.front();
  const bool curve = title.size() == 2;
  Nodes nodes;
  if (!curve) {
    for (std::size_t j = 1; j < title.size(); ++j) nodes.y.push_back(NumberIn(title[j]));
  }
  for (std::size_t i = 1; i < rows.size(); ++i) {
    const CsvRow& row = rows[i];
    if (row.size() != title.size()) continue;
    if (row.empty()) throw std::out_of_range("list index out of range");
    nodes.x.push_back(NumberIn(row.front()));
    for (std::size_t j = 1; j < row.size(); ++j) nodes.values.push_back(NumberIn(row[j]));
  }
  return LookupTable(curve ? Shape::kCurve : Shape::kSurface, std::move(nodes));
}

double LookupTable::At(double x, double y) const {
  const Nodes& nodes = *nodes_;
  if (shape_ == Shape::kNone) return 0.0;
  if (shape_ == Shape::kCurve) return Interpolate(nodes.x, nodes.values, x);
  if (!Answers()) throw std::out_of_range("list index out of range");

  const auto [row, t] = IntervalAt(nodes.x, x);
  const auto [column, u] = IntervalAt(nodes.y, y);
  const double* const low = nodes.values.data() + (row - 1) * nodes.y.size();
  const double* const high = low + nodes.y.size();
  return (1 - t) * (1 - u) * low[column - 1] + t * (1 - u) * high[column - 1] +
         (1 - t) * u * low[column] + t * u * high[column];
}

bool LookupTable::Answers() const {
  switch (shape_) {
    case Shape::kCurve: return !nodes_->x.empty();
    case Shape::kSurface: return nodes_->x.size() >= 2 && nodes_->y.size() >= 2;
    case Shape::kNone: break;
  }
  return false;
}

}  // namespace aerodt::engine::dynamics::vdt
