#include "aerodt/engine/simulation/route_airspace.hpp"

#include <string>
#include <vector>

#include "route_claims.hpp"

namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;
using simulation::Reservation;
using simulation::ReservationCalendar;

namespace {

[[nodiscard]] py::tuple RunRecord(const Reservation& run) {
  return py::make_tuple(run.enter_s, run.leave_s, run.direction, run.headway_s);
}

[[nodiscard]] models::StudyPlace PlaceFrom(const std::pair<double, double>& point) { return {point.second, point.first}; }

}  // namespace

// `analyze` keeps its airspace to itself: this is for the ground of one deck (route_surface.py) and for tests.
AERODT_PYTHON_BINDING(route_airspace) {
  py::class_<ReservationCalendar>(module, "Calendar")
      .def(py::init<>())
      .def("earliest", &ReservationCalendar::Earliest, py::arg("at"), py::arg("duration"), py::arg("direction") = 0,
           py::arg("gap") = 0.0)
      .def(
          "add",
          [](ReservationCalendar& self, double at, double duration, int direction, double gap) {
            return RunRecord(self.Add(at, duration, direction, gap));
          },
          py::arg("at"), py::arg("duration"), py::arg("direction"), py::arg("gap"))
      .def("busy", &ReservationCalendar::BusyS, py::arg("start"), py::arg("end"))
      .def_property_readonly("max_span", &ReservationCalendar::LongestSpanS)
      .def_property_readonly("runs", [](const ReservationCalendar& self) {
        py::list runs;
        for (const Reservation& run : self.Runs()) runs.append(RunRecord(run));
        return runs;
      });

  py::class_<simulation::StudyAirspace>(module, "Airspace")
      .def_static(
          "settle",
          [](double start, const py::iterable& claims, py::set reasons) {
            simulation::WaitReasons waited;
            const double settled = simulation::SettleClaims(start, simulation::bindings::ClaimsFrom(claims), waited);
            for (const simulation::WaitReason reason : simulation::kWaitReasons)
              if (waited.Contains(reason)) reasons.add(NameOf(reason));
            return settled;
          },
          py::arg("start"), py::arg("claims"), py::arg("reasons"))
      .def_static(
          "undo",
          [](const py::iterable& bookings) {
            std::vector<simulation::Booking> booked;
            for (const py::handle booking : bookings) {
              const auto [enter, leave, direction, headway] =
                  booking[py::int_(1)].cast<std::tuple<double, double, int, double>>();
              booked.push_back({booking[py::int_(0)].cast<ReservationCalendar*>(), {enter, leave, direction, headway}});
            }
            simulation::StudyAirspace::Undo(booked);
          },
          py::arg("bookings"));

  module.def(
      "_crossing",
      [](const std::pair<double, double>& a, const std::pair<double, double>& b, const std::pair<double, double>& c,
         const std::pair<double, double>& d) -> py::object {
        const auto crossing = simulation::CrossingOf(PlaceFrom(a), PlaceFrom(b), PlaceFrom(c), PlaceFrom(d));
        if (!crossing) return py::none();
        return py::make_tuple(py::make_tuple(crossing->first.begin, crossing->first.end),
                              py::make_tuple(crossing->second.begin, crossing->second.end));
      },
      py::arg("a"), py::arg("b"), py::arg("c"), py::arg("d"));
}
