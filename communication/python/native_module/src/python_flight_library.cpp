#include "aerodt/communication/python/python_flight_library.hpp"

#include <pybind11/stl.h>

#include <algorithm>
#include <array>
#include <bit>
#include <initializer_list>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
using engine::contracts::FlightWeather;
using engine::contracts::GuidanceStatus;
using solutions::aam::mission::FlightLibraries;
using solutions::aam::mission::OneFlightLibrary;
using solutions::aam::mission::VehiclePilotLibraries;

// Asks Python with its lock, on whatever thread.
template <typename Call>
auto Asked(const Call& call) -> decltype(call()) {
  const py::gil_scoped_acquire lock;
  try {
    return call();
  } catch (py::error_already_set& error) {
    ThrowPythonError(std::move(error));
  }
}

[[nodiscard]] py::list RowsOf(std::span<const PilotWaypoint> waypoints) {
  py::list rows;
  for (const PilotWaypoint& to : waypoints) rows.append(py::make_tuple(to.north_m, to.east_m, to.down_m, to.speed_mps, to.on_wing, to.capture_m));
  return rows;
}

template <std::size_t kCount>
[[nodiscard]] std::array<double, kCount> NumbersOf(const py::object& given) {
  const std::vector<double> numbers = Reals(given);
  if (numbers.size() < kCount) {
    PyErr_SetString(PyExc_IndexError, "a flight answers with too few numbers");
    throw py::error_already_set();
  }
  std::array<double, kCount> result{};
  std::copy_n(numbers.begin(), kCount, result.begin());
  return result;
}

class PythonFlight final : public FlightPhysics {
 public:
  explicit PythonFlight(py::object flight) : flight_(std::move(flight)) {}
  [[nodiscard]] const py::object& Object() const { return flight_.Get(); }

  PilotOutput Advance(double seconds, const std::optional<NedPosition>& hold) override {
    return Asked([&] {
      const py::object place = hold ? py::object(py::make_tuple((*hold)[0], (*hold)[1], (*hold)[2])) : py::none();
      return std::bit_cast<PilotOutput>(NumbersOf<17>(Object().attr("advance")(seconds, place)));
    });
  }
  [[nodiscard]] std::optional<std::array<double, 4>> ControlSurfaces() const override {
    return Asked([&]() -> std::optional<std::array<double, 4>> {
      const py::object read = flight_.Attribute("control_surfaces");
      const py::object degrees = read.is_none() ? py::none() : read();
      return degrees.is_none() ? std::nullopt : std::optional(NumbersOf<4>(degrees));
    });
  }
  [[nodiscard]] std::shared_ptr<const std::string> ActuatorObservation() const override {
    return Asked([&] {
      const py::object read = flight_.Attribute("actuator_observation");
      return read.is_none() ? nullptr : ActuatorTextOf(read());
    });
  }
  [[nodiscard]] GuidanceStatus Guidance() const override {
    return Asked([&] {
      const py::object read = flight_.Attribute("guidance_status");
      if (!read.is_none()) return GuidanceStatusOf(read());
      return GuidanceStatus{.available = false, .reason = "unsupported", .waypoint_index = {}, .landing_yaw_mutable = {}};
    });
  }
  [[nodiscard]] std::optional<double> WaypointStart(int waypoint) const override {
    return Asked([&]() -> std::optional<double> {
      const py::object read = flight_.Attribute("waypoint_start_s");
      const py::object start_s = read.is_none() ? py::none() : read(waypoint);
      return start_s.is_none() ? std::nullopt : std::optional(Real(start_s));
    });
  }
  void SetTraffic(double right_m, double speed_factor) override {
    Asked([&] { Object().attr("traffic")(right_m, speed_factor); });
  }
  bool SetLandingHeading(double heading_deg) override {
    return Asked([&] { return Truthy(Object().attr("set_landing_yaw")(heading_deg)); });
  }
  [[nodiscard]] bool GuidesLanding() const override {
    return Asked([&] {
      return Truthy(py::getattr(py::getattr(Object(), "library", py::none()), "terminal_guidance_capable", py::bool_(true)));
    });
  }
  bool ReplaceArrival(int expected_waypoint, int first, std::span<const PilotWaypoint> waypoints, double landing_heading_deg) override {
    return Asked([&] { return Truthy(Object().attr("replace_arrival")(expected_waypoint, first, RowsOf(waypoints), landing_heading_deg)); });
  }
  [[nodiscard]] bool ReplacesArrival() const override {
    return Asked([&] { return Truthy(py::getattr(Object().attr("library"), "arrival_reassignment_capable", py::none())); });
  }
  bool ContinueFrom(int expected_waypoint, int waypoint) override {
    return Asked([&] {
      const py::object goes_on = flight_.Attribute("continue_from");
      return !goes_on.is_none() && Truthy(goes_on(expected_waypoint, waypoint));
    });
  }
  void Close() override {
    Asked([&] { Object().attr("close")(); });
  }

 private:
  HeldObject flight_;
};

[[nodiscard]] std::shared_ptr<FlightPhysics> FlightPhysicsOf(const py::object& flight) {
  if (py::isinstance<NativePilot>(flight)) return flight.cast<std::shared_ptr<NativePilot>>();
  return std::make_shared<PythonFlight>(flight);
}

class PythonFlightLibrary final : public FlightLibrary {
 public:
  explicit PythonFlightLibrary(py::object library) : library_(std::move(library)) {}

  [[nodiscard]] bool KnowsWeather() const override {
    return Asked([&] { return Truthy(library_.Attribute("create_weather_v1")) || Truthy(library_.Attribute("weather_capable")); });
  }
  [[nodiscard]] std::shared_ptr<FlightPhysics> Create(std::span<const PilotWaypoint> waypoints, double heading_deg, double landing_heading_deg,
                                                      std::span<const double> tuning, const std::optional<FlightWeather>& weather) const override {
    return Asked([&] {
      py::list numbers;
      for (const double number : tuning) numbers.append(number);
      py::dict named;
      if (weather) named["flight_weather"] = FromJson(weather->ToRecord());
      return FlightPhysicsOf(library_.Get().attr("create")(RowsOf(waypoints), heading_deg, landing_heading_deg,
                                                           tuning.empty() ? py::object(py::none()) : numbers, **named));
    });
  }

 private:
  HeldObject library_;
};

class PythonFlightLibraries final : public FlightLibraries {
 public:
  explicit PythonFlightLibraries(py::object libraries) : libraries_(std::move(libraries)) {}
  [[nodiscard]] const py::object& Object() const { return libraries_.Get(); }

  [[nodiscard]] bool ByModel() const override {
    return Asked([&] { return py::hasattr(Object(), "for_model"); });
  }
  [[nodiscard]] std::shared_ptr<const FlightLibrary> For(const std::optional<std::string>& model) override {
    return Asked([&]() -> std::shared_ptr<const FlightLibrary> {
      const py::object library = py::hasattr(Object(), "for_model") ? Object().attr("for_model")(model) : Object();
      if (py::isinstance<PilotLibrary>(library)) return library.cast<std::shared_ptr<PilotLibrary>>();
      return std::make_shared<const PythonFlightLibrary>(library);
    });
  }

 private:
  HeldObject libraries_;
};

// Whether Python has put nothing of its own in the place of these methods, neither in a class made from the native one nor in the
// object itself.
[[nodiscard]] bool IsUntouched(const py::object& object, const py::object& native, std::initializer_list<const char*> methods) {
  const py::object own = py::getattr(object, "__dict__", py::dict());
  return std::ranges::all_of(methods, [&](const char* name) {
    return py::type::of(object).attr(name).is(native.attr(name)) && !own.contains(name);
  });
}

}  // namespace

std::shared_ptr<FlightLibraries> FlightLibrariesOf(const py::object& libraries) {
  if (py::isinstance<VehiclePilotLibraries>(libraries) &&
      IsUntouched(libraries, py::type::of<VehiclePilotLibraries>(), {"for_model"})) {
    return libraries.cast<std::shared_ptr<VehiclePilotLibraries>>();
  }
  if (py::isinstance<PilotLibrary>(libraries) && IsUntouched(libraries, py::type::of<PilotLibrary>(), {"create"})) {
    return std::make_shared<OneFlightLibrary>(libraries.cast<std::shared_ptr<PilotLibrary>>());
  }
  return std::make_shared<PythonFlightLibraries>(libraries);
}

py::object FromFlightLibraries(const std::shared_ptr<FlightLibraries>& libraries) {
  if (const auto given = std::dynamic_pointer_cast<PythonFlightLibraries>(libraries)) return given->Object();
  if (std::dynamic_pointer_cast<OneFlightLibrary>(libraries)) {
    return py::cast(std::const_pointer_cast<PilotLibrary>(std::dynamic_pointer_cast<const PilotLibrary>(libraries->For({}))));
  }
  return py::cast(libraries);
}

py::object FromFlightPhysics(const std::shared_ptr<FlightPhysics>& flight) {
  if (const auto given = std::dynamic_pointer_cast<PythonFlight>(flight)) return given->Object();
  return py::cast(std::dynamic_pointer_cast<NativePilot>(flight));
}

}  // namespace aerodt::communication::python
