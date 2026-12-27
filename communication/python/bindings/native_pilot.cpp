// A flight library and a flight in it, for the tests and the tools. The day engine flies in C++ and never comes through here.
#include "aerodt/communication/python/native_pilot.hpp"

#include <array>
#include <bit>
#include <limits>
#include <map>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/library_casters.hpp"
#include "aerodt/communication/python/path_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::contracts::FlightWeather;

namespace {

using WithoutLock = py::call_guard<py::gil_scoped_release>;

constexpr double kNoNumber = std::numeric_limits<double>::quiet_NaN();

// Rows of six numbers. Nothing when one of them has another length: the flight refuses an empty list with the same words.
[[nodiscard]] std::vector<PilotWaypoint> WaypointsOf(const py::handle& rows) {
  const Items items(rows);
  std::vector<PilotWaypoint> waypoints(items.Size());
  for (std::size_t i = 0; i < waypoints.size(); ++i) {
    const std::vector<double> numbers = Reals(items[i]);
    if (numbers.size() != 6) return {};
    waypoints[i] = {numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]};
  }
  return waypoints;
}

[[nodiscard]] std::shared_ptr<NativePilot> Create(const std::shared_ptr<PilotLibrary>& library, const py::handle& rows, double heading_deg,
                                                  double landing_heading_deg, const py::object& tuning, const py::object& flight_weather) {
  const auto waypoints = WaypointsOf(rows);
  const auto numbers = Truthy(tuning) ? Reals(tuning) : std::vector<double>();
  std::optional<FlightWeather> weather;
  if (!flight_weather.is_none()) weather = library->KnowsWeather() ? FlightWeather::FromRecord(ToJson(flight_weather)) : FlightWeather();
  const py::gil_scoped_release release;
  return std::make_shared<NativePilot>(library, waypoints, heading_deg, landing_heading_deg, numbers, weather);
}

[[nodiscard]] py::tuple TupleOf(const PilotOutput& output) {
  const auto numbers = std::bit_cast<std::array<double, 17>>(output);
  py::tuple result(numbers.size());
  for (std::size_t i = 0; i < numbers.size(); ++i) result[i] = numbers[i];
  return result;
}

// Three numbers. No number when there are not three: the flight refuses that with its own words, after the closed flight and
// the time.
[[nodiscard]] std::optional<NedPosition> HoldOf(const py::object& hold) {
  if (hold.is_none()) return std::nullopt;
  const auto numbers = Reals(hold);
  if (numbers.size() != 3) return NedPosition{kNoNumber, kNoNumber, kNoNumber};
  return NedPosition{numbers[0], numbers[1], numbers[2]};
}

// The first of the numbers an operator can change, up to one that is not there.
[[nodiscard]] py::object TuningArray(const py::object& rules) {
  py::list numbers;
  if (!Truthy(rules)) return py::none();
  for (const auto name : kTuningOrder) {
    const py::str key(name.data(), name.size());
    if (!rules.contains(key)) break;
    numbers.append(py::float_(py::object(rules[key])));
  }
  return py::len(numbers) ? py::object(numbers) : py::none();
}

using Addresses = std::map<std::string, std::uintptr_t>;

template <typename Signature>
void Take(LibraryFunction<Signature>& function, const Addresses& addresses, const char* name) {
  using Function = LibraryFunction<Signature>;
  const auto found = addresses.find(name);
  if (found != addresses.end()) function = Function(reinterpret_cast<typename Function::Pointer>(found->second));
}

[[nodiscard]] PilotFunctions FunctionsAt(const Addresses& addresses) {
  PilotFunctions functions;
  Take(functions.abi, addresses, "abi");
  Take(functions.error, addresses, "error");
  Take(functions.create, addresses, "create");
  Take(functions.create_tuned, addresses, "create_tuned");
  Take(functions.create_weather_v1, addresses, "create_weather_v1");
  Take(functions.step, addresses, "step");
  Take(functions.destroy, addresses, "destroy");
  Take(functions.control_surfaces, addresses, "control_surfaces");
  Take(functions.actuator_observation_v1, addresses, "actuator_observation_v1");
  Take(functions.waypoint_start_v1, addresses, "waypoint_start_v1");
  Take(functions.traffic, addresses, "traffic");
  Take(functions.set_landing_yaw, addresses, "set_landing_yaw");
  Take(functions.guidance_status, addresses, "guidance_status");
  Take(functions.replace_arrival, addresses, "replace_arrival");
  Take(functions.continue_from_v1, addresses, "continue_from_v1");
  return functions;
}

}  // namespace

AERODT_PYTHON_BINDING(native_pilot) {
  TranslateLibraryProblems();

  py::tuple order(kTuningOrder.size());
  for (std::size_t i = 0; i < kTuningOrder.size(); ++i) order[i] = py::str(kTuningOrder[i].data(), kTuningOrder[i].size());
  module.attr("TUNING_ORDER") = order;
  module.def("tuning_array", &TuningArray, py::arg("values"),
             "The named numbers as the flat list a flight takes, up to the first name that is missing. None: the values the pilot was "
             "compiled with.");
  module.def("standard_library", &StandardPilotLibrary, py::arg("root"));

  py::class_<NativePilot, std::shared_ptr<NativePilot>> flight_class(module, "NativePilot");  // what a library creates
  py::class_<PilotLibrary, std::shared_ptr<PilotLibrary>>(module, "NativePilotLibrary")
      .def(py::init<const std::filesystem::path&>(), py::arg("path"))
      .def_static("from_functions", [](int abi, const Addresses& addresses) {
        return std::make_shared<PilotLibrary>(FunctionsAt(addresses), abi);
      }, py::arg("abi"), py::arg("addresses"),
         "A library made of C functions by their names without the beginning aerodt_pilot_: an older one than there is a file of, for a test.")
      .def_property_readonly("path", &PilotLibrary::File)
      .def_property_readonly("abi", &PilotLibrary::Abi)
      .def_property_readonly("tunable", &PilotLibrary::Tunable)
      .def_property_readonly("traffic_capable", &PilotLibrary::TakesTraffic)
      .def_property_readonly("terminal_guidance_capable", &PilotLibrary::GuidesLanding)
      .def_property_readonly("arrival_reassignment_capable", &PilotLibrary::ReplacesArrival)
      .def_property_readonly("weather_capable", &PilotLibrary::KnowsWeather)
      .def("create", &Create, py::arg("waypoints"), py::arg("yaw"), py::arg("landing_yaw"), py::arg("tuning") = py::none(), py::kw_only(),
           py::arg("flight_weather") = py::none());

  flight_class
      .def(py::init(&Create), py::arg("library"), py::arg("waypoints"), py::arg("yaw"), py::arg("landing_yaw"),
           py::arg("tuning") = py::none(), py::kw_only(), py::arg("flight_weather") = py::none())
      .def_property_readonly("library",
                             [](const NativePilot& flight) { return std::const_pointer_cast<PilotLibrary>(flight.Library()); })
      .def_property_readonly(
          "handle",
          [](const NativePilot& flight) -> py::object {
            if (!flight.Handle()) return py::none();
            return py::int_(reinterpret_cast<std::uintptr_t>(flight.Handle()));
          },
          "Where the library keeps the flight; None once it is closed.")
      .def(
          "advance",
          [](NativePilot& flight, double seconds, const py::object& hold) {
            const auto place = HoldOf(hold);
            PilotOutput output;
            {
              const py::gil_scoped_release release;
              output = flight.Advance(seconds, place);
            }
            return TupleOf(output);
          },
          py::arg("seconds"), py::arg("hold") = py::none())
      .def("control_surfaces",
           [](const NativePilot& flight) -> py::object {
             const auto degrees = flight.ControlSurfaces();
             if (!degrees) return py::none();
             return py::make_tuple((*degrees)[0], (*degrees)[1], (*degrees)[2], (*degrees)[3]);
           })
      .def(
          "actuator_observation", [](const NativePilot& flight) { return FromActuatorText(flight.ActuatorObservation()); },
          "What the rotors, hinges and surfaces measured in the last step; None before the first one and with an older library.")
      .def(
          "guidance_status", [](const NativePilot& flight) { return FromGuidanceStatus(flight.Guidance()); },
          "What the guidance is doing, as it says itself.")
      .def(
          "waypoint_start_s",
          [](const NativePilot& flight, const py::object& index) {
            int overflow = 0;
            const long long number = PyLong_CheckExact(index.ptr()) ? PyLong_AsLongLongAndOverflow(index.ptr(), &overflow) : -1;
            return flight.WaypointStart(overflow || number > 2'147'483'647 ? -1 : static_cast<int>(std::max(number, -1LL)));
          },
          py::arg("index"), "When the guidance turned to this waypoint, in physics time. None when the library does not tell.")
      .def("traffic", &NativePilot::SetTraffic, py::arg("right_m") = 0.0, py::arg("speed_factor") = 1.0, WithoutLock())
      .def("set_landing_yaw", &NativePilot::SetLandingHeading, py::arg("degrees"), WithoutLock(),
           "Another heading for the landing, before the final alignment. False: too late.")
      .def(
          "replace_arrival",
          [](NativePilot& flight, int expected_index, int first, const py::object& rows, double landing_yaw) {
            const auto waypoints = WaypointsOf(rows);
            const py::gil_scoped_release release;
            return flight.ReplaceArrival(expected_index, first, waypoints, landing_yaw);
          },
          py::arg("expected_index"), py::arg("first"), py::arg("waypoints"), py::arg("landing_yaw"))
      .def("continue_from", &NativePilot::ContinueFrom, py::arg("expected_index"), py::arg("next"), WithoutLock(),
           "While it waits beside its route: goes on with this waypoint. False: refused, or the library cannot do that.")
      .def("close", &NativePilot::Close, WithoutLock());
}
