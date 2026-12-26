#pragma once

// What numpy answers for whole arrays, bit for bit, as plain C++.
//
// Parts of the simulation were written with numpy, and numpy has rules of its own: it adds in blocks, its larger-of-two
// lets a NaN through, its table look-up has a fixed formula between two nodes. The functions below keep those answers.
// A formula applied element by element needs none of them; Python's own sum(), max() and round() are in exact_math.hpp.
//
// Matrix products and linear systems are different: numpy hands them to BLAS and LAPACK, whose kernels are chosen by the
// processor, so their last bits are the same on no two computers and are nobody's contract. Dot and SolveByElimination
// add plainly, left to right. They stand for `a @ b` and numpy.linalg wherever those were used.

#include <cstddef>
#include <span>

namespace aerodt::foundation::numeric {

// `np.sum(values)`: halves of halves, and in each piece of up to 128 values eight running sums.
[[nodiscard]] double PairwiseSum(std::span<const double> values);
// `np.mean(values)`; NaN when there are none.
[[nodiscard]] double PairwiseMean(std::span<const double> values);
// The same of an array of float32, which numpy adds and divides in float32.
[[nodiscard]] float PairwiseSum(std::span<const float> values);
[[nodiscard]] float PairwiseMean(std::span<const float> values);

// `np.maximum(a, b)` and `np.minimum(a, b)`: a NaN on either side is the answer, and of 0.0 and -0.0 it is `b`.
[[nodiscard]] constexpr double LargerOf(double a, double b) { return a > b || a != a ? a : b; }
[[nodiscard]] constexpr double SmallerOf(double a, double b) { return a < b || a != a ? a : b; }
// `np.clip(value, low, high)` with two numbers as limits. (With an array as a limit numpy takes
// SmallerOf(LargerOf(value, low), high), which differs only in the sign of a zero.)
[[nodiscard]] constexpr double Clip(double value, double low, double high) {
  return value < low ? low : value > high ? high : value;
}

// `np.interp(x, nodes, values)`: straight lines between nodes in ascending order, the end values outside them.
[[nodiscard]] double Interpolate(double x, std::span<const double> nodes, std::span<const double> values);
// `np.trapezoid(values, nodes)`: the area under those lines.
[[nodiscard]] double Trapezoid(std::span<const double> values, std::span<const double> nodes);

// a[0] * b[0] + a[1] * b[1] + ..., added in this order.
[[nodiscard]] double Dot(std::span<const double> a, std::span<const double> b);
// Solves matrix * x = right in place: `matrix` (size x size, row by row) is used up, `right` (size rows of equal length)
// becomes x. With the identity as `right` that is the inverse. Elimination with exchange of rows; throws
// std::invalid_argument "Singular matrix" when no pivot is left.
void SolveByElimination(std::size_t size, std::span<double> matrix, std::span<double> right);

}  // namespace aerodt::foundation::numeric
