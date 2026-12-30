// The command of a pilot, and what is known of an aircraft: `aircraft.telemetry` reads and writes like a dict.
#include "aerodt/engine/contracts/pilot_vehicle.hpp"

#include <array>
#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include <pybind11/operators.h>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace contracts = aerodt::engine::contracts;
using contracts::GuidanceStatus;
using contracts::PilotGuidanceGoal;
using contracts::PilotVehicleCommand;
using contracts::Telemetry;

namespace {

using namespace aerodt::communication::python;

// `float(value)`. When it is no number, what was read before is checked first, so that the message names the first fault.
double NumberFrom(const py::object& value, const std::function<void()>& check_before) {
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (!number) {
    py::error_already_set problem;
    check_before();
    throw problem;
  }
  return PyFloat_AS_DOUBLE(number.ptr());
}

PilotGuidanceGoal GoalFrom(const py::object& heading, const py::object& down, const py::object& speed) {
  std::array<double, 3> numbers{};
  std::size_t at = 0;
  for (const py::object* const value : {&heading, &down, &speed}) {
    numbers[at] = NumberFrom(*value, [&] { static_cast<void>(PilotGuidanceGoal::Of(numbers[0], numbers[1], numbers[2])); });
    ++at;
  }
  return PilotGuidanceGoal::Of(numbers[0], numbers[1], numbers[2]);
}

std::string TextFrom(const py::object& value) { return Truthy(value) ? std::string(Text(py::str(value))) : std::string(); }

PilotVehicleCommand CommandFrom(const py::object& command_id, const py::object& pilot_id, const py::object& vehicle_id,
                                const py::object& source, const py::object& sequence, const py::object& issued_at_s,
                                const py::object& expires_at_s, const py::object& throttle, const py::object& roll,
                                const py::object& pitch, const py::object& yaw, const py::object& flight_mode,
                                std::optional<std::string> flight_id, const std::optional<PilotGuidanceGoal>& guidance,
                                const py::object& schema_version, bool direct_power) {
  PilotVehicleCommand command;
  command.schema_version = schema_version.equal(py::int_(PilotVehicleCommand::kSchemaVersion)) ? command.kSchemaVersion : 0;
  command.command_id = TextFrom(command_id);
  command.pilot_id = TextFrom(pilot_id);
  command.vehicle_id = TextFrom(vehicle_id);
  command.source = std::string(Text(py::str(source)));
  command.flight_mode = std::string(Text(py::str(flight_mode)));
  // Only a whole number counts the commands: not True and not 2.0.
  command.sequence = PyLong_CheckExact(sequence.ptr()) ? sequence.cast<std::int64_t>() : 0;
  command.flight_id = std::move(flight_id);
  command.guidance = guidance;
  command.direct_power = direct_power;
  const auto check = [&] { command.Validate(); };
  command.issued_at_s = command.expires_at_s = NumberFrom(issued_at_s, check);
  using Number = std::pair<const py::object*, double PilotVehicleCommand::*>;
  for (const auto& [value, member] : {Number{&expires_at_s, &PilotVehicleCommand::expires_at_s},
                                      Number{&throttle, &PilotVehicleCommand::throttle},
                                      Number{&roll, &PilotVehicleCommand::roll},
                                      Number{&pitch, &PilotVehicleCommand::pitch},
                                      Number{&yaw, &PilotVehicleCommand::yaw}}) {
    command.*member = NumberFrom(*value, check);
  }
  command.Validate();
  return command;
}

py::dict CopyOf(const py::object& mapping) {
  return py::reinterpret_borrow<py::object>(reinterpret_cast<PyObject*>(&PyDict_Type))(mapping);
}

PilotVehicleCommand CommandOf(const py::object& payload) {
  py::dict fields = CopyOf(payload);
  for (const auto& [name, expected] : {std::pair{"message_type", "pilot_vehicle_command"},
                                       std::pair{"direction", "pilot_to_runtime"}}) {
    if (!fields.attr("pop")(name, expected).equal(py::str(expected))) {
      throw std::invalid_argument(std::string("expected ") + name + " " + expected);
    }
  }
  if (fields.contains("guidance") && !fields["guidance"].is_none() && !py::isinstance<PilotGuidanceGoal>(fields["guidance"])) {
    fields["guidance"] = py::type::of<PilotGuidanceGoal>()(**CopyOf(fields["guidance"]));
  }
  return py::type::of<PilotVehicleCommand>()(**fields).cast<PilotVehicleCommand>();
}

// ---- what is known of an aircraft: every member by its name, in the order of a sample

template <typename Names>
void OfTelemetry(Names&& names) {
  names("latitude_deg", &Telemetry::latitude_deg);
  names("longitude_deg", &Telemetry::longitude_deg);
  names("altitude_m", &Telemetry::altitude_m);
  names("heading_deg", &Telemetry::heading_deg);
  names("pitch_deg", &Telemetry::pitch_deg);
  names("roll_deg", &Telemetry::roll_deg);
  names("tilt_deg", &Telemetry::tilt_deg);
  names("climb_mps", &Telemetry::climb_mps);
  names("ground_speed_mps", &Telemetry::ground_speed_mps);
  names("velocity_ned_mps", &Telemetry::velocity_ned_mps);
  names("route_target_index", &Telemetry::route_target_index);
  names("control_surface_deg", &Telemetry::control_surface_deg);
  names("actuator_observation", &Telemetry::actuator_observation);
  names("rotor_radps", &Telemetry::rotor_radps);
  names("speed_mps", &Telemetry::speed_mps);
  names("grounded", &Telemetry::grounded);
  names("north_mps", &Telemetry::north_mps);
  names("east_mps", &Telemetry::east_mps);
  names("segment_index", &Telemetry::segment_index);
  names("phase_index", &Telemetry::phase_index);
  names("phase_elapsed", &Telemetry::phase_elapsed);
  names("done", &Telemetry::done);
  names("physics_time_s", &Telemetry::physics_time_s);
  names("guidance", &Telemetry::guidance);
}

using ActuatorText = std::shared_ptr<const std::string>;

template <typename Value>
[[nodiscard]] py::object Told(const Value& value) {
  return value ? py::cast(*value) : py::none();
}
template <std::size_t kCount>
[[nodiscard]] py::object Told(const std::optional<std::array<double, kCount>>& numbers) {
  if (!numbers) return py::none();
  py::tuple told(kCount);
  for (std::size_t at = 0; at < kCount; ++at) told[at] = (*numbers)[at];
  return std::move(told);
}
[[nodiscard]] py::object Told(const std::shared_ptr<GuidanceStatus>& guidance) { return py::cast(guidance); }
[[nodiscard]] py::object Told(const ActuatorText& text) {
  return SharedFace(text, [&] { return FromActuatorText(text); });
}

template <typename Value>
void Take(const char* name, Value& member, const py::object& given) {
  if (given.is_none()) {
    member.reset();
  } else {
    member = detail::MemberFrom<Value>(name, given);
  }
}
void Take(const char*, ActuatorText& member, const py::object& given) { member = ActuatorTextOf(given); }

struct TelemetryFace {
  RecordClass<Telemetry>& face;

  template <typename Value>
  void operator()(const char* name, Value Telemetry::* member) const {
    std::function<void(Telemetry&, const py::dict&)> deepen;
    if constexpr (std::is_same_v<Value, std::shared_ptr<GuidanceStatus>>) {
      deepen = [member](Telemetry& copy, const py::dict&) {
        if (copy.*member) copy.*member = std::make_shared<GuidanceStatus>(*(copy.*member));
      };
    }
    face.Custom(name, [member](const Telemetry& telemetry) { return telemetry.whole || telemetry.*member; },
                [member](const Telemetry& telemetry) { return Told(telemetry.*member); },
                [name, member](Telemetry& telemetry, const py::object& given) { Take(name, telemetry.*member, given); },
                [member](Telemetry& telemetry) {  // not every name is there any more: those without a value go with it
                  (telemetry.*member).reset();
                  telemetry.whole = false;
                },
                std::move(deepen));
  }
};

}  // namespace

AERODT_PYTHON_BINDING(pilot_vehicle) {
  py::class_<PilotGuidanceGoal>(module, "PilotGuidanceGoal")
      .def(py::init(&GoalFrom), py::arg("heading_deg"), py::arg("down_m"), py::arg("speed_mps"))
      .def_readonly("heading_deg", &PilotGuidanceGoal::heading_deg)
      .def_readonly("down_m", &PilotGuidanceGoal::down_m)
      .def_readonly("speed_mps", &PilotGuidanceGoal::speed_mps)
      .def("as_dict", &PilotGuidanceGoal::ToRecord)
      .def_static("from_dict", [](const py::object& payload) { return py::type::of<PilotGuidanceGoal>()(**CopyOf(payload)); },
                  py::arg("payload"))
      .def(py::self == py::self);

  py::class_<PilotVehicleCommand>(module, "PilotVehicleCommand")
      .def(py::init(&CommandFrom), py::arg("command_id"), py::arg("pilot_id"), py::arg("vehicle_id"), py::arg("source"),
           py::arg("sequence"), py::arg("issued_at_s"), py::arg("expires_at_s"), py::arg("throttle"), py::arg("roll"),
           py::arg("pitch"), py::arg("yaw"), py::arg("flight_mode"), py::arg("flight_id") = py::none(),
           py::arg("guidance") = py::none(), py::arg("schema_version") = PilotVehicleCommand::kSchemaVersion,
           py::arg("direct_power") = false)
      .def_readonly("command_id", &PilotVehicleCommand::command_id)
      .def_readonly("pilot_id", &PilotVehicleCommand::pilot_id)
      .def_readonly("vehicle_id", &PilotVehicleCommand::vehicle_id)
      .def_readonly("source", &PilotVehicleCommand::source)
      .def_readonly("sequence", &PilotVehicleCommand::sequence)
      .def_readonly("issued_at_s", &PilotVehicleCommand::issued_at_s)
      .def_readonly("expires_at_s", &PilotVehicleCommand::expires_at_s)
      .def_readonly("throttle", &PilotVehicleCommand::throttle)
      .def_readonly("roll", &PilotVehicleCommand::roll)
      .def_readonly("pitch", &PilotVehicleCommand::pitch)
      .def_readonly("yaw", &PilotVehicleCommand::yaw)
      .def_readonly("flight_mode", &PilotVehicleCommand::flight_mode)
      .def_readonly("direct_power", &PilotVehicleCommand::direct_power)
      .def_readonly("flight_id", &PilotVehicleCommand::flight_id)
      .def_readonly("guidance", &PilotVehicleCommand::guidance)
      .def_readonly("schema_version", &PilotVehicleCommand::schema_version)
      .def("as_dict", &PilotVehicleCommand::ToRecord)
      .def_static("from_dict", &CommandOf, py::arg("payload"))
      .def(py::self == py::self);

  RecordClass<GuidanceStatus>(module, "GuidanceStatus")
      .Field("available", &GuidanceStatus::available)
      .Field("reason", &GuidanceStatus::reason)
      .Nullable("waypoint_index", &GuidanceStatus::waypoint_index)
      .Nullable("landing_yaw_mutable", &GuidanceStatus::landing_yaw_mutable);

  RecordClass<Telemetry> face(module, "Telemetry");
  OfTelemetry(TelemetryFace{face});

  // The answer of a pilot as the engine receives it, for the test.
  module.def("copy_sample", [](const py::object& answer) { return FromSample(SampleOf(answer)); }, py::arg("answer"));
  module.def("telemetry_of_sample", [](const py::object& answer) { return std::make_shared<Telemetry>(SampleOf(answer)); },
             py::arg("answer"));
}
