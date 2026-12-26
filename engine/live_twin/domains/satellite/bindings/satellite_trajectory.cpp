#include "aerodt/engine/live_twin/satellite/satellite_trajectory.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <limits>
#include <optional>
#include <stdexcept>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/view_box.hpp"
#include "aerodt/engine/live_twin/satellite/orbit_message.hpp"

namespace satellite = aerodt::engine::live_twin::satellite;
using aerodt::communication::python::Real;
using aerodt::foundation::records::Json;
using satellite::EcefState;
using satellite::MeanElements;
using satellite::OrbitMoment;
using satellite::OrbitShape;
using satellite::Sgp4Error;
using satellite::Sgp4Orbit;
using satellite::Sgp4State;
using satellite::TickState;

namespace {

using Triple = std::tuple<double, double, double>;

[[nodiscard]] Triple ToTuple(const std::array<double, 3>& vector) { return {vector[0], vector[1], vector[2]}; }

// ---------------------------------------------------------------- one entry of the catalogue

[[nodiscard]] double AsFloat(const py::object& value) {  // float(value): a number, or a text that holds one
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (!number) throw py::error_already_set();
  return PyFloat_AS_DOUBLE(number.ptr());
}

// The time of an epoch in days. A spelling EpochDays does not know is left to Python, which reads a few more and
// says what is wrong with the rest.
[[nodiscard]] double AsEpoch(const py::object& value) {
  Py_ssize_t size = 0;
  const char* const text = PyUnicode_Check(value.ptr()) ? PyUnicode_AsUTF8AndSize(value.ptr(), &size) : nullptr;
  if (text) {
    if (const auto days = satellite::EpochDays({text, static_cast<std::size_t>(size)})) return *days;
  }
  PyErr_Clear();
  const auto datetime = py::module_::import("datetime").attr("datetime");
  const py::object moment = datetime.attr("strptime")(value, "%Y-%m-%dT%H:%M:%S.%f");
  return py::cast<double>((moment - datetime(1949, 12, 31)).attr("total_seconds")()) / 86400.0;
}

// The labels of an entry have no part in its orbit, but an entry whose labels cannot be stored has always been
// left out of the catalogue: a classification that is not one letter, a designator that is not text, a number of
// more than 32 bits.
[[nodiscard]] Py_ssize_t TextSize(const py::object& value) {
  Py_ssize_t size = 0;
  if (!PyUnicode_Check(value.ptr())) throw py::type_error("a label of an element set has to be text");
  if (!PyUnicode_AsUTF8AndSize(value.ptr(), &size)) throw py::error_already_set();
  return size;
}

void CheckClassification(const py::object& value) {
  if (TextSize(value) != 1) throw py::type_error("the classification of an element set is one letter");
}

void CheckDesignator(const py::object& value) {
  static_cast<void>(TextSize(value[py::slice(2, std::nullopt, std::nullopt)]));  // it is kept without the century
}

void CheckNumber(const py::object& value) {
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Long(value.ptr()));
  if (!number) throw py::error_already_set();
  int overflow = 0;
  const long long whole = PyLong_AsLongLongAndOverflow(number.ptr(), &overflow);
  if (overflow != 0 || whole < std::numeric_limits<std::int32_t>::min() || whole > std::numeric_limits<std::int32_t>::max()) {
    throw std::overflow_error("a number of an element set has to fit 32 bits");
  }
}

// The fields of an Orbit Mean-Elements Message, whose numbers may be text. Entries are refused exactly where reading
// them with `sgp4.omm.initialize` into a `sgp4.api.Satrec` refused them. The number of the satellite is not
// looked at: the caller knows it, and the model has no use for it.
[[nodiscard]] Sgp4Orbit FromOmm(const py::object& fields) {
  const auto field = [&fields](const char* name) { return py::object(fields[name]); };
  CheckClassification(field("CLASSIFICATION_TYPE"));
  CheckDesignator(field("OBJECT_ID"));
  CheckNumber(field("EPHEMERIS_TYPE"));
  CheckNumber(field("ELEMENT_SET_NO"));
  CheckNumber(field("REV_AT_EPOCH"));
  satellite::OrbitMessage message;
  message.epoch_days = AsEpoch(field("EPOCH"));
  message.argument_of_perigee_deg = AsFloat(field("ARG_OF_PERICENTER"));
  message.bstar = AsFloat(field("BSTAR"));
  message.eccentricity = AsFloat(field("ECCENTRICITY"));
  message.inclination_deg = AsFloat(field("INCLINATION"));
  message.mean_anomaly_deg = AsFloat(field("MEAN_ANOMALY"));
  static_cast<void>(AsFloat(field("MEAN_MOTION_DDOT")));  // has to be a number, but SGP4 has no use for the two rates
  static_cast<void>(AsFloat(field("MEAN_MOTION_DOT")));
  message.mean_motion_rev_day = AsFloat(field("MEAN_MOTION"));
  message.ascending_node_deg = AsFloat(field("RA_OF_ASC_NODE"));
  return Sgp4Orbit(message.Elements());
}

// ---------------------------------------------------------------- models that are not ours

// Another orbit model, for example the compiled one of the sgp4 package: anything with its method `sgp4`.
[[nodiscard]] std::optional<EcefState> PropagateOther(const py::object& model, double unix_time_s) {
  const auto moment = OrbitMoment::At(unix_time_s);
  const auto day = py::reinterpret_steal<py::object>(PyLong_FromDouble(moment.julian_day));
  const auto [error, position, velocity] =
      py::cast<std::tuple<int, std::array<double, 3>, std::array<double, 3>>>(model.attr("sgp4")(day, moment.julian_fraction));
  return satellite::ToEarthFixed({static_cast<Sgp4Error>(error), position, velocity}, moment);
}

[[nodiscard]] std::optional<OrbitShape> ShapeOf(const py::object& model) {
  if (py::isinstance<Sgp4Orbit>(model)) return OrbitShape::FromElements(model.cast<const Sgp4Orbit&>().Elements());
  MeanElements elements;
  const py::object no_kozai = py::getattr(model, "no_kozai", py::none());
  if (!no_kozai.is_none()) elements.mean_motion_rad_min = Real(no_kozai);
  if (std::isfinite(elements.mean_motion_rad_min) && elements.mean_motion_rad_min > 0) {  // else it may lack the other two
    elements.eccentricity = AsFloat(model.attr("ecco"));
    elements.inclination_rad = Real(model.attr("inclo"));
  }
  return OrbitShape::FromElements(elements);
}

}  // namespace

AERODT_PYTHON_BINDING(satellite_trajectory) {
  module.attr("MAX_POINTS") = satellite::kMaxPathPoints;

  // What Python reads from it has the names of `sgp4.api.Satrec`.
  py::class_<Sgp4Orbit>(module, "Sgp4Orbit")
      .def(py::init([](double epoch, double bstar, double ecco, double argpo, double inclo, double mo, double no_kozai,
                       double nodeo) { return Sgp4Orbit({epoch, bstar, ecco, argpo, inclo, mo, no_kozai, nodeo}); }),
           py::arg("epoch"), py::arg("bstar"), py::arg("ecco"), py::arg("argpo"), py::arg("inclo"), py::arg("mo"),
           py::arg("no_kozai"), py::arg("nodeo"))
      .def_static("from_omm", &FromOmm, py::arg("fields"))
      .def("sgp4", [](const Sgp4Orbit& self, double jd, double fr) {
        const Sgp4State state = self.At(jd, fr);
        return std::tuple(static_cast<int>(state.error), ToTuple(state.position_km), ToTuple(state.velocity_km_s));
      }, py::arg("jd"), py::arg("fr"))
      .def_property_readonly("jdsatepoch", &Sgp4Orbit::EpochDay)
      .def_property_readonly("jdsatepochF", &Sgp4Orbit::EpochFraction)
      .def_property_readonly("epoch_unix_s", &Sgp4Orbit::EpochUnixS)
      .def_property_readonly("no_kozai", [](const Sgp4Orbit& self) { return self.Elements().mean_motion_rad_min; })
      .def_property_readonly("ecco", [](const Sgp4Orbit& self) { return self.Elements().eccentricity; })
      .def_property_readonly("inclo", [](const Sgp4Orbit& self) { return self.Elements().inclination_rad; });

  module.def("propagate_ecef", [](const py::object& sat, double unix_time) -> std::optional<std::tuple<Triple, Triple>> {
    const auto state = py::isinstance<Sgp4Orbit>(sat) ? satellite::PropagateEcef(sat.cast<const Sgp4Orbit&>(), unix_time)
                                                      : PropagateOther(sat, unix_time);
    if (!state) return std::nullopt;
    return std::tuple(ToTuple(state->position_m), ToTuple(state->velocity_mps));
  }, py::arg("sat"), py::arg("unix_time"));

  // All satellites of a tick at once: None (no state for this moment), False (not over the view) or
  // (position, velocity, latitude, longitude, height, valid until) for each orbit.
  module.def("satellite_states", [](const std::vector<py::object>& orbits, double target, double max_future_epoch_seconds,
                                    double max_epoch_age_seconds, const py::object& view, double margin_deg) {
    std::vector<const Sgp4Orbit*> models;
    models.reserve(orbits.size());
    for (const py::object& item : orbits) models.push_back(&item.cast<const Sgp4Orbit&>());
    std::optional<satellite::ViewBox> box;
    std::exception_ptr unreadable;  // a view with something missing matters only when a satellite is compared with it
    try {
      box = satellite::ReadView(view);
    } catch (...) {
      unreadable = std::current_exception();
    }
    const satellite::ElementAgeLimits limits{max_future_epoch_seconds, max_epoch_age_seconds};
    std::vector<TickState> states;
    {
      const py::gil_scoped_release unlocked;
      states = satellite::SatelliteStates(models, target, limits, box, margin_deg);
    }
    const auto carried = [](const TickState& state) { return state.status == TickState::Status::kCarried; };
    if (unreadable && std::any_of(states.begin(), states.end(), carried)) std::rethrow_exception(unreadable);
    py::list result(states.size());
    for (std::size_t index = 0; index < states.size(); ++index) {
      const TickState& state = states[index];
      switch (state.status) {
        case TickState::Status::kUnavailable: result[index] = py::none(); break;
        case TickState::Status::kOutOfView: result[index] = py::bool_(false); break;
        case TickState::Status::kCarried:
          result[index] = py::make_tuple(ToTuple(state.motion.position_m), ToTuple(state.motion.velocity_mps),
                                         state.place.latitude_deg, state.place.longitude_deg, state.place.altitude_m,
                                         state.valid_until_s);
          break;
      }
    }
    return result;
  }, py::arg("orbits"), py::arg("target"), py::arg("max_future_epoch_seconds"), py::arg("max_epoch_age_seconds"),
     py::arg("view") = py::none(), py::arg("margin_deg") = 0.0);

  module.def("orbit_summary", [](const py::object& sat) {
    const auto shape = ShapeOf(sat);
    return shape ? shape->ToRecord() : Json::Object();
  }, py::arg("sat"));
  module.def("sample_times", &satellite::SampleTimes, py::arg("target"), py::arg("start"), py::arg("end"),
             py::arg("coarse_samples"));
  module.def("satellite_trajectory", [](const py::object& sat, double epoch, double target, double valid_until, int samples) {
    std::optional<satellite::SatellitePath> path;
    if (py::isinstance<Sgp4Orbit>(sat)) {
      const auto& orbit = sat.cast<const Sgp4Orbit&>();
      const py::gil_scoped_release unlocked;
      path = satellite::SatelliteTrajectory(orbit, epoch, target, valid_until, samples);
    } else {
      path = satellite::SatelliteTrajectory([&sat](double moment) { return PropagateOther(sat, moment); }, ShapeOf(sat), epoch,
                                            target, valid_until, samples);
    }
    return path ? path->ToRecord() : Json();
  }, py::arg("sat"), py::arg("epoch"), py::arg("target"), py::arg("valid_until"), py::kw_only(),
     py::arg("samples") = satellite::kPathSamples);
}
