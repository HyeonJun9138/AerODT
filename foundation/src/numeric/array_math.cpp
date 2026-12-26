#include "aerodt/foundation/numeric/array_math.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>
#include <vector>

namespace aerodt::foundation::numeric {
namespace {

constexpr std::size_t kLanes = 8;
constexpr std::size_t kBlock = 128;

template <typename Real>
[[nodiscard]] Real SumOfBlocks(std::span<const Real> values) {
  const std::size_t count = values.size();
  if (count < kLanes) {
    Real total{-0.0F};  // numpy's own start: it keeps a sum of negative zeros negative
    for (const Real value : values) total += value;
    return total;
  }
  if (count > kBlock) {
    std::size_t half = count / 2;
    half -= half % kLanes;
    return SumOfBlocks(values.first(half)) + SumOfBlocks(values.subspan(half));
  }
  Real lane[kLanes];
  std::copy_n(values.begin(), kLanes, lane);
  std::size_t at = kLanes;
  for (; at + kLanes <= count; at += kLanes) {
    for (std::size_t k = 0; k < kLanes; ++k) lane[k] += values[at + k];
  }
  Real total = ((lane[0] + lane[1]) + (lane[2] + lane[3])) + ((lane[4] + lane[5]) + (lane[6] + lane[7]));
  for (; at < count; ++at) total += values[at];
  return total;
}

}  // namespace

double PairwiseSum(std::span<const double> values) { return 0.0 + SumOfBlocks(values); }

float PairwiseSum(std::span<const float> values) { return 0.0F + SumOfBlocks(values); }

double PairwiseMean(std::span<const double> values) { return PairwiseSum(values) / static_cast<double>(values.size()); }

float PairwiseMean(std::span<const float> values) { return PairwiseSum(values) / static_cast<float>(values.size()); }

double Interpolate(double x, std::span<const double> nodes, std::span<const double> values) {
  if (nodes.empty()) throw std::invalid_argument("array of sample points is empty");
  if (nodes.size() != values.size()) throw std::invalid_argument("fp and xp are not of the same length.");
  if (nodes.size() == 1) return values.front();
  if (std::isnan(x)) return x;
  if (x > nodes.back()) return values.back();
  if (x < nodes.front()) return values.front();
  const auto after = std::upper_bound(nodes.begin(), nodes.end(), x);
  const std::size_t at = static_cast<std::size_t>(after - nodes.begin()) - 1;
  if (at + 1 == nodes.size() || nodes[at] == x) return values[at];
  const double slope = (values[at + 1] - values[at]) / (nodes[at + 1] - nodes[at]);
  double answer = slope * (x - nodes[at]) + values[at];
  if (std::isnan(answer)) {  // an infinite value or node at one end: numpy tries from the other
    answer = slope * (x - nodes[at + 1]) + values[at + 1];
    if (std::isnan(answer) && values[at] == values[at + 1]) answer = values[at];
  }
  return answer;
}

double Trapezoid(std::span<const double> values, std::span<const double> nodes) {
  if (nodes.size() != values.size()) throw std::invalid_argument("a value is needed at every node");
  if (nodes.size() < 2) return 0.0;
  std::vector<double> strips(nodes.size() - 1);
  for (std::size_t i = 0; i < strips.size(); ++i) {
    strips[i] = (nodes[i + 1] - nodes[i]) * (values[i + 1] + values[i]) / 2.0;
  }
  return PairwiseSum(strips);
}

double Dot(std::span<const double> a, std::span<const double> b) {
  if (a.size() != b.size()) throw std::invalid_argument("both vectors must have the same length");
  double total = 0.0;
  for (std::size_t i = 0; i < a.size(); ++i) total += a[i] * b[i];
  return total;
}

void SolveByElimination(std::size_t size, std::span<double> matrix, std::span<double> right) {
  if (size == 0) return;
  if (matrix.size() != size * size || right.size() % size != 0) throw std::invalid_argument("matrix and right side do not fit");
  const std::size_t columns = right.size() / size;
  const auto a = [&](std::size_t row, std::size_t column) -> double& { return matrix[row * size + column]; };
  const auto b = [&](std::size_t row, std::size_t column) -> double& { return right[row * columns + column]; };
  for (std::size_t k = 0; k < size; ++k) {
    std::size_t pivot = k;
    for (std::size_t i = k + 1; i < size; ++i) {
      if (std::abs(a(i, k)) > std::abs(a(pivot, k))) pivot = i;
    }
    if (a(pivot, k) == 0.0) throw std::invalid_argument("Singular matrix");
    if (pivot != k) {
      for (std::size_t j = 0; j < size; ++j) std::swap(a(k, j), a(pivot, j));
      for (std::size_t j = 0; j < columns; ++j) std::swap(b(k, j), b(pivot, j));
    }
    // LAPACK multiplies by the reciprocal of the pivot, here and below; dividing gives other last bits.
    const double reciprocal = 1.0 / a(k, k);
    for (std::size_t i = k + 1; i < size; ++i) {
      const double factor = a(i, k) * reciprocal;
      for (std::size_t j = k + 1; j < size; ++j) a(i, j) -= factor * a(k, j);
      for (std::size_t j = 0; j < columns; ++j) b(i, j) -= factor * b(k, j);
    }
  }
  for (std::size_t k = size; k-- > 0;) {
    const double reciprocal = 1.0 / a(k, k);
    for (std::size_t j = 0; j < columns; ++j) {
      b(k, j) *= reciprocal;
      for (std::size_t i = 0; i < k; ++i) b(i, j) -= b(k, j) * a(i, k);
    }
  }
}

}  // namespace aerodt::foundation::numeric
