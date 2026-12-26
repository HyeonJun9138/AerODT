#pragma once

// The performance tables of the VDT delivery (vendor/dynamic/utils/lookuptable.py): a curve over one axis or a surface
// over two, with straight lines between the nodes and the edge value beyond them.

#include <memory>
#include <span>
#include <string_view>
#include <vector>

namespace aerodt::engine::dynamics::vdt {

// The curve through (nodes[i], values[i]) at x: `numpy.interp` for one number. The nodes ascend. A node answers its own
// value, the ends hold, and what is not a number stays so. Throws std::invalid_argument without nodes, or when there is
// not one value for each.
[[nodiscard]] double Interpolate(std::span<const double> nodes, std::span<const double> values, double x);

// Copies share their nodes, so every rotor of every aircraft reads the same ones.
class LookupTable {
 public:
  enum class Shape { kNone, kCurve, kSurface };

  // Nothing loaded: every lookup answers zero.
  LookupTable();
  // An axis that does not ascend is refused with std::invalid_argument, because the delivery's answer depends on how its
  // library happens to search there. Neighbours may be equal.
  [[nodiscard]] static LookupTable Curve(std::vector<double> x, std::vector<double> values);
  // `values` holds one row over the y axis for each x, one after the other.
  [[nodiscard]] static LookupTable Surface(std::vector<double> x, std::vector<double> y, std::vector<double> values);
  // Two cells in the first row make a curve, and that row is only its title. Any other first row carries the y axis
  // behind its first cell. Rows of another length than the first one are skipped.
  [[nodiscard]] static LookupTable FromCsv(std::string_view text);

  // Only a surface looks at y. A curve without nodes throws std::invalid_argument, a surface of fewer than two by two
  // nodes std::out_of_range: a file can hold such a table, and only looking something up shows it.
  [[nodiscard]] double At(double x, double y = 0.0) const;
  // Whether every lookup has an answer from the table.
  [[nodiscard]] bool Answers() const;

  [[nodiscard]] Shape Kind() const { return shape_; }
  [[nodiscard]] const std::vector<double>& XAxis() const { return nodes_->x; }
  [[nodiscard]] const std::vector<double>& YAxis() const { return nodes_->y; }
  [[nodiscard]] const std::vector<double>& Values() const { return nodes_->values; }

 private:
  struct Nodes {
    std::vector<double> x;
    std::vector<double> y;       // only of a surface
    std::vector<double> values;  // a surface row by row
  };
  LookupTable(Shape shape, Nodes nodes);

  Shape shape_{Shape::kNone};
  std::shared_ptr<const Nodes> nodes_;
};

}  // namespace aerodt::engine::dynamics::vdt
