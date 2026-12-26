// Lets the tests put numpy's own answers next to the ones of array_math.
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/numeric/array_math.hpp"

using namespace aerodt::foundation;

AERODT_PYTHON_BINDING(array_math_checks) {
  using Values = std::vector<double>;
  module.def("sum", [](const Values& values) { return numeric::PairwiseSum(values); });
  module.def("mean", [](const Values& values) { return numeric::PairwiseMean(values); });
  module.def("maximum", [](double a, double b) { return numeric::LargerOf(a, b); });
  module.def("minimum", [](double a, double b) { return numeric::SmallerOf(a, b); });
  module.def("clip", [](double value, double low, double high) { return numeric::Clip(value, low, high); });
  module.def("interp",
             [](double x, const Values& nodes, const Values& values) { return numeric::Interpolate(x, nodes, values); });
  module.def("trapezoid", [](const Values& values, const Values& nodes) { return numeric::Trapezoid(values, nodes); });
  module.def("dot", [](const Values& a, const Values& b) { return numeric::Dot(a, b); });
  module.def("solve", [](std::size_t size, Values matrix, Values right) {
    numeric::SolveByElimination(size, matrix, right);
    return right;
  });
}
