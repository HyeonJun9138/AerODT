#include "aerodt/solutions/aam/mission/manual_flight.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/communication/python/stand_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
using namespace aerodt::communication::python;
using aerodt::foundation::records::Json;
using mission::CockpitPlan;
using mission::CockpitSample;
using mission::FlightLogEntry;
using mission::FlightReply;
using mission::ManualFlight;
using mission::PilotInput;

namespace {

// ---- an aircraft written in Python ----

// A stand-in for the library, as tests have them. It needs `step` and `close`; what else it has is used.
class PythonAircraft final : public CockpitPhysics {
 public:
  explicit PythonAircraft(py::object aircraft) : aircraft_(std::move(aircraft)) {}

  CockpitOutput Step(const StickInput& stick, int ticks) override {
    const py::object answer = aircraft_.attr("step")(stick.throttle, stick.roll, stick.pitch, stick.on_wing != 0, ticks,
                                                     py::arg("yaw") = stick.yaw);
    const std::vector<double> numbers = Reals(answer);
    std::array<double, 13> output{};
    if (numbers.size() < output.size()) throw py::index_error("a step answers 13 numbers");
    std::copy_n(numbers.begin(), output.size(), output.begin());
    return std::bit_cast<CockpitOutput>(output);
  }
  void Guide(bool enabled, double heading_deg, double down_m, double speed_mps) override {
    if (const py::object guide = Method("guidance")) guide(enabled, heading_deg, down_m, speed_mps);
  }
  [[nodiscard]] bool CanGuide() const override { return Truthy(Method("guidance_writer")); }
  void SetDirectPower(bool enabled) override {
    if (const py::object set = Method("direct_power")) set(enabled);
  }
  void SetOperatingSpeed(double speed_mps) override { aircraft_.attr("operating_speed")(speed_mps); }
  void SetGround(double down_m) override { aircraft_.attr("surface")(down_m); }
  void AddDeck(std::span<const std::array<double, 2>> outline_ne_m, double down_m) override {
    py::list outline;
    for (const auto& point : outline_ne_m) outline.append(py::make_tuple(point[0], point[1]));
    aircraft_.attr("deck")(outline, down_m);
  }
  void SetWind(const std::array<double, 3>& velocity_ned_mps) override { aircraft_.attr("set_wind")(velocity_ned_mps); }
  [[nodiscard]] bool CanChangeWind() const override { return Truthy(Method("live_wind")); }
  [[nodiscard]] std::optional<double> Collective() const override { return Measured<double>("collective"); }
  [[nodiscard]] std::optional<std::array<double, 4>> ControlSurfaces() const override {
    return Measured<std::array<double, 4>>("control_surfaces");
  }
  [[nodiscard]] std::shared_ptr<const std::string> ActuatorObservation() const override {
    const py::object read = Method("actuator_observation");
    const py::object observation = read ? read() : py::none();
    return observation.is_none() ? nullptr : std::make_shared<const std::string>(ToJson(observation).Dump());
  }
  void Close() override { aircraft_.attr("close")(); }

  int Visit(visitproc visit, void* arg) const {
    Py_VISIT(aircraft_.ptr());
    return 0;
  }
  void Release() { aircraft_ = py::none(); }

 private:
  // An empty handle when it has none.
  [[nodiscard]] py::object Method(const char* name) const {
    const py::object found = py::getattr(aircraft_, name, py::none());
    return found.is_none() ? py::object() : found;
  }
  template <typename Value>
  [[nodiscard]] std::optional<Value> Measured(const char* name) const {
    const py::object read = Method(name);
    return read ? read().cast<std::optional<Value>>() : std::nullopt;
  }

  py::object aircraft_;
};

// ---- the flight ----

// What Python gave to a flight and C++ calls while it flies.
struct PythonParts {
  std::shared_ptr<PythonAircraft> aircraft;  // null for the library
  py::object terrain;                        // terrain(longitude, latitude), or None
  py::object log{py::none()};
};

class PythonFlight final : public ManualFlight, public HoldsPython {
 public:
  PythonFlight(const py::handle& plan, const py::handle& origin, std::shared_ptr<CockpitPhysics> aircraft,
               std::shared_ptr<mission::ManualGround> ground, const py::handle& decks, std::shared_ptr<PythonParts> parts)
      : ManualFlight(CockpitPlan::FromRecord(std::make_shared<const Json>(ToJson(plan))), StartPointOf(origin),
                     std::move(aircraft), std::move(ground), ContactDecksOf(decks), TerrainOf(parts)),
        parts_(std::move(parts)) {}

  void WriteTo(std::string run_id, py::object log) {
    parts_->log = std::move(log);
    KeepLog(std::move(run_id), [parts = parts_.get()](const FlightLogEntry& entry) {
      parts->log(entry.event, entry.message, entry.data, py::arg("level") = entry.warning ? "warning" : "info");
    });
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(parts_->terrain.ptr());
    Py_VISIT(parts_->log.ptr());
    return parts_->aircraft ? parts_->aircraft->Visit(visit, arg) : 0;
  }
  void ReleasePython() override {
    KeepLog({}, {});
    parts_->terrain = py::none();
    parts_->log = py::none();
    if (parts_->aircraft) parts_->aircraft->Release();
  }

 private:
  // A model of the terrain may answer something that is no height; then nothing is known of the place.
  [[nodiscard]] static TerrainHeight TerrainOf(const std::shared_ptr<PythonParts>& parts) {
    if (!Truthy(parts->terrain)) return {};
    return [parts = parts.get()](const mission::LonLat& place) -> std::optional<double> {
      const py::object height = parts->terrain(place.longitude_deg, place.latitude_deg);
      if (!PyFloat_Check(height.ptr()) && !PyLong_Check(height.ptr())) return std::nullopt;
      const double height_m = Real(height);
      return std::isfinite(height_m) ? std::optional(height_m) : std::nullopt;
    };
  }

  std::shared_ptr<PythonParts> parts_;
};

[[nodiscard]] std::shared_ptr<PythonFlight> Create(const py::handle& plan, const py::handle& origin, const py::object& runtime,
                                                   std::shared_ptr<mission::ManualGround> ground, const py::handle& decks,
                                                   const py::object& terrain) {
  auto parts = std::make_shared<PythonParts>();
  parts->terrain = terrain;
  std::shared_ptr<CockpitPhysics> aircraft;
  if (py::isinstance<CockpitPhysics>(runtime)) {
    aircraft = runtime.cast<std::shared_ptr<CockpitPhysics>>();
  } else {
    parts->aircraft = std::make_shared<PythonAircraft>(runtime);
    aircraft = parts->aircraft;
  }
  return std::make_shared<PythonFlight>(plan, origin, std::move(aircraft), std::move(ground), decks, std::move(parts));
}

// The stick of a pilot. KeyError without an axis, except that an old page sends no `yaw`.
[[nodiscard]] PilotInput StickOf(const py::handle& command) {
  static const Key kThrottle("throttle"), kRoll("roll"), kPitch("pitch"), kYaw("yaw"), kFlightMode("flight_mode"),
      kDirect("direct_power");
  const auto real = [&command](const Key& name) { return Real(Field(command, name)); };
  const py::object yaw = FieldIf(command, kYaw);
  return {.throttle = real(kThrottle),
          .roll = real(kRoll),
          .pitch = real(kPitch),
          .yaw = yaw ? Real(yaw) : 0.0,
          .flight_mode = std::string(Text(Field(command, kFlightMode))),
          .direct_power = Truthy(FieldIf(command, kDirect))};
}

[[nodiscard]] py::dict FromStick(const std::optional<PilotInput>& pilot) {
  py::dict command;
  if (!pilot) return command;
  command["throttle"] = pilot->throttle;
  command["roll"] = pilot->roll;
  command["pitch"] = pilot->pitch;
  command["yaw"] = pilot->yaw;
  command["flight_mode"] = pilot->flight_mode;
  if (pilot->direct_power) command["direct_power"] = true;
  return command;
}

[[nodiscard]] py::dict FromReply(const FlightReply& reply) {
  py::dict answer;
  answer["accepted"] = reply.accepted;
  answer["message"] = reply.message;
  answer["sample"] = reply.sample;
  return answer;
}

[[nodiscard]] std::shared_ptr<CockpitSample> Continue(PythonFlight& flight, const py::handle& plan, const py::handle& advice) {
  const bool advised = Truthy(advice);
  const mission::StandAdvice told = StandAdviceOf(advice);
  return flight.ContinuePlan(CockpitPlan::FromRecord(std::make_shared<const Json>(ToJson(plan))), advised ? &told : nullptr);
}

// ---- the sample ----

[[nodiscard]] py::object FromPlace(const mission::Geodetic& place) {
  py::dict position;
  position["longitude"] = place.longitude_deg;
  position["latitude"] = place.latitude_deg;
  position["altitude_m"] = place.altitude_m;
  return position;
}

// An int or a float, as it was written, or None.
[[nodiscard]] py::object FromNumber(const std::optional<mission::Number>& value) {
  return value ? FromJson(Json(*value)) : py::none();
}

[[nodiscard]] py::object FromText(const std::string& text) { return FromJson(Json::Parse(text)); }

[[nodiscard]] py::object FromGround(const std::shared_ptr<const mission::GroundState>& ground) {
  if (!ground) return py::none();
  return SharedFace(ground, [&ground] { return FromText(ground->Text()); });
}

// Python reads a sample like a dict. Its text is `sample.text()`, not json.dumps(sample).
void BindSample(const py::module_& module) {
  using Sample = CockpitSample;
  RecordClass<Sample> face(module, "CockpitSample");
  const auto seen_if = [&face](const char* name, std::function<bool(const Sample&)> has,
                               std::function<py::object(const Sample&)> get) {
    const auto refuse = [name] { throw py::type_error(std::string(name) + " follows from the flight"); };
    face.Custom(
        name, std::move(has), std::move(get), [refuse](Sample&, const py::object&) { refuse(); },
        [refuse](Sample&) { refuse(); });
  };
  const auto seen = [&seen_if](const char* name, auto get) {
    seen_if(
        name, [](const Sample&) { return true; },
        [get](const Sample& sample) -> py::object {
          if constexpr (std::is_same_v<decltype(get(sample)), py::object>) {
            return get(sample);
          } else {
            return py::cast(get(sample));
          }
        });
  };
  face.Field("time_s", &Sample::time_s);
  seen_if("wind_ned_mps", [](const Sample& sample) { return sample.wind_ned_mps.has_value(); },
          [](const Sample& sample) { return py::tuple(py::cast(*sample.wind_ned_mps)); });
  seen("position", [](const Sample& sample) { return FromPlace(sample.motion.position); });
  seen("heading_deg", [](const Sample& sample) { return sample.motion.heading_deg; });
  seen("pitch_deg", [](const Sample& sample) { return sample.pitch_deg; });
  seen("roll_deg", [](const Sample& sample) { return sample.roll_deg; });
  seen("tilt_deg", [](const Sample& sample) { return sample.motion.tilt_deg; });
  seen("rotor_radps", [](const Sample& sample) { return sample.rotor_radps; });
  seen("speed_mps", [](const Sample& sample) { return sample.motion.speed_mps; });
  seen("velocity_ned_mps", [](const Sample& sample) { return sample.motion.velocity_ned_mps; });
  seen("battery_pct", [](const Sample& sample) { return FromNumber(sample.battery_pct); });
  seen("stage", [](const Sample& sample) { return aerodt::models::NameOf(sample.stage); });
  seen("mode", [](const Sample& sample) { return aerodt::models::NameOf(sample.motion.mode); });
  seen("airborne", [](const Sample& sample) { return sample.motion.airborne; });
  seen("passengers", [](const Sample& sample) { return FromNumber(sample.passengers); });
  seen("capacity", [](const Sample& sample) { return FromNumber(sample.capacity); });
  seen("remaining_s", [](const Sample&) { return 0; });
  seen("done", [](const Sample&) { return false; });
  seen("manual", [](const Sample&) { return true; });
  seen("energy_estimated", [](const Sample&) { return true; });
  seen("stage_label", [](const Sample& sample) { return sample.stage_label; });
  seen("autopilot", [](const Sample& sample) { return FromText(TextOf(sample.autopilot)); });
  seen("hold", [](const Sample& sample) { return FromText(TextOf(sample.hold)); });
  seen_if(
      "actuator_observation", [](const Sample& sample) { return sample.actuator_observation != nullptr; },
      [](const Sample& sample) { return FromActuatorText(sample.actuator_observation); });
  seen("throttle", [](const Sample& sample) { return sample.throttle; });
  seen_if(
      "control_surface_deg", [](const Sample& sample) { return sample.control_surface_deg.has_value(); },
      [](const Sample& sample) { return py::tuple(py::cast(*sample.control_surface_deg)); });
  seen("ground_handling", [](const Sample& sample) { return FromGround(sample.ground); });
  face.Type().def("text", &Sample::Text, "The sample as JSON, for the socket.");
}

}  // namespace

// Everything runs under the lock of Python, a step of the aircraft library too: see bindings/manual_runtime.cpp.
AERODT_PYTHON_BINDING(manual_flight, "manual_hold", "manual_autopilot", "manual_runtime", "manual_ground") {
  BindSample(module);
  py::class_<PythonFlight, std::shared_ptr<PythonFlight>>(module, "ManualFlight", CollectsCycles<PythonFlight>())
      .def(py::init(&Create), py::arg("plan"), py::arg("origin"), py::arg("runtime"), py::arg("ground"),
           py::arg("decks") = py::tuple(), py::arg("elevation") = py::none())
      .def("keep_log", &PythonFlight::WriteTo, py::arg("run_id"), py::arg("log"),
           "log(event, message, data, level=...) for every line of the run, `data` being JSON text or empty.")
      .def("initialize_grounded", &PythonFlight::InitializeGrounded)
      .def(
          "step",
          [](PythonFlight& flight, const py::handle& command, int steps) {
            return flight.Step(flight.Ground().Locked() ? PilotInput{} : StickOf(command), steps);
          },
          py::arg("command"), py::arg("steps"))
      .def("advance_ground", &PythonFlight::AdvanceGround, py::arg("seconds"))
      .def("change_wind", &PythonFlight::ChangeWind, py::arg("north_mps"), py::arg("east_mps"), py::arg("profile"))
      .def(
          "autopilot_request",
          [](PythonFlight& flight, const Json& enabled) { return FromReply(flight.RequestAutopilot(enabled)); },
          py::arg("enabled"))
      .def(
          "hold_request", [](PythonFlight& flight, const Json& mode) { return FromReply(flight.RequestHold(mode)); },
          py::arg("mode"))
      .def(
          "ground_request",
          [](PythonFlight& flight, const Json& action, const Json& request_id) {
            return FromReply(flight.RequestGround(action, request_id));
          },
          py::arg("action"), py::arg("request_id"))
      .def("continue_plan", &Continue, py::arg("plan"), py::arg("advice") = py::none())
      .def_property_readonly("observation", &PythonFlight::Observation)
      .def_property_readonly("command", [](const PythonFlight& flight) { return FromStick(flight.Command()); })
      .def_property_readonly("battery", [](const PythonFlight& flight) { return FromNumber(flight.Battery()); })
      .def_property_readonly("low", &PythonFlight::LowBattery)
      .def_property_readonly("autopilot", &PythonFlight::Autopilot, py::return_value_policy::reference_internal)
      .def_property_readonly("hold", &PythonFlight::Hold, py::return_value_policy::reference_internal);
}
