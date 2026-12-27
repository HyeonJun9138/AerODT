#include "aerodt/solutions/aam/mission/route_eta.hpp"

#include <array>
#include <cstdint>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/solutions/aam/mission/flown_path.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::foundation::geodesy::Geodetic;
using aerodt::models::FlightModelCatalog;
using mission::EntryEstimates;
using mission::EntryRequest;
using mission::EtaObservation;

namespace {

using namespace aerodt::communication::python;
using Heading = std::optional<double>;

std::optional<std::array<double, 3>> VelocityOf(const py::object& given) {
  if (given.is_none()) return std::nullopt;
  const std::vector<double> parts = Reals(given);
  if (parts.size() < 3) throw py::value_error("a velocity has three parts: north, east, down");
  return std::array{parts[0], parts[1], parts[2]};
}

}  // namespace

AERODT_PYTHON_BINDING(route_eta, "mission_phases", "vehicle_flight_models") {
  module.def("travel_time", [](double distance, double initial_speed, double target_speed, double acceleration) {
    const mission::LegTime time = mission::TravelTime(distance, initial_speed, target_speed, acceleration);
    return py::make_tuple(time.seconds, time.end_speed_mps);
  }, py::arg("distance"), py::arg("initial_speed"), py::arg("target_speed"), py::arg("acceleration"),
             "Constant-acceleration timing, then travel at the requested leg speed.");

  module.def("remaining_seconds", [](const FlightModelCatalog& models, const py::object& route, const py::object& policy,
                                     std::int64_t first_index, std::int64_t segment_index,
                                     const std::optional<Geodetic>& position, const py::object& velocity,
                                     const std::optional<double>& heading, const std::optional<double>& tilt_deg,
                                     const std::optional<std::int64_t>& end_index) {
    const auto flown = RouteOf(route);
    const EtaObservation observed{first_index, segment_index, position, VelocityOf(velocity), heading, tilt_deg, end_index};
    return mission::RemainingSeconds(*flown, PilotPolicyOf(policy), models.TimingOf(flown->flight_model), observed);
  }, py::arg("models"), py::arg("route"), py::arg("policy"), py::kw_only(), py::arg("first_index") = 0,
             py::arg("segment_index") = 0, py::arg("position") = py::none(), py::arg("velocity") = py::none(),
             py::arg("heading") = 0.0, py::arg("tilt_deg") = py::none(), py::arg("end_index") = py::none());

  module.def(
      "flown_path",
      [](const FlightModelCatalog& models, const py::object& route, const py::object& policy, double horizon_s,
         std::int64_t first_index, std::int64_t segment_index, const std::optional<Geodetic>& position,
         const py::object& velocity, const std::optional<double>& heading, const std::optional<double>& tilt_deg,
         const std::optional<std::int64_t>& end_index, const std::optional<Geodetic>& stops_at) {
        const auto flown = RouteOf(route);
        const EtaObservation observed{first_index, segment_index, position, VelocityOf(velocity), heading, tilt_deg, end_index};
        std::vector<std::pair<double, Geodetic>> path;
        for (const auto& point : mission::FlownPath(*flown, PilotPolicyOf(policy), models.TimingOf(flown->flight_model), observed,
                                                    horizon_s, stops_at)) {
          path.emplace_back(point.seconds, point.place);
        }
        return path;
      },
      py::arg("models"), py::arg("route"), py::arg("policy"), py::arg("horizon_s"), py::kw_only(), py::arg("first_index") = 0,
      py::arg("segment_index") = 0, py::arg("position") = py::none(), py::arg("velocity") = py::none(), py::arg("heading") = 0.0,
      py::arg("tilt_deg") = py::none(), py::arg("end_index") = py::none(), py::arg("stops_at") = py::none());

  module.def(
      "entry_path",
      [](const FlightModelCatalog& models, const py::object& route, const py::object& policy, std::int64_t first_index,
         std::int64_t segment_index, const std::optional<Geodetic>& position, const py::object& velocity,
         const std::optional<double>& heading, const std::optional<double>& tilt_deg) {
        const auto flown = RouteOf(route);
        const EtaObservation observed{first_index, segment_index, position,    VelocityOf(velocity),
                                      heading,     tilt_deg,      std::nullopt};
        std::vector<std::pair<double, Geodetic>> path;
        for (const mission::TimedPoint& point :
             mission::EntryPath(*flown, PilotPolicyOf(policy), models.TimingOf(flown->flight_model), observed)) {
          path.emplace_back(point.seconds, point.place);
        }
        return path;
      },
      py::arg("models"), py::arg("route"), py::arg("policy"), py::kw_only(), py::arg("first_index"), py::arg("segment_index") = 0,
      py::arg("position") = py::none(), py::arg("velocity") = py::none(), py::arg("heading") = 0.0,
      py::arg("tilt_deg") = py::none());

  py::class_<EntryEstimates>(module, "EntryEstimates")
      .def(py::init([](std::shared_ptr<FlightModelCatalog> models, const py::object& policy) {
             return std::make_unique<EntryEstimates>(std::move(models), PilotPolicyOf(policy));
           }),
           py::arg("models"), py::arg("policy"))
      .def("set_policy", [](EntryEstimates& self, const py::object& policy) { self.SetPolicy(PilotPolicyOf(policy)); },
           py::arg("policy"))
      .def("set_weather", [](EntryEstimates& self, const py::object& weather) {
        using aerodt::engine::contracts::FlightWeather;
        self.SetWeather(weather.is_none() ? std::nullopt : std::optional(FlightWeather::FromRecord(ToJson(weather))));
      }, py::arg("weather"))
      .def("known", [](const EntryEstimates& self, const py::object& route, const Heading& heading) {
        return self.Known({RouteOf(route), heading});
      }, py::arg("route"), py::arg("heading"))
      .def("estimate", [](EntryEstimates& self, const py::object& route, const Heading& heading) {
        return self.Estimate(EntryRequest{RouteOf(route), heading});
      }, py::arg("route"), py::arg("heading"))
      .def("estimate_many", [](EntryEstimates& self, const py::iterable& requests, const py::object& on_progress) {
        std::vector<EntryRequest> all;
        for (const py::handle request : requests) {
          const Items parts(request);
          all.push_back({RouteOf(parts[0]), parts[1].cast<Heading>()});
        }
        EntryEstimates::Progress progress;
        if (!on_progress.is_none()) progress = [&](int done, int total) { on_progress(done, total); };
        return self.EstimateMany(all, progress);
      }, py::arg("requests"), py::arg("on_progress") = py::none())
      .def("__len__", &EntryEstimates::Count);
}
