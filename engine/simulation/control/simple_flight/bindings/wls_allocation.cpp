#include <pybind11/numpy.h>

#include <cstdint>
#include <optional>
#include <span>
#include <stdexcept>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/control/wls_allocation.hpp"

namespace control = aerodt::engine::control;

namespace {

constexpr int kAsNeeded = py::array::c_style | py::array::forcecast;
using Reals = py::array_t<double, kAsNeeded>;
using Holds = py::array_t<std::int8_t, kAsNeeded>;

[[nodiscard]] std::span<const double> View(const Reals& values) {
  return {values.data(), static_cast<std::size_t>(values.size())};
}
[[nodiscard]] std::span<const double> View(const std::optional<Reals>& values) {
  return values ? View(*values) : std::span<const double>();
}

[[nodiscard]] py::tuple Allocate(const Reals& effect, const Reals& request, const Reals& lower, const Reals& upper,
                                 const Reals& preferred, const Reals& wrench_weights,
                                 const std::optional<Reals>& thrust_weights, double gamma, const std::optional<Reals>& start,
                                 const std::optional<Holds>& working, int iterations, double tolerance) {
  if (effect.ndim() != 2 || effect.shape(0) != request.size()) {
    throw std::invalid_argument("The effect needs a row for each component of the wrench.");
  }
  const control::ThrustRequest asked{.effect = View(effect),
                                     .wrench = View(request),
                                     .wrench_weights = View(wrench_weights),
                                     .lower = View(lower),
                                     .upper = View(upper),
                                     .preferred = View(preferred),
                                     .thrust_weights = View(thrust_weights),
                                     .gamma = gamma,
                                     .iterations = iterations,
                                     .tolerance = tolerance};
  std::vector<control::ActuatorHold> holds;
  if (working) {
    for (py::ssize_t i = 0; i < working->size(); ++i) holds.push_back(static_cast<control::ActuatorHold>(working->data()[i]));
  }
  try {
    const auto answer = control::AllocateThrusts(asked, View(start), holds);
    Holds held(static_cast<py::ssize_t>(answer.holds.size()));
    for (std::size_t i = 0; i < answer.holds.size(); ++i) held.mutable_data()[i] = static_cast<std::int8_t>(answer.holds[i]);
    return py::make_tuple(Reals(static_cast<py::ssize_t>(answer.thrust.size()), answer.thrust.data()), held, answer.converged);
  } catch (const std::domain_error& error) {
    PyErr_SetString(py::module_::import("numpy.linalg").attr("LinAlgError").ptr(), error.what());
    throw py::error_already_set();
  }
}

}  // namespace

AERODT_PYTHON_BINDING(wls_allocation) {
  module.def("allocate", &Allocate, py::arg("effect"), py::arg("request"), py::arg("lower"), py::arg("upper"),
             py::arg("preferred"), py::kw_only(), py::arg("wrench_weights"), py::arg("thrust_weights") = py::none(),
             py::arg("gamma") = 1.0e4, py::arg("start") = py::none(), py::arg("working") = py::none(),
             py::arg("iterations") = 60, py::arg("tolerance") = 1e-9,
             R"(Thrusts `u` (and the active set, for the next call's warm start) for the wrench `request`.

effect: (m, n) wrench per unit of each actuator. request: (m,). lower, upper, preferred: (n,).
wrench_weights: (m,) Wv. thrust_weights: (n,) Wu (ones). start, working: a previous answer to start from.
Returns (u, working, converged).)");
}
