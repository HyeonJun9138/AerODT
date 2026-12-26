// Groups of cells and their shape. The arithmetic follows numpy and the libraries below it (OpenBLAS, LAPACK) step by step:
// steps that look redundant (the second mean, the blocks, the sign of the axes) decide last bits, and some turn a box by 180
// degrees.

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/integer_set.hpp"
#include "aerodt/intelligence/prediction/landing_assist/deck_objects.hpp"

namespace aerodt::intelligence::prediction::landing_assist {
namespace {

namespace numeric = foundation::numeric;

struct Axis {
  double x{};
  double y{};
};

struct Spread {
  double xx{};
  double xy{};
  double yy{};
};

struct Axes {
  Axis minor;
  Axis major;
};

// The axes of a symmetric matrix, as LAPACK's dlaev2 finds them for two rows.
[[nodiscard]] Axes AxesOf(const Spread& spread) {
  const auto [a, b, c] = spread;
  constexpr double kRounding = 0x1p-53;
  if (b == 0.0 || std::abs(b) <= std::sqrt(std::abs(a)) * std::sqrt(std::abs(c)) * kRounding) {
    if (c < a) return {{0.0, 1.0}, {1.0, 0.0}};
    return {{1.0, 0.0}, {0.0, 1.0}};
  }
  const double sum = a + c;
  const double difference = a - c;
  const double twice = b + b;
  const double width = std::abs(difference);
  const double slant = std::abs(twice);
  const double larger = std::abs(a) > std::abs(c) ? a : c;
  const double smaller = std::abs(a) > std::abs(c) ? c : a;
  double root = slant * std::sqrt(2.0);
  if (width > slant) {
    root = width * std::sqrt(1.0 + (slant / width) * (slant / width));
  } else if (width < slant) {
    root = slant * std::sqrt(1.0 + (width / slant) * (width / slant));
  }
  double first_value = 0.5 * root;
  double second_value = -0.5 * root;
  int first_sign = 1;
  if (sum != 0.0) {
    first_sign = sum < 0.0 ? -1 : 1;
    first_value = sum < 0.0 ? 0.5 * (sum - root) : 0.5 * (sum + root);
    second_value = (larger / first_value) * smaller - (b / first_value) * b;
  }
  const int second_sign = difference >= 0.0 ? 1 : -1;
  const double cosine = difference >= 0.0 ? difference + root : difference - root;
  double cs = 1.0;
  double sn = 0.0;
  if (std::abs(cosine) > slant) {
    const double cotangent = -twice / cosine;
    sn = 1.0 / std::sqrt(1.0 + cotangent * cotangent);
    cs = cotangent * sn;
  } else if (slant != 0.0) {
    const double tangent = -cosine / twice;
    cs = 1.0 / std::sqrt(1.0 + tangent * tangent);
    sn = tangent * cs;
  }
  if (first_sign == second_sign) {
    const double turned = cs;
    cs = -sn;
    sn = turned;
  }
  const Axis first{cs, sn};
  const Axis second{-sn, cs};
  return second_value < first_value ? Axes{second, first} : Axes{first, second};
}

// The products of `points` with themselves, in the blocks BLAS adds them in: 128 at a time while 256 or more are left, then the
// rest in two halves.
[[nodiscard]] Spread ProductsOf(std::span<const Axis> points) {
  Spread total;
  std::size_t at = 0;
  while (at < points.size()) {
    const std::size_t left = points.size() - at;
    const std::size_t step = left >= 256 ? 128 : left > 128 ? (left + 1) / 2 : left;
    Spread block;
    for (const auto& [u, v] : points.subspan(at, step)) {
      block.xx = std::fma(u, u, block.xx);
      block.xy = std::fma(v, u, block.xy);
      block.yy = std::fma(v, v, block.yy);
    }
    total.xx += block.xx;
    total.xy += block.xy;
    total.yy += block.yy;
    at += step;
  }
  return total;
}

struct Reach {
  double low{};
  double high{};
  [[nodiscard]] double Length() const { return high - low; }
  [[nodiscard]] double Middle() const { return (high + low) / 2.0; }
};

[[nodiscard]] Reach ReachAlong(const Axis& axis, std::span<const Axis> points) {
  Reach reach{INFINITY, -INFINITY};
  for (const auto& [x, y] : points) {
    const double along = std::fma(x, axis.x, y * axis.y);
    reach.low = std::min(reach.low, along);
    reach.high = std::max(reach.high, along);
  }
  return reach;
}

// `np.percentile(values, 95)` of float32 values.
[[nodiscard]] float HighestButFew(std::vector<float> values) {
  std::sort(values.begin(), values.end());
  const double at = static_cast<double>(values.size() - 1) * 0.95;
  const auto below = static_cast<std::size_t>(at);
  if (below + 1 >= values.size()) return values.back();
  const double share = at - static_cast<double>(below);
  const float a = values[below];
  const float b = values[below + 1];
  const float step = b - a;
  return share >= 0.5 ? b - step * static_cast<float>(1.0 - share) : a + step * static_cast<float>(share);
}

}  // namespace

std::vector<CellGroup> Clusters(std::span<const std::uint8_t> mask, int size) {
  std::vector<CellGroup> groups;
  CellMask remaining(mask.begin(), mask.end());
  // The reference takes the first cell of each group out of a Python set, whose order is that of its table.
  foundation::records::IntegerSet cells;
  for (std::size_t i = 0; i < mask.size(); ++i) {
    if (mask[i]) cells.Insert(static_cast<std::int64_t>(i));
  }
  const std::int64_t count = static_cast<std::int64_t>(mask.size());
  std::vector<std::int32_t> stack;
  for (const std::int64_t seed : cells) {
    if (!remaining[static_cast<std::size_t>(seed)]) continue;
    remaining[static_cast<std::size_t>(seed)] = 0;
    CellGroup group{static_cast<std::int32_t>(seed)};
    stack.assign(1, static_cast<std::int32_t>(seed));
    while (!stack.empty()) {
      const std::int32_t cell = stack.back();
      stack.pop_back();
      const int y = cell / size;
      const int x = cell % size;
      for (int ny = y - 1; ny <= y + 1; ++ny) {
        for (int nx = x - 1; nx <= x + 1; ++nx) {
          if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
          const std::int32_t other = ny * size + nx;
          if (other >= count || !remaining[static_cast<std::size_t>(other)]) continue;
          remaining[static_cast<std::size_t>(other)] = 0;
          group.push_back(other);
          stack.push_back(other);
        }
      }
    }
    groups.push_back(std::move(group));
  }
  return groups;
}

MeasuredGroup Measure(const CellGroup& group, std::span<const CellCentre> centres, std::span<const float> heights,
                      std::span<const std::uint8_t> fresh, double cell_m, std::span<const MapStructure> structures) {
  const std::size_t count = group.size();
  const auto cells = static_cast<double>(count);
  double mean_x = 0.0;
  double mean_y = 0.0;
  std::size_t seen_lately = 0;
  std::vector<float> tops;
  tops.reserve(count);
  for (const std::int32_t cell : group) {
    const auto i = static_cast<std::size_t>(cell);
    mean_x += centres[i].x;
    mean_y += centres[i].y;
    seen_lately += fresh[i] != 0;
    tops.push_back(heights[i]);
  }
  mean_x /= cells;
  mean_y /= cells;

  GroupShape shape;
  shape.x = mean_x;
  shape.y = mean_y;
  shape.length_m = shape.width_m = 0.5 * cell_m;
  double yaw = 0.0;
  if (count >= 2) {
    std::vector<Axis> offsets;
    offsets.reserve(count);
    for (const std::int32_t cell : group) {
      const CellCentre& centre = centres[static_cast<std::size_t>(cell)];
      offsets.push_back({centre.x - mean_x, centre.y - mean_y});
    }
    // The covariance takes the mean off once more.
    Axis rest;
    for (const auto& [u, v] : offsets) {
      rest.x += u;
      rest.y += v;
    }
    rest.x /= cells;
    rest.y /= cells;
    std::vector<Axis> centred;
    centred.reserve(count);
    for (const auto& [u, v] : offsets) centred.push_back({u - rest.x, v - rest.y});
    Spread spread = ProductsOf(centred);
    const double scale = 1.0 / (cells - 1.0);
    spread.xx *= scale;
    spread.xy *= scale;
    spread.yy *= scale;
    const auto [minor, major] = AxesOf(spread);
    yaw = std::atan2(major.y, major.x);
    const Reach along = ReachAlong(major, offsets);
    const Reach across = ReachAlong(minor, offsets);
    // A group of cells reaches from the first cell's centre to the last; the object fills about half of each end cell, not
    // all of it.
    shape.length_m = along.Length() + 0.5 * cell_m;
    shape.width_m = across.Length() + 0.5 * cell_m;
    // The box's centre is the middle of its extent, not the mean of its cells.
    shape.x = mean_x + along.Middle() * major.x + across.Middle() * minor.x;
    shape.y = mean_y + along.Middle() * major.y + across.Middle() * minor.y;
  }
  shape.yaw_deg = numeric::Degrees(yaw);
  shape.height_m = static_cast<double>(HighestButFew(tops));
  shape.cells = static_cast<std::int64_t>(count);
  shape.remembered = 1.0 - static_cast<double>(seen_lately) / cells;
  shape.near_known_m = KnownDistance(shape.x, shape.y, structures);

  for (float& top : tops) top = std::clamp(top, 0.0F, 6.0F);
  const float height_mean = numeric::PairwiseMean(tops);
  std::vector<float> squares;
  squares.reserve(count);
  for (const float top : tops) squares.push_back((top - height_mean) * (top - height_mean));
  const float height_deviation = std::sqrt(numeric::PairwiseMean(squares));

  const double row[] = {std::log1p(cells),
                        shape.length_m,
                        shape.width_m,
                        numeric::MinOf(numeric::MaxOf(shape.height_m, 0.0), 6.0),
                        static_cast<double>(height_mean),
                        static_cast<double>(height_deviation),
                        cells * cell_m * cell_m / numeric::MaxOf(shape.length_m * shape.width_m, 1e-6),
                        shape.length_m / numeric::MaxOf(shape.width_m, 0.5),
                        shape.remembered,
                        numeric::MinOf(shape.near_known_m, 10.0) / 10.0};
  MeasuredGroup measured;
  measured.shape = shape;
  std::transform(std::begin(row), std::end(row), measured.features.begin(), [](double v) { return static_cast<float>(v); });
  return measured;
}

}  // namespace aerodt::intelligence::prediction::landing_assist
