#include "aerodt/communication/python/vertiport_seats.hpp"

#include <atomic>
#include <cstdint>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/ground_records.hpp"
#include "aerodt/communication/python/native_seat.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/taxi_graph.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
namespace contracts = engine::contracts;
using contracts::GroundObservation;
using contracts::GroundRequest;
using contracts::MovementAuthority;
using contracts::ResourceType;

class PythonGroundControl final : public contracts::GroundControlSeat {
 public:
  explicit PythonGroundControl(py::handle control) : control_(control) {}
  PythonGroundControl(const PythonGroundControl&) = delete;
  PythonGroundControl& operator=(const PythonGroundControl&) = delete;
  ~PythonGroundControl() override {
    const py::gil_scoped_acquire lock;
    stamps_.clear();
  }

  [[nodiscard]] bool IsPython() const override { return true; }
  [[nodiscard]] contracts::GroundControlAbilities Abilities() const override {
    const py::gil_scoped_acquire lock;
    contracts::GroundControlAbilities abilities;
    abilities.configure_vertiport = py::hasattr(control_, "configure_vertiport");
    abilities.propose_routes = py::hasattr(control_, "propose_routes");
    abilities.review_stamp = py::hasattr(control_, "review_stamp");
    // Nobody knows what a function that was put on the object goes by.
    abilities.steady_proposals = abilities.review_stamp && !py::getattr(control_, "__dict__", py::dict()).contains("propose_routes");
    return abilities;
  }

  void Reset() override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("reset", control_.attr("reset"));
  }

  void ConfigureVertiport(const std::string& vertiport_id, const contracts::TaxiGraph& layout, double radius_m,
                          int alternatives) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("configure_vertiport", control_.attr("configure_vertiport"), vertiport_id, FromTaxiGraph(layout),
                     py::arg("radius_m") = radius_m, py::arg("alternatives") = alternatives);
  }

  std::vector<std::shared_ptr<const contracts::GroundRouteProposal>> ProposeRoutes(
      const std::string& vertiport_id, const std::string& start_id, const std::string& goal_id,
      const std::optional<std::string>& aircraft_id, std::span<const GroundObservation> observations, double radius_m,
      int limit) override {
    const py::gil_scoped_acquire lock;
    const auto offered = CallPython<py::object>(
        "propose_routes", control_.attr("propose_routes"), vertiport_id, start_id, goal_id, py::arg("aircraft_id") = aircraft_id,
        py::arg("observations") = Told(observations), py::arg("radius_m") = radius_m, py::arg("limit") = limit);
    std::vector<std::shared_ptr<const contracts::GroundRouteProposal>> proposals;
    for (const py::handle proposal : py::iter(offered)) proposals.push_back(ToProposal(proposal));
    return proposals;
  }

  // A stamp can be anything Python compares. It keeps its number for as long as the answers are equal. No number comes twice, not
  // from another adapter either: a proposal that somebody kept from an earlier run must not pass for a new one.
  [[nodiscard]] std::shared_ptr<const contracts::GroundReviewStamp> ReviewStamp(const std::string& vertiport_id) const override {
    const py::gil_scoped_acquire lock;
    if (!py::hasattr(control_, "review_stamp")) return nullptr;
    auto answer = CallPython<py::object>("review_stamp", control_.attr("review_stamp"), vertiport_id);
    if (answer.is_none()) return nullptr;
    KnownStamp& known = stamps_[vertiport_id];
    if (!known.number || !known.answer.equal(answer)) {
      auto number = std::make_shared<contracts::GroundReviewStamp>();
      number->configuration = NextNumber();
      known = {std::move(answer), std::move(number)};
    }
    return known.number;
  }

  foundation::records::OrderedMap<std::string, MovementAuthority> Authorize(std::span<const GroundRequest> requests,
                                                                            std::span<const GroundObservation> observations,
                                                                            double now_s) override {
    const py::gil_scoped_acquire lock;
    py::list asked;
    for (const GroundRequest& request : requests) asked.append(FromRequest(request));
    const py::dict answer =
        CallPython<py::object>("authorize", control_.attr("authorize"), asked, Told(observations), now_s);
    foundation::records::OrderedMap<std::string, MovementAuthority> authorities;
    for (const auto& [aircraft_id, authority] : answer) {
      authorities.Set(TakeIdentifier(aircraft_id), ToAuthority(authority));
    }
    return authorities;
  }

  void Release(const std::string& aircraft_id, const std::optional<std::string>& route_id) override {
    const py::gil_scoped_acquire lock;
    if (route_id) {
      CallPython<void>("release", control_.attr("release"), aircraft_id, *route_id);
    } else {
      CallPython<void>("release", control_.attr("release"), aircraft_id);
    }
  }

 private:
  struct KnownStamp {
    py::object answer;
    std::shared_ptr<const contracts::GroundReviewStamp> number;
  };

  [[nodiscard]] static std::int64_t NextNumber() {
    static std::atomic<std::int64_t> number{0};
    return ++number;
  }
  [[nodiscard]] static py::tuple Told(std::span<const GroundObservation> observations) {
    py::tuple told(observations.size());
    for (std::size_t i = 0; i < observations.size(); ++i) told[i] = FromObservation(observations[i]);
    return told;
  }

  py::handle control_;
  mutable std::unordered_map<std::string, KnownStamp> stamps_;  // by port
};

class PythonOperators final : public contracts::VertiportOperatorSeat {
 public:
  explicit PythonOperators(py::handle operators) : operators_(operators) {}

  [[nodiscard]] bool IsPython() const override { return true; }
  [[nodiscard]] contracts::VertiportOperatorAbilities Abilities() const override {
    const py::gil_scoped_acquire lock;
    return {!py::getattr(operators_, "recommend_arrival_gate", py::none()).is_none()};
  }

  void ResetObservations(double now_s) override { CallAt("reset_observations", now_s); }
  void Heartbeat(double now_s) override { CallAt("heartbeat", now_s); }
  void PublishAll(double now_s) override { CallAt("publish_all", now_s); }

  void ObserveOccupancy(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                        const std::optional<std::string>& occupant_id, std::optional<double> now_s) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("observe_occupancy", operators_.attr("observe_occupancy"), vertiport_id, contracts::NameOf(type), resource_id,
                     occupant_id, py::arg("now_s") = now_s);
  }

  contracts::ArrivalGateChoice RecommendArrivalGate(const std::string& vertiport_id,
                                                    std::span<const contracts::ArrivalGateOffer> offers, bool needs_charge,
                                                    bool wants_charge, int reserve_arrivals) override {
    const py::gil_scoped_acquire lock;
    py::list told;
    for (const contracts::ArrivalGateOffer& offer : offers) told.append(FromGateOffer(offer));
    const auto chosen = CallPython<py::object>("recommend_arrival_gate", operators_.attr("recommend_arrival_gate"), vertiport_id, told,
                                               py::arg("needs_charge") = needs_charge, py::arg("wants_charge") = wants_charge,
                                               py::arg("reserve_arrivals") = reserve_arrivals);
    contracts::ArrivalGateChoice choice{PlaceOf(chosen, told), {}};
    choice.service_reason = TakeIdentifier(chosen.attr("get")("service_reason"));
    return choice;
  }

  void Subscribe(std::shared_ptr<contracts::VertiportReportListener> listener) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("subscribe", operators_.attr("subscribe"),
                     py::cpp_function([listener](const std::shared_ptr<contracts::VertiportResourceReport>& report) {
                       listener->Ingest(report);
                     }));
  }

  void Reserve(const std::string& vertiport_id, ResourceType type, const std::string& resource_id, const std::string& flight_id,
               const std::optional<std::string>& expected_occupant, std::optional<std::int64_t> expected_revision,
               std::optional<double> now_s) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("reserve", operators_.attr("reserve"), vertiport_id, contracts::NameOf(type), resource_id, flight_id,
                     py::arg("expected_occupant") = expected_occupant, py::arg("expected_revision") = expected_revision,
                     py::arg("now_s") = now_s);
  }

  void ReleaseReservation(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                          const std::optional<std::string>& flight_id, std::optional<double> now_s) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("release_reservation", operators_.attr("release_reservation"), vertiport_id, contracts::NameOf(type),
                     resource_id, flight_id, py::arg("now_s") = now_s);
  }

  void OccupyReserved(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                      const std::string& flight_id, const std::string& occupant_id, std::optional<std::int64_t> expected_revision,
                      std::optional<double> now_s) override {
    const py::gil_scoped_acquire lock;
    CallPython<void>("occupy_reserved", operators_.attr("occupy_reserved"), vertiport_id, contracts::NameOf(type), resource_id,
                     flight_id, occupant_id, py::arg("expected_revision") = expected_revision, py::arg("now_s") = now_s);
  }

 private:
  void CallAt(const char* command, double now_s) {
    const py::gil_scoped_acquire lock;
    CallPython<void>(command, operators_.attr(command), now_s);
  }

  // The offer itself, or a copy of it that has more to say.
  [[nodiscard]] static std::size_t PlaceOf(const py::object& chosen, const py::list& offers) {
    const std::size_t count = offers.size();
    for (std::size_t i = 0; i < count; ++i) {
      if (chosen.is(offers[i])) return i;
    }
    for (std::size_t i = 0; i < count; ++i) {
      bool same = true;
      for (const auto& [name, value] : offers[i].cast<py::dict>()) same = same && chosen.attr("get")(name).equal(value);
      if (same) return i;
    }
    throw std::invalid_argument("recommend_arrival_gate has to choose one of the offers");
  }

  py::handle operators_;
};

}  // namespace

std::shared_ptr<contracts::GroundControlSeat> GroundControlSeatOf(py::handle given) {
  return SeatOf<contracts::GroundControlSeat, PythonGroundControl>(given);
}

std::shared_ptr<contracts::VertiportOperatorSeat> VertiportOperatorSeatOf(py::handle given) {
  return SeatOf<contracts::VertiportOperatorSeat, PythonOperators>(given);
}

}  // namespace aerodt::communication::python
