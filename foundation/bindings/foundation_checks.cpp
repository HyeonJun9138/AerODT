// Lets the tests put the arithmetic of foundation next to Python's own.
#include "aerodt/communication/python/binding.hpp"

#include <cmath>
#include "aerodt/foundation/hash/sha1.hpp"
#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/foundation/records/integer_set.hpp"
#include "aerodt/foundation/records/loose_values.hpp"

using namespace aerodt::foundation;

AERODT_PYTHON_BINDING(foundation_checks) {
  module.def("hypot", [](const std::vector<double>& values) { return numeric::Hypot(values); });
  module.def("hypot2", [](double x, double y) { return numeric::Hypot(x, y); });
  module.def("hypot3", [](double x, double y, double z) { return numeric::Hypot(x, y, z); });
  module.def("dist", [](const std::vector<double>& a, const std::vector<double>& b) { return numeric::Distance(a, b); });
  module.def("quotient", &numeric::Quotient);
  module.def("modulo", [](double x, double y) { return numeric::FloorModulo(x, y); });
  module.def("floor_divide", [](double x, double y) { return numeric::FloorDivide(x, y); });
  module.def("divmod", [](double x, double y) {
    const auto [quotient, remainder] = numeric::DivMod(x, y);
    return py::make_tuple(quotient, remainder);
  });
  module.def("modulo_integer", [](std::int64_t x, std::int64_t y) { return numeric::FloorModulo(x, y); });
  module.def("floor_divide_integer", [](std::int64_t x, std::int64_t y) { return numeric::FloorDivide(x, y); });
  module.def("power", &numeric::Power);
  module.def("round_integer", &numeric::RoundToInteger);
  module.def("round_digits", &numeric::RoundToDigits);
  module.def("floor_integer", &numeric::FloorToInteger);
  module.def("ceil_integer", &numeric::CeilToInteger);
  module.def("sum", [](const std::vector<double>& values) { return numeric::Sum(values); });
  module.def("fsum", [](const std::vector<double>& values) { return numeric::ExactSum(values); });
  module.def("fmean", [](const std::vector<double>& values) { return numeric::FastMean(values); });
  module.def("mean", [](const std::vector<double>& values) { return numeric::Mean(values); });
  module.def("isclose", &numeric::IsClose, py::arg("a"), py::arg("b"), py::arg("rel_tol") = 1e-09, py::arg("abs_tol") = 0.0);
  module.def("radians", &numeric::Radians);
  module.def("degrees", &numeric::Degrees);
  module.def("repr", &numeric::ShortestText);
  module.def("fixed", &numeric::FixedText);
  module.def("sha1", [](const py::bytes& data) { return hash::Sha1Hex(std::string(data)); });
  module.def("sha256", [](const py::bytes& data) { return hash::Sha256Hex(std::string(data)); });
  module.def("library", [](const std::string& name, double x, double y) {
    // The C library's functions as the calculations call them.
    if (name == "sin") return std::sin(x);
    if (name == "cos") return std::cos(x);
    if (name == "tan") return std::tan(x);
    if (name == "asin") return std::asin(x);
    if (name == "acos") return std::acos(x);
    if (name == "atan") return std::atan(x);
    if (name == "atan2") return std::atan2(x, y);
    if (name == "exp") return std::exp(x);
    if (name == "log") return std::log(x);
    if (name == "log10") return std::log10(x);
    if (name == "log2") return std::log2(x);
    if (name == "log1p") return std::log1p(x);
    if (name == "expm1") return std::expm1(x);
    if (name == "sinh") return std::sinh(x);
    if (name == "cosh") return std::cosh(x);
    if (name == "tanh") return std::tanh(x);
    if (name == "sqrt") return std::sqrt(x);
    if (name == "cbrt") return std::cbrt(x);
    if (name == "erf") return std::erf(x);
    if (name == "erfc") return std::erfc(x);
    if (name == "fmod") return std::fmod(x, y);
    throw py::key_error(name);
  });
  module.def("round_trip", [](records::Json value) { return value; });
  module.def("dumps", [](const records::Json& value, bool ascii_only, bool sort_keys, bool compact, int indent) {
    return value.Dump({ascii_only, sort_keys, compact, indent, true});
  }, py::arg("value"), py::arg("ascii_only") = true, py::arg("sort_keys") = false, py::arg("compact") = false,
     py::arg("indent") = -1);
  module.def("loads", [](const std::string& text) { return records::Json::Parse(text); });
  module.def("loose_real", &records::LooseReal);
  module.def("equal", [](const records::Json& a, const records::Json& b) { return a == b; });
  module.def("missing_field", [](const records::Json& value, const std::string& name) { return value.At(name); });
  module.def("ordered_steps", [](const std::vector<std::tuple<std::string, std::string, std::int64_t>>& steps) {
    records::OrderedMap<std::string, std::int64_t> map;
    for (const auto& [step, key, value] : steps) {
      if (step == "set") map.Set(key, value);
      if (step == "setdefault") map.SetDefault(key, value);
      if (step == "pop") (void)map.Pop(key);
      if (step == "clear") map.Clear();
    }
    return map;
  });
  module.def("integer_set_walk", [](const std::vector<std::int64_t>& numbers) {
    records::IntegerSet set;
    for (const std::int64_t number : numbers) set.Insert(number);
    return std::vector<std::int64_t>(set.begin(), set.end());
  });

  using random::MersenneTwister;
  py::class_<MersenneTwister>(module, "Random")
      .def(py::init<std::int64_t>())
      .def(py::init([](const std::string& seed) { return MersenneTwister(std::string_view(seed)); }))
      .def("random", &MersenneTwister::Random)
      .def("uniform", &MersenneTwister::Uniform)
      .def("gauss", &MersenneTwister::Gauss)
      .def("normalvariate", &MersenneTwister::NormalVariate)
      .def("lognormvariate", &MersenneTwister::LogNormalVariate)
      .def("expovariate", &MersenneTwister::ExponentialVariate)
      .def("triangular", &MersenneTwister::Triangular)
      .def("getrandbits", &MersenneTwister::Bits)
      .def("randint", &MersenneTwister::Integer)
      .def("shuffle", [](MersenneTwister& self, std::vector<std::int64_t> items) { self.Shuffle(items); return items; })
      .def("sample", &MersenneTwister::SamplePlaces)
      .def("choices", [](MersenneTwister& self, const std::vector<double>& weights, std::size_t take) {
        return self.WeightedPlaces(weights, take);
      });
}
