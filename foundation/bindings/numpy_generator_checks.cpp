// Lets the tests put the C++ generator next to numpy's own.
#include <pybind11/numpy.h>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/random/numpy_generator.hpp"

using aerodt::foundation::random::NumpyGenerator;

namespace {

template <typename Value, typename Draw>
py::array_t<Value> Drawn(py::ssize_t count, Draw&& draw) {
  py::array_t<Value> values(count);
  Value* const at = values.mutable_data();
  for (py::ssize_t i = 0; i < count; ++i) at[i] = draw();
  return values;
}

}  // namespace

AERODT_PYTHON_BINDING(numpy_generator_checks) {
  py::class_<NumpyGenerator>(module, "NumpyGenerator")
      .def(py::init<std::uint64_t>())
      .def(py::init([](std::uint64_t high, std::uint64_t low, std::uint64_t increment_high, std::uint64_t increment_low) {
        return NumpyGenerator(NumpyGenerator::State{high, low, increment_high, increment_low});
      }))
      .def("position",
           [](const NumpyGenerator& self) {
             const auto& [high, low, increment_high, increment_low] = self.Position();
             return std::tuple(high, low, increment_high, increment_low);
           })
      .def("random",
           [](NumpyGenerator& self, py::ssize_t count) { return Drawn<double>(count, [&] { return self.Random(); }); })
      .def("uniform", [](NumpyGenerator& self, double low, double high,
                         py::ssize_t count) { return Drawn<double>(count, [&] { return self.Uniform(low, high); }); })
      .def("normal", [](NumpyGenerator& self, double mean, double deviation,
                        py::ssize_t count) { return Drawn<double>(count, [&] { return self.Normal(mean, deviation); }); })
      .def("poisson", [](NumpyGenerator& self, double expected, py::ssize_t count) {
        return Drawn<std::int64_t>(count, [&] { return self.Poisson(expected); });
      });
}
