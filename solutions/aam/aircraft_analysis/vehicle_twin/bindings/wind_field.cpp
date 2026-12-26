#include "aerodt/solutions/aam/aircraft_analysis/wind_field.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "unpacked.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;
using analysis::TurbulentWind;
using analysis::WindVector;

namespace {

[[nodiscard]] py::tuple TupleOf(const WindVector& wind) { return py::make_tuple(wind[0], wind[1], wind[2]); }

// What a caller sent. Only plain numbers and texts count: anything else (a bool, a numpy number, a list)
// becomes null, and the check refuses it there where `type(value) in (int, float)` did.
[[nodiscard]] Json SentWind(const py::object& raw) {
  if (raw.is_none()) return Json();
  if (!py::isinstance<py::dict>(raw)) return Json(false);
  Json::Record sent;
  for (const auto& [name, value] : py::reinterpret_borrow<py::dict>(raw)) {
    const bool plain = PyLong_CheckExact(value.ptr()) || PyFloat_CheckExact(value.ptr()) || PyUnicode_Check(value.ptr());
    sent.Set(py::str(name).cast<std::string>(), plain ? aerodt::communication::python::ToJson(value) : Json());
  }
  return Json(std::move(sent));
}

}  // namespace

AERODT_PYTHON_BINDING(wind_field, "velocity_runtime") {
  py::dict intensities;
  for (const auto& level : analysis::TurbulenceLevels()) {
    intensities[py::str(level.id)] = py::dict(py::arg("name") = level.name, py::arg("name_en") = level.name_en,
                                              py::arg("share") = level.share, py::arg("floor_mps") = level.floor_mps);
  }
  module.attr("INTENSITIES") = intensities;
  py::dict kinds;
  for (const auto& kind : analysis::WindKinds()) {
    kinds[py::str(kind.id)] =
        py::dict(py::arg("name") = kind.name, py::arg("name_en") = kind.name_en, py::arg("tip") = kind.tip);
  }
  module.attr("KINDS") = kinds;

  // Shared: a runtime flies in the wind object whose `uniform` a check sets.
  py::class_<TurbulentWind, aerodt::engine::contracts::WindField, std::shared_ptr<TurbulentWind>>(module, "TurbulentWind")
      .def(py::init([](const py::object& base_ned, const std::optional<std::string>& intensity, const py::object& seed) {
        const auto known = intensity ? analysis::IntensityNamed(*intensity) : std::nullopt;
        if (!known) throw std::invalid_argument("난류 세기를 확인하세요.");
        const auto [north, east, down] = analysis::Unpacked<3>(base_ned);
        return TurbulentWind({py::float_(north), py::float_(east), py::float_(down)}, *known,
                             py::int_(seed).cast<std::int64_t>());
      }), py::arg("base_ned"), py::arg("intensity") = "moderate", py::arg("seed") = 0)
      .def("__call__", [](const TurbulentWind& field, double time_s) { return TupleOf(field.At(time_s)); }, py::arg("time_s"))
      .def("at_height", [](const TurbulentWind& field, double time_s, double agl_m) {
        return TupleOf(field.AtHeight(time_s, agl_m));
      }, py::arg("time_s"), py::arg("agl_m"))
      .def_readwrite("uniform", &TurbulentWind::uniform)
      .def_property_readonly("base", [](const TurbulentWind& field) { return TupleOf(field.Base()); })
      .def_property_readonly("sigma", &TurbulentWind::SigmaMps)
      .def_property_readonly("vertical_sigma", &TurbulentWind::VerticalSigmaMps)
      .def_property_readonly("along", [](const TurbulentWind& field) {
        return std::tuple(field.Along()[0], field.Along()[1]);
      });

  module.def("check_wind", [](const py::object& raw) {
    try {
      return analysis::CheckWind(SentWind(raw));
    } catch (const analysis::UnknownWindName& problem) {
      // The name was looked up in a dict, and what cannot be looked up there (a list) is a TypeError.
      (void)py::hash(raw[problem.Field()]);
      throw;
    }
  }, py::arg("raw") = py::none());
  module.def("wind_inputs", [](const Json& wind) {
    auto input = analysis::WindInputs(analysis::WindSetting::FromRecord(wind));
    return py::make_tuple(TupleOf(input.base_ned_mps), wind.At("kind"), std::move(input.field));
  }, py::arg("wind"));
}
