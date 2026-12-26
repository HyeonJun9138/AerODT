// A C++ caller of the ground control and of the vertiport operators, for tests/foundation/test_vertiport_seats.py. Its methods
// have the names and arguments of the Python classes, so that a test can put it in their place: everything goes from Python to
// C++ and through the seat, without the interpreter lock, as the day engine will call it.
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/ground_records.hpp"
#include "aerodt/communication/python/native_seat.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/report_listener.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "aerodt/communication/python/taxi_graph.hpp"
#include "aerodt/communication/python/vertiport_seats.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using namespace aerodt::communication::python;

template <typename Seat>
struct Caller final : HoldsPython {
  int VisitPython(visitproc visit, void* arg) const override { return slot.VisitPython(visit, arg); }
  void ReleasePython() override { slot.ReleasePython(); }

  // Any call of the seat.
  template <typename Ask>
  auto Without(const Ask& ask) {
    const std::shared_ptr<Seat> seat = slot.Face();
    const py::gil_scoped_release unlocked;
    return ask(*seat);
  }
  SeatSlot<Seat> slot;
};
using GroundCaller = Caller<contracts::GroundControlSeat>;
using OperatorCaller = Caller<contracts::VertiportOperatorSeat>;

[[nodiscard]] std::shared_ptr<GroundCaller> CallerOfGroundControl(const py::object& given) {
  auto caller = std::make_shared<GroundCaller>();
  caller->slot.Set(given, GroundControlSeatOf(given));
  return caller;
}
[[nodiscard]] std::shared_ptr<OperatorCaller> CallerOfOperators(const py::object& given) {
  auto caller = std::make_shared<OperatorCaller>();
  caller->slot.Set(given, VertiportOperatorSeatOf(given));
  return caller;
}

[[nodiscard]] py::tuple ProposeRoutes(GroundCaller& self, const std::string& vertiport_id, const std::string& start_id,
                                      const std::string& goal_id, const std::optional<std::string>& aircraft_id,
                                      const py::object& observations, double radius_m, int limit) {
  const auto seen = ToObservations(observations);
  py::list told;
  for (const auto& proposal : self.Without([&](contracts::GroundControlSeat& seat) {
         return seat.ProposeRoutes(vertiport_id, start_id, goal_id, aircraft_id, seen, radius_m, limit);
       })) {
    told.append(FromProposal(proposal));
  }
  return py::tuple(told);
}

[[nodiscard]] py::dict Authorize(GroundCaller& self, const py::object& requests, const py::object& observations, double now_s) {
  const auto asked = ToRequests(requests);
  const auto seen = ToObservations(observations);
  py::dict told;
  for (const auto& [aircraft_id, authority] :
       self.Without([&](contracts::GroundControlSeat& seat) { return seat.Authorize(asked, seen, now_s); })) {
    told[py::str(aircraft_id)] = FromAuthority(authority);
  }
  return told;
}

[[nodiscard]] py::object ReviewStamp(GroundCaller& self, const std::string& vertiport_id) {
  const auto stamp = self.Without([&](contracts::GroundControlSeat& seat) { return seat.ReviewStamp(vertiport_id); });
  if (!stamp) return py::none();
  py::list claims;
  for (const auto& claim : stamp->claims) {
    claims.append(py::make_tuple(claim.aircraft_id, claim.route_id, claim.radius_m, claim.start_m, claim.end_m));
  }
  return py::make_tuple(stamp->configuration, py::tuple(claims));
}

[[nodiscard]] contracts::ArrivalGateOffer OfferOf(const py::dict& given) {
  static const Key kStand("stand"), kExitAccess("exit_access"), kTaxi("expected_taxi_s"), kCharger("charger_id"), kProposal("proposal"),
      kRoute("route_id");
  contracts::ArrivalGateOffer offer;
  offer.stand = Field(given, kStand).cast<std::string>();
  const auto access = Field(given, kExitAccess).cast<std::pair<bool, double>>();
  offer.exit_access = {access.first, access.second};
  offer.expected_taxi_s = Real(Field(given, kTaxi));
  offer.charger_id = Field(given, kCharger).cast<std::optional<std::string>>();
  auto route = std::make_shared<aerodt::models::TaxiRoute>();
  route->route_id = Field(Field(given, kProposal), kRoute).cast<std::optional<std::string>>();
  route->points = {{37.5, 127.0, 0.0}};
  offer.proposal = std::move(route);
  return offer;
}

[[nodiscard]] py::tuple RecommendArrivalGate(OperatorCaller& self, const std::string& vertiport_id, const std::vector<py::dict>& given,
                                             bool needs_charge, bool wants_charge, int reserve_arrivals) {
  std::vector<contracts::ArrivalGateOffer> offers;
  for (const py::dict& offer : given) offers.push_back(OfferOf(offer));
  const auto choice = self.Without([&](contracts::VertiportOperatorSeat& seat) {
    return seat.RecommendArrivalGate(vertiport_id, offers, needs_charge, wants_charge, reserve_arrivals);
  });
  return py::make_tuple(choice.offer, choice.service_reason);
}

[[nodiscard]] contracts::ResourceType TypeOf(const std::string& kind) {
  for (const contracts::ResourceType type : contracts::kResourceTypes) {
    if (contracts::NameOf(type) == kind) return type;
  }
  throw py::value_error("unknown kind " + kind);
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_seat_checks, "ground_operations", "vertiport_resources", "ground_control_seat",
                      "vertiport_operator_seat") {
  using Text = std::string;
  using TextIfAny = std::optional<std::string>;
  using TimeIfAny = std::optional<double>;
  using RevisionIfAny = std::optional<std::int64_t>;

  module.def("native_behind", [](const py::object& given) { return static_cast<bool>(NativeBehind(given)); });

  py::class_<GroundCaller, std::shared_ptr<GroundCaller>>(module, "GroundCaller", CollectsCycles<GroundCaller>())
      .def(py::init(&CallerOfGroundControl))
      .def_property_readonly("given", [](const GroundCaller& self) { return self.slot.Given(); })
      .def_property_readonly("empty", [](const GroundCaller& self) { return self.slot.Face() == nullptr; })
      .def("abilities",
           [](GroundCaller& self) {
             const auto can = self.Without([](contracts::GroundControlSeat& seat) { return seat.Abilities(); });
             return py::dict(py::arg("configure_vertiport") = can.configure_vertiport, py::arg("propose_routes") = can.propose_routes,
                             py::arg("review_stamp") = can.review_stamp, py::arg("steady_proposals") = can.steady_proposals);
           })
      .def("reset", [](GroundCaller& self) { self.Without([](contracts::GroundControlSeat& seat) { seat.Reset(); }); })
      .def("configure_vertiport",
           [](GroundCaller& self, const Text& vertiport_id, const py::object& layout, double radius_m, int alternatives) {
             const auto graph = ToTaxiGraph(layout);
             self.Without([&](contracts::GroundControlSeat& seat) {
               seat.ConfigureVertiport(vertiport_id, graph, radius_m, alternatives);
             });
           },
           py::arg("vertiport_id"), py::arg("layout"), py::kw_only(), py::arg("radius_m") = 7.0, py::arg("alternatives") = 2)
      .def("propose_routes", &ProposeRoutes, py::arg("vertiport_id"), py::arg("start_id"), py::arg("goal_id"), py::kw_only(),
           py::arg("aircraft_id") = py::none(), py::arg("observations") = py::tuple(), py::arg("radius_m") = 7.0, py::arg("limit") = 2)
      .def("review_stamp", &ReviewStamp)
      .def("authorize", &Authorize)
      .def("release",
           [](GroundCaller& self, const Text& aircraft_id, const TextIfAny& route_id) {
             self.Without([&](contracts::GroundControlSeat& seat) { seat.Release(aircraft_id, route_id); });
           },
           py::arg("aircraft_id"), py::arg("route_id") = py::none());

  py::class_<OperatorCaller, std::shared_ptr<OperatorCaller>>(module, "OperatorCaller", CollectsCycles<OperatorCaller>())
      .def(py::init(&CallerOfOperators))
      .def_property_readonly("given", [](const OperatorCaller& self) { return self.slot.Given(); })
      .def_property_readonly("empty", [](const OperatorCaller& self) { return self.slot.Face() == nullptr; })
      .def("can_recommend",
           [](OperatorCaller& self) {
             return self.Without([](contracts::VertiportOperatorSeat& seat) { return seat.Abilities().recommend_arrival_gate; });
           })
      .def("reset_observations",
           [](OperatorCaller& self, double now_s) {
             self.Without([=](contracts::VertiportOperatorSeat& seat) { seat.ResetObservations(now_s); });
           })
      .def("heartbeat",
           [](OperatorCaller& self, double now_s) {
             self.Without([=](contracts::VertiportOperatorSeat& seat) { seat.Heartbeat(now_s); });
           })
      .def("publish_all",
           [](OperatorCaller& self, double now_s) {
             self.Without([=](contracts::VertiportOperatorSeat& seat) { seat.PublishAll(now_s); });
           })
      .def("subscribe",
           [](OperatorCaller& self, const py::object& hear) {
             const auto listener = std::make_shared<PythonReportListener>(hear);
             self.Without([&](contracts::VertiportOperatorSeat& seat) { seat.Subscribe(listener); });
           })
      .def("observe_occupancy",
           [](OperatorCaller& self, const Text& vertiport_id, const Text& kind, const Text& identifier, const TextIfAny& occupant_id,
              TimeIfAny now_s) {
             self.Without([&](contracts::VertiportOperatorSeat& seat) {
               seat.ObserveOccupancy(vertiport_id, TypeOf(kind), identifier, occupant_id, now_s);
             });
           },
           py::arg("vertiport_id"), py::arg("kind"), py::arg("identifier"), py::arg("occupant_id"), py::kw_only(),
           py::arg("now_s") = py::none())
      .def("recommend_arrival_gate", &RecommendArrivalGate, py::arg("vertiport_id"), py::arg("offers"), py::kw_only(),
           py::arg("needs_charge"), py::arg("wants_charge"), py::arg("reserve_arrivals"))
      .def("reserve",
           [](OperatorCaller& self, const Text& vertiport_id, const Text& kind, const Text& identifier, const Text& flight_id,
              const TextIfAny& expected_occupant, RevisionIfAny expected_revision, TimeIfAny now_s) {
             self.Without([&](contracts::VertiportOperatorSeat& seat) {
               seat.Reserve(vertiport_id, TypeOf(kind), identifier, flight_id, expected_occupant, expected_revision, now_s);
             });
           },
           py::arg("vertiport_id"), py::arg("kind"), py::arg("identifier"), py::arg("flight_id"), py::kw_only(),
           py::arg("expected_occupant") = py::none(), py::arg("expected_revision") = py::none(), py::arg("now_s") = py::none())
      .def("release_reservation",
           [](OperatorCaller& self, const Text& vertiport_id, const Text& kind, const Text& identifier, const TextIfAny& flight_id,
              TimeIfAny now_s) {
             self.Without([&](contracts::VertiportOperatorSeat& seat) {
               seat.ReleaseReservation(vertiport_id, TypeOf(kind), identifier, flight_id, now_s);
             });
           },
           py::arg("vertiport_id"), py::arg("kind"), py::arg("identifier"), py::arg("flight_id") = py::none(), py::kw_only(),
           py::arg("now_s") = py::none())
      .def("occupy_reserved",
           [](OperatorCaller& self, const Text& vertiport_id, const Text& kind, const Text& identifier, const Text& flight_id,
              const Text& occupant_id, RevisionIfAny expected_revision, TimeIfAny now_s) {
             self.Without([&](contracts::VertiportOperatorSeat& seat) {
               seat.OccupyReserved(vertiport_id, TypeOf(kind), identifier, flight_id, occupant_id, expected_revision, now_s);
             });
           },
           py::arg("vertiport_id"), py::arg("kind"), py::arg("identifier"), py::arg("flight_id"), py::arg("occupant_id"), py::kw_only(),
           py::arg("expected_revision") = py::none(), py::arg("now_s") = py::none());
}
