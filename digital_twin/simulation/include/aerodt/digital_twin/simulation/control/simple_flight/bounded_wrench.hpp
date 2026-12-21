#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <memory_resource>
#include <span>
#include <vector>

namespace aerodt::digital_twin::simulation::control::simple_flight::bounded_wrench {
using Six = std::array<double, 6>;
inline double Dot(const Six& a, const Six& b) {
  double result = 0;
  for (std::size_t i = 0; i < 6; ++i) result += a[i] * b[i];
  return result;
}
inline bool Solve(std::span<double*> a, std::span<double> b, std::span<double> x, std::size_t n) {
  for (std::size_t k = 0; k < n; ++k) {
    std::size_t pivot = k;
    for (std::size_t j = k + 1; j < n; ++j)
      if (std::abs(a[j][k]) > std::abs(a[pivot][k])) pivot = j;
    if (std::abs(a[pivot][k]) < 1e-14) return false;
    if (pivot != k) {
      std::swap(a[pivot], a[k]);
      std::swap(b[pivot], b[k]);
    }
    const auto* top = a[k];
    for (std::size_t j = k + 1; j < n; ++j) {
      auto* row = a[j];
      const double r = row[k] / top[k];
      // The eliminated column is never read by a later pivot or backsolve.
      for (std::size_t l = k + 1; l < n; ++l) row[l] -= r * top[l];
      b[j] -= r * b[k];
    }
  }
  for (std::size_t k = n; k-- > 0;) {
    double value = b[k];
    for (std::size_t j = k + 1; j < n; ++j) value -= a[k][j] * x[j];
    x[k] = value / a[k][k];
  }
  return true;
}

// Columns and targets use the same six weighted force/moment units as WrenchMixer.
inline bool Allocate(std::span<const Six> columns, const Six& target,
    std::span<const double> lower, std::span<const double> upper, std::span<double> u,
    std::pmr::memory_resource& scratch) {
  const auto n = columns.size();
  if (!n) return true;
  // One workspace per solve. The two dense systems and their indices are
  // overwritten before use, including when the active set shrinks or grows.
  // Keep larger imported configurations on the caller's original arena.
  constexpr std::size_t capacity = 12;
  std::array<double, 2 * capacity * capacity + 3 * capacity> numbers;
  std::array<int, capacity> bounds;
  std::array<std::size_t, capacity> indices;
  std::array<double*, capacity> rows;
  std::pmr::vector<double> extra_numbers(&scratch);
  std::pmr::vector<int> extra_bounds(&scratch);
  std::pmr::vector<std::size_t> extra_indices(&scratch);
  std::pmr::vector<double*> extra_rows(&scratch);
  if (n > capacity) {
    extra_numbers.resize(2 * n * n + 3 * n);
    extra_bounds.resize(n);
    extra_indices.resize(n);
    extra_rows.resize(n);
  }
  auto* h = n <= capacity ? numbers.data() : extra_numbers.data();
  auto* entries = h + n * n;
  auto* b = entries + n * n;
  std::span<double> rhs(b + n, n), x(b + 2 * n, n);
  auto* active = n <= capacity ? bounds.data() : extra_bounds.data();
  auto* free = n <= capacity ? indices.data() : extra_indices.data();
  std::span<double*> matrix(n <= capacity ? rows.data() : extra_rows.data(), n);
  for (std::size_t i = 0; i < n; ++i) {
    active[i] = 0;
    free[i] = i;
    matrix[i] = entries + i * n;
    rhs[i] = b[i] = Dot(columns[i], target);
    u[i] = std::clamp(0.0, lower[i], upper[i]);
    for (std::size_t j = 0; j < i; ++j)
      h[i * n + j] = h[j * n + i] = Dot(columns[i], columns[j]);
    h[i * n + i] = Dot(columns[i], columns[i]) + 1e-10;
  }
  bool converged = false;
  // Reuse factorization scratch within this allocation, rather than copying
  // and allocating a matrix on every active-set iteration.
  std::size_t count = n;
  // Initially all variables are free, in column order. Start directly from
  // the Gram matrix. Gather the reduced system only after a bound is hit.
  std::copy_n(h, n * n, entries);
  for (int iteration = 0; iteration < 100; ++iteration) {
    if (iteration > 0) {
      count = 0;
      for (std::size_t i = 0; i < n; ++i) if (!active[i]) free[count++] = i;
      for (std::size_t i = 0; i < count; ++i) {
        rhs[i] = b[free[i]];
        const auto* row = h + free[i] * n;
        for (std::size_t j = 0; j < n; ++j) if (active[j]) rhs[i] -= row[j] * u[j];
        for (std::size_t j = 0; j < count; ++j) matrix[i][j] = row[free[j]];
      }
    }
    if (!Solve(matrix, rhs, x, count)) break;
    double fraction = 1.0;
    std::size_t hit = n; int hit_side = 0;
    for (std::size_t k = 0; k < count; ++k) {
      const auto i = free[k]; const double delta = x[k] - u[i];
      const int side = x[k] < lower[i] ? -1 : x[k] > upper[i] ? 1 : 0;
      if (side) {
        const double alpha = ((side < 0 ? lower[i] : upper[i]) - u[i]) / delta;
        if (alpha < fraction) { fraction = std::max(0.0, alpha); hit = i; hit_side = side; }
      }
    }
    for (std::size_t k = 0; k < count; ++k) {
      const auto i = free[k]; u[i] = std::clamp(u[i] + fraction * (x[k] - u[i]), lower[i], upper[i]);
    }
    if (hit != n) { active[hit] = hit_side; continue; }
    double worst = 1e-10; std::size_t release = n;
    for (std::size_t i = 0; i < n; ++i) if (active[i]) {
      double gradient = -b[i];
      for (std::size_t j = 0; j < n; ++j) gradient += h[i * n + j] * u[j];
      const double violation = active[i] * gradient;
      if (violation > worst) { worst = violation; release = i; }
    }
    if (release == n) { converged = true; break; }
    active[release] = 0;
  }
  return converged;
}
}
