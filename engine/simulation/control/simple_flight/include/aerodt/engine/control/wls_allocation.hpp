#pragma once

// Bounded weighted least squares for many actuators: the rotor thrusts of a multirotor.
//
//   minimise  |Wu (u - u_preferred)|^2 + gamma |Wv (B u - v)|^2   subject to  lower <= u <= upper
//
// The second term asks for the wrench v (gamma large: first of all); the first picks, among the many ways an array of
// rotors can give it, the one nearest the preferred thrusts (an equal share). When v cannot be had within the bounds, Wv
// says which components give way first (yaw, for a multirotor). This is the active-set method of Haerkegaard (2002,
// "Efficient active set algorithms for solving constrained least squares problems in aircraft control allocation"), on the
// normal equations: with Wu > 0 they are positive definite, and an 18-rotor solve is a few small linear solves. The bounded
// solver of SimpleFlight (`bounded_wrench.hpp`, exported for seven actuators) solves the plain least squares of the same
// request; this one adds the preferred thrusts, which an array of eighteen rotors needs to have a single answer.
//
// A rotor whose thrust can only be zero (a failed rotor) is held at its bound from the start and never enters a solve.

#include <cstdint>
#include <span>
#include <vector>

namespace aerodt::engine::control {

// Whether an actuator is held at one of its bounds or free to move: the active set of the method.
enum class ActuatorHold : std::int8_t { kLower = -1, kFree = 0, kUpper = 1 };

// What is asked of the actuators. The arrays stay the caller's.
struct ThrustRequest {
  std::span<const double> effect;  // B: wrench per unit of each actuator, one row after the other for each of its components
  std::span<const double> wrench;  // v
  std::span<const double> wrench_weights;  // Wv, for each component of the wrench
  std::span<const double> lower;           // these three for each actuator
  std::span<const double> upper;
  std::span<const double> preferred;
  std::span<const double> thrust_weights;  // Wu, for each actuator; empty: all one
  double gamma{1.0e4};
  int iterations{60};
  double tolerance{1e-9};
};

struct ThrustAllocation {
  std::vector<double> thrust;       // u, always within the bounds
  std::vector<ActuatorHold> holds;  // for the next call's warm start
  bool converged{false};            // false: the iterations ran out before the best thrusts were found
};

// `start` and `holds` are a previous answer to start from. Empty, the search begins at the preferred thrusts with every
// actuator free. Lengths that do not fit throw std::invalid_argument; a request with more than one answer, which only
// thrust weights of zero allow, throws std::domain_error.
[[nodiscard]] ThrustAllocation AllocateThrusts(const ThrustRequest& request, std::span<const double> start = {},
                                               std::span<const ActuatorHold> holds = {});

}  // namespace aerodt::engine::control
