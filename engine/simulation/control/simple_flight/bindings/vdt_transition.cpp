#include "aerodt/engine/control/vdt_transition.hpp"

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace control = aerodt::engine::control;
using aerodt::communication::python::Field;
using aerodt::communication::python::Items;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::communication::python::Truthy;
using aerodt::foundation::records::Json;
using control::Kp2Transition;
using control::NacellePair;
using control::NacelleValues;
using control::TransitionState;

namespace {

using Pair = std::pair<double, double>;

[[nodiscard]] NacelleValues ValuesOf(const Pair& pair) { return {pair.first, pair.second}; }
[[nodiscard]] py::tuple TupleOf(const NacelleValues& values) { return py::make_tuple(values.left, values.right); }
[[nodiscard]] py::list ListOf(const std::vector<NacelleValues>& values) {
  py::list all(values.size());
  for (std::size_t i = 0; i < values.size(); ++i) all[i] = TupleOf(values[i]);
  return all;
}

// What the flight controller's feedback says of the motion. It holds much more than a scenario looks at.
[[nodiscard]] TransitionState StateOf(const py::handle& feedback) {
  static const Key kGrounded("grounded"), kTilt("tilt_deg"), kForward("forward"), kVelocity("velocity"), kPosition("position");
  static const Key kHeight("height"), kAngles("angles"), kRates("rates");
  const py::object velocities = Field(feedback, kVelocity), places = Field(feedback, kPosition);
  const py::object angles = Field(feedback, kAngles), rates = Field(feedback, kRates);
  const Items velocity(velocities), position(places), angle(angles), rate(rates);
  if (velocity.Size() < 3 || position.Size() < 2 || angle.Size() < 3 || rate.Size() < 3) {
    throw std::invalid_argument("not enough values to unpack");
  }
  return {.grounded = Truthy(Field(feedback, kGrounded)),
          .tilt_deg = Real(Field(feedback, kTilt)),
          .forward_mps = Real(Field(feedback, kForward)),
          .north_mps = Real(velocity[0]),
          .east_mps = Real(velocity[1]),
          .climb_mps = Real(velocity[2]),
          .north_m = Real(position[0]),
          .east_m = Real(position[1]),
          .height_m = Real(Field(feedback, kHeight)),
          .roll_rad = Real(angle[0]),
          .pitch_rad = Real(angle[1]),
          .yaw_rad = Real(angle[2]),
          .yaw_rate_radps = Real(rate[2])};
}

// A name out of a message, where anything may stand.
template <typename Value>
[[nodiscard]] std::optional<Value> Meant(const py::object& given, std::optional<Value> (*named)(std::string_view)) {
  if (py::isinstance<py::str>(given)) return named(given.cast<std::string>());
  py::hash(given);  // TypeError for a list or a dict
  return std::nullopt;
}

// None while no scenario runs.
template <typename Value>
[[nodiscard]] py::object While(bool active, const Value& value) {
  return active ? py::cast(value) : py::object(py::none());
}

[[nodiscard]] py::dict SelectedOf(const Kp2Transition& self) {
  py::dict selected;
  for (const auto direction : {control::TransitionDirection::kForward, control::TransitionDirection::kReverse}) {
    selected[py::cast(control::NameOf(direction))] = control::NameOf(self.Selected(direction));
  }
  return selected;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_transition) {
  module.def("smooth_progress", &control::SmoothProgress, py::arg("value"));

  py::class_<NacellePair>(module, "NacellePair", R"(Left/right motion over one control interval, in degrees from vertical.

Plan from measured angles. The allocator uses the endpoint. Both plants apply
the individual intermediate commands at their own fixed physics frequency.)")
      .def(py::init<double, int>(), py::arg("acceleration"), py::arg("ticks"))
      .def("plan", [](NacellePair& self, const Pair& measured, const Pair& target, double rate_limit, double duration) {
        return TupleOf(self.Plan(ValuesOf(measured), ValuesOf(target), rate_limit, duration));
      }, py::arg("measured"), py::arg("target"), py::arg("rate_limit"), py::arg("duration"))
      .def_property_readonly("acceleration", &NacellePair::AccelerationDegS2)
      .def_property_readonly("target", [](const NacellePair& self) { return TupleOf(self.TargetDeg()); })
      .def_property_readonly("angles", [](const NacellePair& self) { return ListOf(self.AnglesDeg()); })
      .def_property_readonly("rates", [](const NacellePair& self) { return ListOf(self.RatesDegS()); });

  using Guidance = Kp2Transition::Guidance;
  // A member of the guidance as an attribute of the transition itself.
  const auto read = [](auto Guidance::* member) {
    return [member](const Kp2Transition& self) { return self.guidance.*member; };
  };
  const auto write = []<typename Value>(Value Guidance::* member) {
    return [member](Kp2Transition& self, Value value) { self.guidance.*member = value; };
  };
  py::class_<Kp2Transition, std::shared_ptr<Kp2Transition>>(module, "Kp2Transition")
      .def(py::init([](const Json& tuning) {
        return std::make_shared<Kp2Transition>(control::TransitionTuning::FromRecord(tuning));
      }), py::arg("tuning"))
      .def_property("route_height", read(&Guidance::route_height_m), write(&Guidance::route_height_m))
      .def_property("follow_route_height", read(&Guidance::follow_route_height), write(&Guidance::follow_route_height))
      .def_property("forward_rate_limit_deg_s", read(&Guidance::forward_rate_limit_deg_s),
                    write(&Guidance::forward_rate_limit_deg_s))
      .def_property("pilot_vertical", read(&Guidance::pilot_vertical), write(&Guidance::pilot_vertical))
      .def_property("pilot_lateral", read(&Guidance::pilot_lateral), write(&Guidance::pilot_lateral))
      .def_property("pilot_forward", read(&Guidance::pilot_forward), write(&Guidance::pilot_forward))
      .def_property("height_bounds", [](const Kp2Transition& self) {
        return Pair(self.guidance.lowest_height_m, self.guidance.highest_height_m);
      }, [](Kp2Transition& self, const Pair& bounds) {
        std::tie(self.guidance.lowest_height_m, self.guidance.highest_height_m) = bounds;
      })
      .def_property("handling", [](const Kp2Transition& self) { return control::NameOf(self.guidance.handling); },
                    [](Kp2Transition& self, const std::string& name) {
        const auto handling = control::FlightHandlingNamed(name);
        if (!handling) throw py::key_error(name);
        self.guidance.handling = *handling;
      })
      .def_property("height_goal", &Kp2Transition::HeightGoalM, &Kp2Transition::SetHeightGoalM)
      .def_property_readonly("selected", &SelectedOf)
      .def_property_readonly("mode", [](const Kp2Transition& self) {
        return While(self.Active(), control::NameOf(self.Method()));
      })
      .def_property_readonly("cruise", &Kp2Transition::Cruise)
      .def_property_readonly("direction", [](const Kp2Transition& self) { return control::NameOf(self.Direction()); })
      .def_property_readonly("handover_left_s", &Kp2Transition::HandoverLeftS)
      .def_property_readonly("intermediate", &Kp2Transition::Intermediate)
      .def_property_readonly("stage_speed", &Kp2Transition::StageSpeedMps)
      .def_property_readonly("vertical_overridden", &Kp2Transition::VerticalOverridden)
      .def_property_readonly("response_factor", &Kp2Transition::ResponseFactor)
      .def_property_readonly("deceleration", [](const Kp2Transition& self) { return self.DecelerationMps2(); })
      .def("deceleration_for", [](const Kp2Transition& self, const std::optional<std::string>& mode) {
        const auto method = mode ? control::TransitionMethodNamed(*mode) : std::nullopt;
        return self.DecelerationMps2(method.value_or(control::TransitionMethod::kAuto));
      }, py::arg("mode"))
      .def("select", [](Kp2Transition& self, const py::object& direction, const py::object& mode) {
        const auto towards = Meant(direction, &control::TransitionDirectionNamed);
        const auto method = towards ? Meant(mode, &control::TransitionMethodNamed) : std::nullopt;
        if (!method) throw std::invalid_argument("출발 또는 복귀 틸트 시나리오를 확인하세요.");
        self.Select(*towards, *method);
      }, py::arg("direction"), py::arg("mode"))
      .def("update", [](Kp2Transition& self, const py::dict& state, bool cruise, std::optional<double> manual,
                        const std::tuple<double, double, double>& speeds, double dt) {
        const auto [start, full_tilt, cruise_speed] = speeds;
        self.Update(StateOf(state), cruise, manual, {start, full_tilt, cruise_speed}, dt);
      }, py::arg("state"), py::arg("cruise"), py::arg("manual").none(true), py::arg("speeds"), py::arg("dt"))
      .def("vertical_goal", [](Kp2Transition& self, const py::dict& state, double climb) {
        return self.VerticalGoal(StateOf(state), climb);
      }, py::arg("state"), py::arg("climb"))
      .def("tilt_target", [](const Kp2Transition& self, const py::dict& state, double target, double fraction) {
        return self.TiltTarget(StateOf(state), target, fraction);
      }, py::arg("state"), py::arg("target"), py::arg("fraction"))
      .def("shape_attitude", [](Kp2Transition& self, double pitch, double bank, double rotor_pitch, const py::dict& state,
                                double climb, bool pilot_turn, double dt) {
        const auto reference = self.ShapeAttitude({pitch, bank}, rotor_pitch, StateOf(state), climb, pilot_turn, dt);
        return Pair(reference.pitch_rad, reference.bank_rad);
      }, py::arg("pitch"), py::arg("bank"), py::arg("rotor_pitch"), py::arg("state"), py::arg("climb"), py::arg("pilot_turn"),
           py::arg("dt"))
      .def("handover_attitude", [](const Kp2Transition& self, double pitch, double bank) {
        const auto reference = self.HandoverAttitude({pitch, bank});
        return Pair(reference.pitch_rad, reference.bank_rad);
      }, py::arg("pitch"), py::arg("bank"),
           "Start the new references at the attitude actually flown, including a mid-tilt reversal.")
      .def("snapshot", [](const Kp2Transition& self) {
        aerodt::communication::python::DictWriter report;
        self.Snapshot().WriteTo(report);
        return report.Record();
      });
}
