#include "aerodt/communication/python/python_aircraft.hpp"

#include <functional>
#include <limits>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace py = pybind11;

namespace aerodt::communication::python {
namespace {

using engine::contracts::AircraftReport;
using engine::contracts::AircraftState;
using engine::contracts::AircraftWind;
using engine::contracts::CameraDroneRuntime;
using engine::contracts::FlightLog;
using engine::contracts::CameraImuSample;
using engine::contracts::StickCommand;
using engine::contracts::StickRuntime;
using engine::contracts::StickState;
using engine::contracts::VelocityCommand;
using engine::contracts::VelocityRuntime;
using engine::contracts::VelocityState;
using engine::contracts::WindVelocity;
using foundation::records::RecordWriter;

class PythonReport final : public AircraftReport {
 public:
  explicit PythonReport(py::dict report) : report_(std::move(report)) {}

  void WriteTo(RecordWriter& record) const override {
    const py::gil_scoped_acquire lock;
    const auto report = py::reinterpret_borrow<py::dict>(report_.Get());
    if (auto* const dictionary = dynamic_cast<DictWriter*>(&record)) {
      dictionary->Update(report);
      return;
    }
    for (const auto& [name, value] : report) record.Set(Text(name), ToJson(value));
  }

 private:
  HeldObject report_;
};

// Reads the members of a report and remembers the first one that is not there.
class ReportReader {
 public:
  explicit ReportReader(const py::dict& report) : report_(report) {}

  [[nodiscard]] py::handle Find(const Key& name) const {
    PyObject* const value = PyDict_GetItemWithError(report_.ptr(), name.ptr());
    if (value == nullptr && PyErr_Occurred()) throw py::error_already_set();
    return value;
  }
  [[nodiscard]] py::handle Need(const Key& name) {
    const py::handle value = Find(name);
    if (!value && !missing_) missing_ = py::handle(name.ptr());
    return value;
  }
  [[nodiscard]] double Number(const Key& name) {
    const py::handle value = Need(name);
    return value ? Real(value) : std::numeric_limits<double>::quiet_NaN();
  }
  [[nodiscard]] bool Flag(const Key& name) { return Truthy(Need(name)); }

  // KeyError for the first member that was missing.
  void RequireAll() const {
    if (!missing_) return;
    PyErr_SetObject(PyExc_KeyError, missing_.ptr());
    throw py::error_already_set();
  }

 private:
  const py::dict& report_;
  py::handle missing_;
};

void ReadPlace(ReportReader& reader, AircraftState& state) {
  static const Key kTime("time_s"), kGrounded("grounded"), kNorth("north_m"), kEast("east_m"), kAltitude("altitude_m");
  static const Key kHeading("heading_deg"), kNorthSpeed("north_mps"), kEastSpeed("east_mps"), kClimb("climb_mps");
  state.time_s = reader.Number(kTime);
  state.grounded = reader.Flag(kGrounded);
  state.north_m = reader.Number(kNorth);
  state.east_m = reader.Number(kEast);
  state.altitude_m = reader.Number(kAltitude);
  state.heading_deg = reader.Number(kHeading);
  state.north_mps = reader.Number(kNorthSpeed);
  state.east_mps = reader.Number(kEastSpeed);
  state.climb_mps = reader.Number(kClimb);
}

// Three angles of a dictionary, or nothing when one of them is missing.
template <typename Surfaces>
std::optional<Surfaces> SurfacesFrom(py::handle angles, const Key& first, const Key& second, const Key& third) {
  if (!Truthy(angles)) return std::nullopt;
  const py::object a = FieldIf(angles, first), b = FieldIf(angles, second), c = FieldIf(angles, third);
  if (!a || !b || !c) return std::nullopt;
  return Surfaces{Real(a), Real(b), Real(c)};
}

VelocityState ReadVelocityState(ReportReader& reader, const py::dict& report) {
  static const Key kBattery("battery_pct"), kRotors("rotors_rpm"), kRegime("flight_regime"), kSurfaces("surfaces_deg");
  static const Key kLeft("WingL"), kRight("WingR"), kElevator("Elevator");
  VelocityState state;
  ReadPlace(reader, state);
  if (const py::handle battery = reader.Find(kBattery)) {
    state.battery_pct = Real(battery);
  } else if (const py::handle rotors = reader.Need(kRotors)) {
    const Items speeds(rotors);
    for (std::size_t i = 0; i < speeds.Size() && !state.rotors_turning; ++i) state.rotors_turning = Truthy(speeds[i]);
  }
  if (const py::handle regime = reader.Find(kRegime)) state.hovering = PyUnicode_Check(regime.ptr()) && Text(regime) == "hover";
  state.surfaces = SurfacesFrom<engine::contracts::WingTailSurfaces>(reader.Find(kSurfaces), kLeft, kRight, kElevator);
  state.report = std::make_shared<PythonReport>(report);
  return state;
}

StickState ReadStickState(ReportReader& reader, const py::dict& report) {
  static const Key kPitch("pitch_deg"), kRoll("roll_deg"), kAirspeed("airspeed_mps"), kGroundSpeed("ground_speed_mps");
  static const Key kAlong("along_runway_m"), kCross("cross_runway_m"), kBattery("battery_pct"), kOnRunway("on_runway");
  static const Key kStalled("stalled"), kPhase("flight_phase"), kLoads("runway_loads");
  static const Key kAileron("aileron_deg"), kElevator("elevator_deg"), kRudder("rudder_deg");
  StickState state;
  ReadPlace(reader, state);
  state.pitch_deg = reader.Number(kPitch);
  state.roll_deg = reader.Number(kRoll);
  state.airspeed_mps = reader.Number(kAirspeed);
  state.ground_speed_mps = reader.Number(kGroundSpeed);
  state.along_runway_m = reader.Number(kAlong);
  state.cross_runway_m = reader.Number(kCross);
  state.battery_pct = reader.Number(kBattery);
  state.on_runway = reader.Flag(kOnRunway);
  state.stalled = reader.Flag(kStalled);
  const py::handle phase = reader.Need(kPhase);
  state.parked = phase && PyUnicode_Check(phase.ptr()) && Text(phase) == "parked";
  state.surfaces = SurfacesFrom<engine::contracts::RunwaySurfaces>(reader.Find(kLoads), kAileron, kElevator, kRudder);
  state.report = std::make_shared<PythonReport>(report);
  return state;
}

py::dict ReportFrom(const py::object& answer) {
  if (!PyDict_Check(answer.ptr())) throw py::type_error("an aircraft reports a dict");
  return py::reinterpret_borrow<py::dict>(answer);
}

// The part that a flight asks of either kind of aircraft. Every question goes to the object as it is now: a flight model may
// win or lose its wind while it flies.
template <typename Seat>
class PythonAircraft : public Seat {
 public:
  explicit PythonAircraft(py::object runtime) : runtime_(std::move(runtime)) {}

  [[nodiscard]] std::optional<AircraftWind> Wind() const override {
    const py::gil_scoped_acquire lock;
    const py::object ned = AttributeIf("wind_ned_mps");
    if (!ned) return std::nullopt;
    AircraftWind wind;
    wind.ned_mps = VelocityOf(ned);
    if (const py::object local = AttributeIf("local_wind_ned_mps")) wind.local_ned_mps = VelocityOf(local);
    if (const py::object profile = AttributeIf("wind_profile")) wind.profile = profile.cast<std::string>();
    return wind;
  }
  [[nodiscard]] bool HasLiveWind() const override {
    const py::gil_scoped_acquire lock;
    return Truthy(AttributeIf("live_wind"));
  }
  void SetWind(const WindVelocity& ned_mps) override {
    const py::gil_scoped_acquire lock;
    Runtime().attr("set_wind")(py::make_tuple(ned_mps[0], ned_mps[1], ned_mps[2]));
  }
  void ChangeWind(const WindVelocity& ned_mps, const std::string& profile) override {
    const py::gil_scoped_acquire lock;
    Runtime().attr("change_wind")(py::make_tuple(ned_mps[0], ned_mps[1], ned_mps[2]), profile);
  }
  void Close() override {
    const py::gil_scoped_acquire lock;
    Runtime().attr("close")();
  }

 protected:
  [[nodiscard]] const py::object& Runtime() const { return runtime_.Get(); }

 private:
  // An attribute, empty when the object has none.
  [[nodiscard]] py::object AttributeIf(const char* name) const {
    PyObject* const value = PyObject_GetAttrString(Runtime().ptr(), name);
    if (value == nullptr) {
      if (!PyErr_ExceptionMatches(PyExc_AttributeError)) throw py::error_already_set();
      PyErr_Clear();
    }
    return py::reinterpret_steal<py::object>(value);
  }
  [[nodiscard]] static WindVelocity VelocityOf(const py::object& wind) {
    const Items parts(wind);
    if (parts.Size() != 3) throw py::value_error("a wind has three components");
    return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
  }

  HeldObject runtime_;
};

// What Python calls with a velocity: a VelocityRuntime, or one with the readings of its camera's sensor.
template <typename Seat>
class PythonVelocityAircraft : public PythonAircraft<Seat> {
 public:
  using PythonAircraft<Seat>::PythonAircraft;

  [[nodiscard]] VelocityState Observe() override {
    const py::gil_scoped_acquire lock;
    return VelocityStateFrom(ReportFrom(this->Runtime().attr("observe")()));
  }
  VelocityState Step(const VelocityCommand& command, double elapsed_s) override {
    const py::gil_scoped_acquire lock;
    return StateFrom(ReportFrom(
        this->Runtime().attr("step")(command.north_mps, command.east_mps, command.climb_mps, command.yaw_rate_deg_s, elapsed_s)));
  }
  void SetCruise(bool enabled) override {
    const py::gil_scoped_acquire lock;
    this->Runtime().attr("set_cruise")(enabled);
  }

 protected:
  [[nodiscard]] static VelocityState StateFrom(const py::dict& report) {
    ReportReader reader(report);
    VelocityState state = ReadVelocityState(reader, report);
    reader.RequireAll();
    return state;
  }
};

class PythonCameraDroneRuntime final : public PythonVelocityAircraft<CameraDroneRuntime> {
 public:
  using PythonVelocityAircraft::PythonVelocityAircraft;

  VelocityState StepCameraImu(const VelocityCommand& command, double elapsed_s, std::vector<CameraImuSample>& samples) override {
    const py::gil_scoped_acquire lock;
    const py::object answer = Runtime().attr("step_camera_imu")(
        py::make_tuple(command.north_mps, command.east_mps, command.climb_mps, command.yaw_rate_deg_s), elapsed_s);
    const Items parts(answer);
    if (parts.Size() != 2) throw py::value_error("a camera drone answers its state and the samples of its sensor");
    const Items rows(parts[1]);
    for (std::size_t i = 0; i < rows.Size(); ++i) {
      const Items row(rows[i]);
      if (row.Size() != 8) throw py::value_error("a sample is a sequence number, a time, three rates and three forces");
      CameraImuSample& sample = samples.emplace_back();
      sample.sequence = row[0].cast<std::uint64_t>();
      sample.time_s = Real(row[1]);
      for (std::size_t axis = 0; axis < 3; ++axis) {
        sample.angular_velocity_radps[axis] = Real(row[2 + axis]);
        sample.specific_force_mps2[axis] = Real(row[5 + axis]);
      }
    }
    return StateFrom(ReportFrom(py::reinterpret_borrow<py::object>(parts[0])));
  }
};

class PythonStickRuntime final : public PythonAircraft<StickRuntime> {
 public:
  using PythonAircraft::PythonAircraft;

  [[nodiscard]] StickState Observe() override {
    const py::gil_scoped_acquire lock;
    return StickStateFrom(ReportFrom(Runtime().attr("observe")()));
  }
  StickState Step(const StickCommand& command, double elapsed_s) override {
    const py::gil_scoped_acquire lock;
    const py::dict report =
        ReportFrom(Runtime().attr("step")(command.throttle, command.pitch, command.roll, command.yaw, elapsed_s));
    ReportReader reader(report);
    StickState state = ReadStickState(reader, report);
    reader.RequireAll();
    return state;
  }
};

class PythonFlightLog final : public FlightLog {
 public:
  explicit PythonFlightLog(py::object logger) : logger_(std::move(logger)) {}

  void Event(std::string_view name, const std::function<void(RecordWriter&)>& fill) override {
    const py::gil_scoped_acquire lock;
    DictWriter data;
    fill(data);
    const py::str event(name.data(), name.size());
    logger_.Get().attr("log")(event, event, py::arg("data") = data.Record());
  }
  void Finish(std::string_view status, const std::optional<std::string>& error) override {
    const py::gil_scoped_acquire lock;
    logger_.Get().attr("finish")(py::str(status.data(), status.size()),
                                    error ? py::object(py::str(*error)) : py::object(py::none()));
  }

 private:
  HeldObject logger_;
};

// Whether this method is still the one of C++: a class or a test may have put a Python function in its place.
bool IsOfCpp(const py::object& object, const char* method) {
  const py::object found = object.attr(method);
  return PyMethod_Check(found.ptr()) && PyCFunction_Check(PyMethod_GET_FUNCTION(found.ptr()));
}

template <typename Seat>
std::shared_ptr<Seat> SeatOfCpp(const py::object& runtime) {
  if (!py::isinstance<Seat>(runtime) || !IsOfCpp(runtime, "observe") || !IsOfCpp(runtime, "step")) return nullptr;
  return runtime.cast<std::shared_ptr<Seat>>();
}

}  // namespace

VelocityState VelocityStateFrom(const py::dict& report) {
  ReportReader reader(report);
  return ReadVelocityState(reader, report);
}

StickState StickStateFrom(const py::dict& report) {
  ReportReader reader(report);
  return ReadStickState(reader, report);
}

std::shared_ptr<VelocityRuntime> VelocityRuntimeFrom(const py::object& runtime) {
  if (auto seat = SeatOfCpp<VelocityRuntime>(runtime)) return seat;
  return std::make_shared<PythonVelocityAircraft<VelocityRuntime>>(runtime);
}

std::shared_ptr<CameraDroneRuntime> CameraDroneRuntimeFrom(const py::object& runtime) {
  if (auto seat = SeatOfCpp<CameraDroneRuntime>(runtime)) return seat;
  return std::make_shared<PythonCameraDroneRuntime>(runtime);
}

std::shared_ptr<StickRuntime> StickRuntimeFrom(const py::object& runtime) {
  if (auto seat = SeatOfCpp<StickRuntime>(runtime)) return seat;
  return std::make_shared<PythonStickRuntime>(runtime);
}

std::shared_ptr<FlightLog> FlightLogFrom(const py::object& logger) {
  if (!Truthy(logger)) return nullptr;
  return std::make_shared<PythonFlightLog>(logger);
}

}  // namespace aerodt::communication::python
