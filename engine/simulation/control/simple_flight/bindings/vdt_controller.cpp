#include "aerodt/engine/control/vdt_controller.hpp"

#include <array>
#include <cstddef>
#include <limits>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"

// The control law as plants written in Python fly it. They hand over what they measured as a dict, may answer for their rotors
// with functions of their own, and read what the law asks for and remembers under the names these have there.

namespace control = aerodt::engine::control;
namespace models = aerodt::models;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Matrix3;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;
using control::Kp2Controller;
using control::Kp2Feedback;
using control::NacelleValues;
using control::SurfaceValues;
using models::Kp2AircraftModel;

namespace {

using Pair = std::pair<double, double>;

template <std::size_t Count>
[[nodiscard]] std::array<double, Count> Numbers(const py::handle& list) {
  const Items items(list);
  if (items.Size() != Count) {
    throw std::invalid_argument("expected " + std::to_string(Count) + " numbers, got " + std::to_string(items.Size()));
  }
  std::array<double, Count> numbers;
  for (std::size_t i = 0; i < Count; ++i) numbers[i] = Real(items[i]);
  return numbers;
}
[[nodiscard]] Vector3 VectorOf(const std::array<double, 3>& numbers) { return {numbers[0], numbers[1], numbers[2]}; }
[[nodiscard]] py::tuple TupleOf(const NacelleValues& values) { return py::make_tuple(values.left, values.right); }
template <std::size_t Count>
[[nodiscard]] py::tuple TupleOf(const std::array<double, Count>& numbers) {
  return py::tuple(py::cast(numbers));
}

// ---- the aircraft -------------------------------------------------------------------------------------------------------

// A coefficient of an aircraft whose tables are Python functions.
class PythonTable final : public models::CoefficientTable {
 public:
  explicit PythonTable(const py::handle& function) : function_(py::reinterpret_borrow<py::object>(function)) {}

  [[nodiscard]] double At(double row, double column) const override {
    return CallPython<double>("coefficient table", function_, row, column);
  }
  [[nodiscard]] const py::object& Function() const { return function_; }

 private:
  py::object function_;
};

struct AircraftOfPython {
  std::shared_ptr<const Kp2AircraftModel> model;
  std::vector<std::shared_ptr<const PythonTable>> tables;  // of the model, where Python answers
};

// A `Kp2Definition` is a native aircraft already. Of any other definition it takes the numbers and the functions the law uses.
[[nodiscard]] AircraftOfPython AircraftFrom(const py::object& given) {
  if (py::isinstance<Kp2AircraftModel>(given)) return {given.cast<std::shared_ptr<Kp2AircraftModel>>(), {}};
  AircraftOfPython aircraft;
  const auto number = [&](const char* name) { return given.attr(name).cast<double>(); };
  const auto table = [&](const py::handle& function) {
    return aircraft.tables.emplace_back(std::make_shared<const PythonTable>(function));
  };
  auto model = std::make_shared<Kp2AircraftModel>();
  model->mass_kg = number("mass");
  model->wing_area_m2 = number("area");
  model->span_m = number("span");
  model->chord_m = number("chord");
  const py::object arms = given.attr("arms");
  for (const py::handle arm : arms) model->rotor_arms_m.push_back(VectorOf(Numbers<3>(arm)));
  model->rotor_senses = given.attr("senses").cast<std::vector<int>>();
  if (py::hasattr(given, "gear_friction")) model->gear_friction = number("gear_friction");
  model->surface_limits_deg = Numbers<models::kControlSurfaceCount>(given.attr("surface_limits_deg"));
  const py::dict tables = given.attr("tables");
  for (const auto& [name, function] : tables) model->SetTable(Text(name), table(function));
  model->rotor_diameter_m = number("diameter");
  model->blade_min_deg = number("blade_min");
  model->blade_max_deg = number("blade_max");
  model->thrust_coefficient = table(given.attr("ct"));
  model->power_coefficient = table(given.attr("cp"));
  model->hover_rps = number("hover_rps");
  aircraft.model = std::move(model);
  return aircraft;
}

// Only a definition whose coefficients are given in stability axes says where their reference point is.
[[nodiscard]] std::optional<control::SurfaceProjection> ProjectionOf(const py::object& model) {
  if (!py::hasattr(model, "aero_arm")) return std::nullopt;
  const auto [start, full] = Numbers<2>(model.attr("incidence_blend_deg"));
  return control::SurfaceProjection{.reference_arm_m = VectorOf(Numbers<3>(model.attr("aero_arm"))),
                                    .span_m = model.attr("span").cast<double>(),
                                    .chord_m = model.attr("chord").cast<double>(),
                                    .incidence_deg = {start, full}};
}

// ---- what a plant measured ----------------------------------------------------------------------------------------------

// The fields of a dict. With `partly` one that is not there reads as not a number instead of a KeyError.
class Measured {
 public:
  Measured(const py::handle& state, bool partly) : state_(state), partly_(partly) {}

  [[nodiscard]] bool Flag(const Key& key) const { return Truthy(Get(key)); }
  [[nodiscard]] double Number(const Key& key) const {
    const py::object value = Get(key);
    return value ? Real(value) : std::numeric_limits<double>::quiet_NaN();
  }
  template <std::size_t Count>
  [[nodiscard]] std::array<double, Count> List(const Key& key) const {
    if (const py::object value = Get(key)) return Numbers<Count>(value);
    std::array<double, Count> unknown;
    unknown.fill(std::numeric_limits<double>::quiet_NaN());
    return unknown;
  }
  [[nodiscard]] Vector3 Vector(const Key& key) const { return VectorOf(List<3>(key)); }

 private:
  [[nodiscard]] py::object Get(const Key& key) const { return partly_ ? FieldIf(state_, key) : Field(state_, key); }

  py::handle state_;
  bool partly_;
};

// `partly`: for the parts of a step that are asked on their own and look at some of it only.
[[nodiscard]] Kp2Feedback FeedbackFrom(const py::dict& state, bool partly) {
  static const Key kGrounded("grounded"), kAngles("angles"), kRates("rates"), kVelocity("velocity"), kPosition("position");
  static const Key kHeight("height"), kWind("wind"), kBodyAir("body_air"), kForward("forward"), kQbar("qbar"), kRho("rho");
  static const Key kAeroForce("aero_force"), kAeroMoment("aero_moment"), kFrontTilts("front_tilts"), kTilt("tilt_deg");
  static const Key kSurfaces("surfaces"), kThrust("thrust"), kRpm("rpm"), kBusV("bus_v");
  const Measured measured(state, partly);
  const auto [north_mps, east_mps, climb_mps] = measured.List<3>(kVelocity);
  const auto [north_m, east_m] = measured.List<2>(kPosition);
  const auto [left, right] = measured.List<2>(kFrontTilts);
  return {.grounded = measured.Flag(kGrounded),
          .attitude_rad = measured.Vector(kAngles),
          .rates_radps = measured.Vector(kRates),
          .north_mps = north_mps,
          .east_mps = east_mps,
          .climb_mps = climb_mps,
          .north_m = north_m,
          .east_m = east_m,
          .height_m = measured.Number(kHeight),
          .wind_mps = measured.Vector(kWind),
          .body_air_mps = measured.Vector(kBodyAir),
          .forward_mps = measured.Number(kForward),
          .dynamic_pressure_pa = measured.Number(kQbar),
          .air_density_kgpm3 = measured.Number(kRho),
          .aero_force_n = measured.Vector(kAeroForce),
          .aero_moment_nm = measured.Vector(kAeroMoment),
          .front_tilts_deg = {left, right},
          .tilt_deg = measured.Number(kTilt),
          .surfaces = measured.List<models::kControlSurfaceCount>(kSurfaces),
          .rotor_thrust_n = measured.List<control::kRotorCount>(kThrust),
          .rotor_rpm = measured.List<control::kRotorCount>(kRpm),
          .bus_v = measured.Number(kBusV)};
}

// The rotors of a plant in Python during one step. All of them say how fast they can turn (`available_rps`). One that knows
// its own rotors also says what thrust each can give (`thrust_capacity`) and which blade angle it will set (`rotor_blade`), and
// it takes no inflow from behind.
class PythonRotors final : public control::DrivenRotors {
 public:
  PythonRotors(std::shared_ptr<const Kp2AircraftModel> aircraft, const py::dict& state)
      : DrivenRotors(std::move(aircraft)), state_(state), capacity_(Of("thrust_capacity")), blade_(Of("rotor_blade")) {}

  [[nodiscard]] Point PointOf(std::size_t rotor, const Point& scheduled) const override {
    if (!blade_) return scheduled;
    const double axial = aerodt::foundation::numeric::MaxOf(0.0, scheduled.axial_mps);
    return {axial, CallPython<double>("rotor_blade", blade_, rotor, axial, scheduled.blade_deg)};
  }
  [[nodiscard]] double ThrustLimitN(std::size_t rotor, const aerodt::engine::simulation::RotorFlow& flow, double bus_v,
                                    double duty_limit) const override {
    if (!capacity_) return DrivenRotors::ThrustLimitN(rotor, flow, bus_v, duty_limit);
    return CallPython<double>("thrust_capacity", capacity_, rotor, flow.axial_mps, flow.air_density_kgpm3, flow.blade_deg,
                              bus_v, duty_limit);
  }

 protected:
  [[nodiscard]] double AvailableRps(const aerodt::engine::simulation::RotorFlow& flow, double bus_v,
                                    double duty_limit) const override {
    static const Key kAvailable("available_rps");
    return CallPython<double>("available_rps", Field(state_, kAvailable), flow.axial_mps, flow.air_density_kgpm3,
                              flow.blade_deg, bus_v, duty_limit);
  }

 private:
  [[nodiscard]] py::object Of(const char* name) const { return state_.contains(name) ? state_[name] : py::object(); }

  py::dict state_;
  py::object capacity_;
  py::object blade_;
};

// ---- the law ------------------------------------------------------------------------------------------------------------

// A law that Python made. The tables of its aircraft may lead back to whoever holds it, so the garbage collector sees them.
class LawForPython final : public Kp2Controller, public HoldsPython {
 public:
  LawForPython(AircraftOfPython aircraft, const std::optional<std::array<double, 9>>& inertia,
               control::Kp2LawProfile profile, double heading, int control_ticks,
               std::optional<control::SurfaceProjection> projection, std::shared_ptr<control::Kp2Transition> transition)
      : Kp2Controller(aircraft.model, inertia ? Matrix3{*inertia} : Matrix3{}, std::move(profile), heading, control_ticks,
                      std::move(projection), std::move(transition)),
        aircraft_(std::move(aircraft)),
        flies_(inertia.has_value()) {}

  void Fly(const py::dict& state, const std::array<double, 4>& command, double dt_s) {
    if (!flies_) throw std::invalid_argument("This law only checks presets: to fly it needs the inertia of the aircraft.");
    const auto [north, east, climb, turn] = command;
    Update(FeedbackFrom(state, false), {north, east, climb, turn}, PythonRotors(aircraft_.model, state), dt_s);
  }

  int VisitPython(visitproc visit, void* arg) const override {
    for (const auto& table : aircraft_.tables) Py_VISIT(table->Function().ptr());
    return 0;
  }
  // A circle never consists of laws alone: the Python objects in it let go.
  void ReleasePython() override {}

 private:
  AircraftOfPython aircraft_;
  bool flies_;
};

// A preset or gains as they came out of a file or a message. The law itself names what is wrong with them, so anything goes in
// here: what is neither a section nor a number becomes a text, which is refused wherever it stands.
[[nodiscard]] Json PresetFrom(const py::handle& given) {
  PyObject* const object = given.ptr();
  if (given.is_none()) return {};
  if (PyDict_Check(object)) {
    Json::Record record;
    for (const auto& [name, value] : py::reinterpret_borrow<py::dict>(given)) {
      record.Set(py::str(name).cast<std::string>(), PresetFrom(value));
    }
    return Json(std::move(record));
  }
  if (PyFloat_CheckExact(object)) return PyFloat_AS_DOUBLE(object);
  if (PyLong_CheckExact(object)) {
    const double number = PyLong_AsDouble(object);
    if (number != -1.0 || !PyErr_Occurred()) return number;
    PyErr_Clear();  // too large for a double
  }
  // A number of another kind counts only as the infinity that turns a limit off.
  if (PyFloat_Check(object) && PyFloat_AS_DOUBLE(object) == std::numeric_limits<double>::infinity()) {
    return PyFloat_AS_DOUBLE(object);
  }
  return "not a number of a preset";
}

[[nodiscard]] py::dict HandlingOf(const control::TuningPreset& tuning) {
  py::dict modes;
  for (std::size_t mode = 0; mode < tuning.handling.size(); ++mode) {
    if (const auto& values = tuning.handling[mode]) {
      modes[py::cast(control::NameOf(static_cast<control::FlightHandling>(mode)))] = values->ToRecord();
    }
  }
  return modes;
}

[[nodiscard]] py::object GroundSpoolOf(const Kp2Controller& self) {
  const auto& spool = self.memory.ground_spool;
  if (!spool) return py::none();
  py::dict record;
  record["t"] = spool->age_s;
  record["lift_share"] = spool->lift_share;
  record["start"] = spool->start_n;
  record["idle"] = spool->idle_n;
  if (spool->idle_ratio) record["idle_ratio"] = *spool->idle_ratio;
  return record;
}

[[nodiscard]] py::dict DiagnosticsOf(const Kp2Controller& self) {
  aerodt::communication::python::DictWriter record;
  if (const auto& report = self.Report()) report->WriteTo(record);
  return record.Record();
}

// `object.*first.*second ...`
template <typename Object>
[[nodiscard]] Object& Reach(Object& object) {
  return object;
}
template <typename Object, typename Member, typename... Rest>
[[nodiscard]] auto& Reach(Object& object, Member member, Rest... rest) {
  return Reach(object.*member, rest...);
}

// A number or a flag somewhere inside the law as an attribute of the law itself.
template <typename... Path>
void DefinePart(py::class_<Kp2Controller, std::shared_ptr<Kp2Controller>>& law, const char* name, Path... path) {
  using Value = std::remove_reference_t<decltype(Reach(std::declval<Kp2Controller&>(), path...))>;
  law.def_property(name, [path...](const Kp2Controller& self) -> Value { return Reach(self, path...); },
                   [path...](Kp2Controller& self, Value value) { Reach(self, path...) = value; });
}

[[nodiscard]] std::optional<Pair> PairOf(const std::optional<std::array<double, 2>>& numbers) {
  if (!numbers) return std::nullopt;
  return Pair((*numbers)[0], (*numbers)[1]);
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_controller, "models_vdt_kp2", "vdt_transition") {
  module.def("approach", &control::Approach, py::arg("value"), py::arg("target"), py::arg("step"));
  module.attr("LIMITS") = control::ControlLimits{}.ToRecord();
  module.attr("GROUND_LOWER_S") = control::kGroundLowerS;
  module.attr("GROUND_IDLE_S") = control::kGroundIdleS;
  module.attr("GROUND_LOAD_SHARE") = control::kGroundLoadShare;
  module.attr("GROUND_IDLE_SHARE") = control::kGroundIdleShare;

  using Request = Kp2Controller::Request;
  using Actuation = Kp2Controller::Actuation;
  using Memory = Kp2Controller::Memory;
  using Shaping = Memory::Shaping;
  py::class_<Kp2Controller, std::shared_ptr<Kp2Controller>> law(module, "ControlLaw");

  // What the pilot and the route ask for.
  DefinePart(law, "cruise", &Kp2Controller::request, &Request::cruise);
  DefinePart(law, "manual_tilt", &Kp2Controller::request, &Request::manual_tilt_deg);
  DefinePart(law, "pilot_pedal", &Kp2Controller::request, &Request::pilot_pedal);
  DefinePart(law, "wind_tilt_deg", &Kp2Controller::request, &Request::wind_tilt_deg);
  DefinePart(law, "route_speed_limit_mps", &Kp2Controller::request, &Request::route_speed_limit_mps);
  law.def_property("handling_mode", [](const Kp2Controller& self) {
        return self.request.handling ? std::optional(control::NameOf(*self.request.handling)) : std::nullopt;
      }, [](Kp2Controller& self, const std::optional<std::string>& name) {
        const auto handling = name ? control::FlightHandlingNamed(*name) : std::nullopt;
        if (name && !handling) throw py::key_error(*name);
        self.request.handling = handling;
      })
      .def("_set_rollout_trim", [](Kp2Controller& self, const py::object& trim) {
        self.request.rollout_trim =
            Truthy(trim) ? std::optional(control::GroundWindTrim::FromRecord(ToJson(trim))) : std::nullopt;
      }, py::arg("trim"));

  // What goes to the actuators.
  DefinePart(law, "blade", &Kp2Controller::actuation, &Actuation::blade_deg);
  DefinePart(law, "rear_duty_limit", &Kp2Controller::actuation, &Actuation::rear_duty_limit);
  DefinePart(law, "targets", &Kp2Controller::actuation, &Actuation::thrusts_n);
  law.def_property("front_tilts", [](const Kp2Controller& self) { return TupleOf(self.actuation.front_tilts_deg); },
                   [](Kp2Controller& self, const Pair& tilts) {
        self.actuation.front_tilts_deg = {tilts.first, tilts.second};
      })
      .def_property("surfaces", [](const Kp2Controller& self) { return TupleOf(self.actuation.surfaces); },
                    [](Kp2Controller& self, const SurfaceValues& surfaces) { self.actuation.surfaces = surfaces; })
      .def_property_readonly("nacelles", &Kp2Controller::Nacelles, py::return_value_policy::reference_internal);

  // What it remembers between two steps.
  DefinePart(law, "heading", &Kp2Controller::memory, &Memory::heading_rad);
  DefinePart(law, "tilt", &Kp2Controller::memory, &Memory::tilt_deg);
  DefinePart(law, "altitude_goal", &Kp2Controller::memory, &Memory::altitude_goal_m);
  DefinePart(law, "wing_climb_ref", &Kp2Controller::memory, &Memory::wing_climb_mps);
  DefinePart(law, "turn_accel_mps2", &Kp2Controller::memory, &Memory::turn_accel_mps2);
  DefinePart(law, "returning_to_hover", &Kp2Controller::memory, &Memory::returning_to_hover);
  DefinePart(law, "post_conversion_hover", &Kp2Controller::memory, &Memory::post_conversion_hover);
  DefinePart(law, "rear_restart_s", &Kp2Controller::memory, &Memory::rear_restart_s);
  DefinePart(law, "along_ref", &Kp2Controller::memory, &Memory::shaping, &Shaping::along_mps2);
  DefinePart(law, "pitch_ref_state", &Kp2Controller::memory, &Memory::shaping, &Shaping::pitch_rad);
  DefinePart(law, "bank_ref_state", &Kp2Controller::memory, &Memory::shaping, &Shaping::bank_rad);
  DefinePart(law, "wing_pitch_ref", &Kp2Controller::memory, &Memory::shaping, &Shaping::wing_pitch_rad);
  DefinePart(law, "accel_measured", &Kp2Controller::memory, &Memory::shaping, &Shaping::measured_accel_mps2);
  DefinePart(law, "last_along_speed", &Kp2Controller::memory, &Memory::shaping, &Shaping::last_along_mps);
  DefinePart(law, "climb_accel", &Kp2Controller::memory, &Memory::shaping, &Shaping::climb_accel_mps2);
  DefinePart(law, "last_climb_speed", &Kp2Controller::memory, &Memory::shaping, &Shaping::last_climb_mps);
  DefinePart(law, "turn_speed_cap", &Kp2Controller::memory, &Memory::shaping, &Shaping::turn_speed_cap_mps);
  DefinePart(law, "turn_speed_armed", &Kp2Controller::memory, &Memory::shaping, &Shaping::turn_speed_armed);
  law.def_property("hold_position", [](const Kp2Controller& self) { return PairOf(self.memory.hold_position_m); },
                   [](Kp2Controller& self, const std::optional<std::array<double, 2>>& position) {
        self.memory.hold_position_m = position;
      })
      .def_property("track_wind", [](const Kp2Controller& self) { return PairOf(self.memory.track_wind_mps); },
                    [](Kp2Controller& self, const std::optional<std::array<double, 2>>& wind) {
        self.memory.track_wind_mps = wind;
      })
      .def_property("ground_spool", &GroundSpoolOf, [](Kp2Controller& self, const py::none&) {
        self.memory.ground_spool.reset();
      }, "The rotors after a touchdown. It can be set to None: they have not been flown.")
      .def_property_readonly("diagnostics", &DiagnosticsOf);

  // The numbers it flies with.
  law.def_property_readonly("preset", &Kp2Controller::PresetName)
      .def_property_readonly("defaults", [](const Kp2Controller& self) { return self.Profile().gains.ToRecord(); })
      .def_property_readonly("gains", [](const Kp2Controller& self) { return self.Tuning().gains.ToRecord(); })
      .def_property_readonly("limits", [](const Kp2Controller& self) { return self.Tuning().limits.ToRecord(); })
      .def_property_readonly("tuning", [](const Kp2Controller& self) { return self.Tuning().profile.ToRecord(); })
      .def_property_readonly("handling_tuning", [](const Kp2Controller& self) { return HandlingOf(self.Tuning()); })
      .def("_tuned", [](const Kp2Controller& self, std::string_view key) { return self.Tuning().profile.ValueOf(key); },
           py::arg("key"))
      .def("apply_tuning", [](Kp2Controller& self, std::optional<std::string> name, const py::object& preset) {
        if (preset.is_none()) return self.ClearTuning();
        self.ApplyTuning(std::move(name), self.CheckTuning(PresetFrom(preset)));
      }, py::arg("name").none(true), py::arg("preset").none(true),
           "Fly with a tuning preset: limits, profile values, mode handling and gains, all checked.\n\n"
           "`preset` None returns to the profile and its default gains. Either way the reference shaping and the turn speed\n"
           "limit start again from the present flight.")
      .def("check_tuning", [](const Kp2Controller& self, const py::object& preset) {
        const control::TuningPreset checked = self.CheckTuning(PresetFrom(preset));
        return py::make_tuple(checked.limits.ToRecord(), checked.profile.ToRecord(), HandlingOf(checked),
                              checked.gains.ToRecord());
      }, py::arg("preset").none(true),
           "The limits, profile values, mode handling and gains a tuning preset flies with.\n\n"
           "Raises ValueError with the reason when anything in it is malformed or out of range. Nothing changes here, so a\n"
           "caller can check a preset before deciding to apply it.")
      .def("tune", [](Kp2Controller& self, const py::object& changes) { self.Tune(PresetFrom(changes)); },
           py::arg("changes").none(true));

  // Parts of a step.
  law.def("_ground_thrusts", [](Kp2Controller& self, double dt, const py::dict& state) {
        return self.GroundThrusts(FeedbackFrom(state, true), dt);
      }, py::arg("dt"), py::arg("state"))
      .def("_tilt_reference", [](const Kp2Controller& self, double fraction, double forward, double vertical_speed,
                                 double climb, double aero_z, std::optional<double> sink_limit) {
        const auto [tilt, limit] = self.TiltReferenceFor(fraction, forward, vertical_speed, climb, aero_z, sink_limit);
        return py::make_tuple(tilt, control::NameOf(limit));
      }, py::arg("fraction"), py::arg("forward"), py::arg("vertical_speed"), py::arg("climb"), py::arg("aero_z"),
           py::arg("sink_limit") = py::none())
      .def("_hover_heading_rate", [](const Kp2Controller& self, const py::dict& state, double requested) {
        return self.HoverHeadingRate(FeedbackFrom(state, true), requested);
      }, py::arg("state"), py::arg("requested"))
      .def("_projected_slopes", [](const Kp2Controller& self, const py::dict& state) {
        return self.ProjectedSlopes(FeedbackFrom(state, true));
      }, py::arg("state"))
      .def("_front_tilt_targets", [](Kp2Controller& self, const py::dict& state, double yaw_torque, double tilt_rate,
                                     double dt) {
        return TupleOf(self.MoveNacelles(FeedbackFrom(state, true), yaw_torque, tilt_rate, dt));
      }, py::arg("state"), py::arg("yaw_torque"), py::arg("tilt_rate"), py::arg("dt"))
      .def("_allocate", [](const Kp2Controller& self, const control::ActuatorEffects& cols, const control::Wrench& target,
                           const std::optional<std::array<Pair, models::kControlSurfaceCount>>& trim_windows) {
        Kp2Controller::TravelWindows windows;
        if (trim_windows) {
          for (std::size_t i = 0; i < windows.size(); ++i) windows[i] = {(*trim_windows)[i].first, (*trim_windows)[i].second};
        }
        const auto [actuators, solved] = self.Allocate(cols, target, trim_windows ? &windows : nullptr);
        return py::make_tuple(TupleOf(actuators), solved);
      }, py::arg("cols"), py::arg("target"), py::arg("trim_windows") = py::none());

  py::class_<LawForPython, Kp2Controller, std::shared_ptr<LawForPython>>(module, "Kp2Controller",
                                                                         CollectsCycles<LawForPython>())
      .def(py::init([](const py::object& model, const std::optional<std::array<double, 9>>& inertia, const Json& profile,
                       const Json& rear_motor_schedule, std::shared_ptr<control::Kp2Transition> transition, double heading,
                       int control_ticks) {
             auto numbers =
                 control::Kp2LawProfile::FromRecord(profile, control::RearMotorSchedule::FromRecord(rear_motor_schedule));
             return std::make_shared<LawForPython>(AircraftFrom(model), inertia, std::move(numbers), heading, control_ticks,
                                                   ProjectionOf(model), std::move(transition));
           }),
           py::arg("model"), py::arg("inertia").none(true), py::arg("profile"), py::arg("rear_motor_schedule"),
           py::arg("transition"), py::arg("heading"), py::arg("control_ticks"))
      .def("update", &LawForPython::Fly, py::arg("s"), py::arg("command"), py::arg("dt"));
}
