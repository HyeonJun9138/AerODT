#include "aerodt/solutions/aam/mission/manual_ground.hpp"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/stand_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace boarding = aerodt::models::boarding_records;
using namespace aerodt::communication::python;
using aerodt::foundation::records::Json;
using mission::AssignedStand;
using mission::CabinDoor;
using mission::GroundOperation;
using mission::GroundSample;
using mission::ManualGround;

namespace {

// `{id: {"layout": {...}}}`, read in place: the records stay the caller's own.
class PythonDrawings final : public mission::StandDrawings {
 public:
  explicit PythonDrawings(py::dict records) : records_(std::move(records)) {}

  [[nodiscard]] std::optional<mission::DrawnStand> Find(const AssignedStand& stand) const override {
    const auto layout = LayoutOf(stand);
    return layout && stand.gate ? mission::StandIn(*layout, *stand.gate) : std::nullopt;
  }
  [[nodiscard]] std::optional<aerodt::models::BoardingDeck> DeckAt(const AssignedStand& stand) const override {
    return boarding::DeckAround(LayoutOf(stand).value(), stand.gate.value());
  }
  [[nodiscard]] std::optional<mission::StandCharger> ChargerAt(const AssignedStand& stand) const override {
    return mission::ChargerIn(LayoutOf(stand).value(), stand.gate.value());
  }

  int Visit(visitproc visit, void* arg) const {
    Py_VISIT(records_.ptr());
    return 0;
  }
  void Release() { records_ = py::dict(); }

 private:
  [[nodiscard]] std::optional<PythonRecord> LayoutOf(const AssignedStand& stand) const {
    if (!stand.vertiport) return std::nullopt;
    const auto record = PythonRecord(records_).Find(*stand.vertiport);
    return record ? record->Find("layout") : std::nullopt;
  }

  py::dict records_;
};

// Keeps the plan as Python gave it; C++ has read what it needs.
class PythonGround final : public ManualGround, public HoldsPython {
 public:
  PythonGround(py::object plan, std::shared_ptr<PythonDrawings> drawings, std::vector<mission::ContactDeck> decks,
               std::optional<mission::Geodetic> origin, std::shared_ptr<const CabinDoor> door)
      : ManualGround(mission::StandPlan::FromRecord(ToJson(plan)), drawings, std::move(decks), origin, std::move(door)),
        given_plan(std::move(plan)),
        drawings_(std::move(drawings)) {}

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(given_plan.ptr());
    return drawings_->Visit(visit, arg);
  }
  void ReleasePython() override {
    given_plan = py::none();
    drawings_->Release();
  }

  py::object given_plan;

 private:
  std::shared_ptr<PythonDrawings> drawings_;
};

[[nodiscard]] std::shared_ptr<PythonGround> Create(const py::object& plan, const py::dict& records, const py::handle& decks,
                                                   const py::handle& origin, const std::string& asset) {
  return std::make_shared<PythonGround>(
      plan, std::make_shared<PythonDrawings>(records), ContactDecksOf(decks),
      Truthy(origin) ? std::optional(StartPointOf(origin)) : std::nullopt,
      std::make_shared<const CabinDoor>(CabinDoor::OfAsset(asset.empty() ? Json::Object() : Json::Parse(asset))));
}

[[nodiscard]] const GroundSample* Seen(const std::optional<GroundSample>& sample) { return sample ? &*sample : nullptr; }

[[nodiscard]] py::dict Request(PythonGround& ground, const py::handle& action, const py::handle& request_id,
                               const py::handle& sample, const py::handle& command) {
  if (!py::isinstance<py::str>(request_id)) throw py::value_error("request_id");
  const auto wanted = py::isinstance<py::str>(action) ? mission::GroundActionOf(Text(action)) : std::nullopt;
  const auto seen = GroundSampleOf(sample);
  const mission::GroundReply reply = ground.Request(wanted, std::string(Text(request_id)), Seen(seen), GroundStickOf(command));
  py::dict answer;
  answer["accepted"] = reply.accepted;
  answer["message"] = reply.message;
  return answer;
}

[[nodiscard]] py::object Snapshot(PythonGround& ground, const py::handle& sample, const py::handle& command) {
  const auto seen = GroundSampleOf(sample);
  return FromJson(Json::Parse(ground.Snapshot(Seen(seen), GroundStickOf(command)).Text()));
}

[[nodiscard]] py::tuple Eligibility(const PythonGround& ground, const py::handle& sample, const py::handle& command) {
  const auto seen = GroundSampleOf(sample);
  const mission::GroundReply reply = ground.Eligibility(Seen(seen), GroundStickOf(command));
  return py::make_tuple(reply.accepted, reply.message);
}

void NextPlan(PythonGround& ground, const py::object& plan, const py::handle& advice) {
  ground.NextPlan(mission::StandPlan::FromRecord(ToJson(plan)));
  ground.given_plan = plan;
  if (Truthy(advice)) ground.SyncPsu(StandAdviceOf(advice));
}

// The plan as it was given, with the stand PSU has assigned since.
[[nodiscard]] py::object PlanOf(const PythonGround& ground) {
  if (!ground.Reassigned()) return ground.given_plan;
  const AssignedStand& stand = ground.Plan().arrival;
  const py::object arrival = ground.given_plan.attr("get")("arrival", py::dict()).attr("copy")();
  arrival["vertiport"] = stand.vertiport;
  arrival["gate"] = stand.gate;
  arrival["fato"] = stand.fato;
  py::object plan = ground.given_plan.attr("copy")();
  plan["arrival"] = arrival;
  return plan;
}

// The procedure that goes on, for tests: live, each member as the page would get it.
void BindOperation(const py::module_& module) {
  RecordClass<GroundOperation> operation(module, "GroundOperation");
  const auto members = [](const GroundOperation& seen) { return Json::Parse(seen.Text()); };
  for (const char* const name :
       {"start_s", "position", "heading_deg", "vertiport", "gate", "door_from", "door_target", "door_motion_s", "walk",
        "door_side", "door", "crew_path", "crew_walk_s", "alighting_start_s", "alighting_end_s", "alighting_duration_s",
        "charge_requested_s", "crew_start_s", "charge_at_s", "socket", "charger_id", "crew_out_s", "release_s",
        "disconnect_s"}) {
    const auto refuse = [name] { throw py::type_error(std::string(name) + " follows from the requests"); };
    operation.Custom(
        name, [=](const GroundOperation& seen) { return members(seen).Contains(name); },
        [=](const GroundOperation& seen) { return FromJson(members(seen).At(name)); },
        [=](GroundOperation&, const py::object&) { refuse(); }, [=](GroundOperation&) { refuse(); });
  }
}

}  // namespace

AERODT_PYTHON_BINDING(manual_ground) {
  module.attr("STRAY_METRES") = mission::kStrayM;
  module.attr("NOTICE_SECONDS") = mission::kNoticeS;
  module.def(
      "distance",
      [](const std::vector<double>& a, const std::vector<double>& b) {
        return mission::MetresBetween({a.at(0), a.at(1)}, {b.at(0), b.at(1)});
      },
      py::arg("a"), py::arg("b"));
  module.def(
      "offset",
      [](const py::handle& position, double heading, double forward, double right, double height) {
        const mission::Geodetic place = mission::PlaceBeside(StartPointOf(position), heading, forward, right, height);
        return std::vector<double>{place.longitude_deg, place.latitude_deg, place.altitude_m};
      },
      py::arg("position"), py::arg("heading"), py::arg("forward"), py::arg("right"), py::arg("height") = 0.0);

  BindOperation(module);
  // A flight in C++ takes them as ManualGround, which does not lie at the start of a PythonGround: hence multiple_inheritance.
  py::class_<ManualGround, std::shared_ptr<ManualGround>>(module, "GroundProcedures");
  py::class_<PythonGround, ManualGround, std::shared_ptr<PythonGround>>(module, "ManualGround", py::multiple_inheritance(),
                                                                         CollectsCycles<PythonGround>())
      .def(py::init(&Create), py::arg("plan"), py::arg("records"), py::arg("decks"), py::arg("origin"), py::arg("asset"))
      .def("request", &Request, py::arg("action"), py::arg("request_id"), py::arg("sample"), py::arg("command"))
      .def("snapshot", &Snapshot, py::arg("sample"), py::arg("command"))
      .def("eligibility", &Eligibility, py::arg("sample"), py::arg("command"))
      .def(
          "sync_psu", [](PythonGround& ground, const py::handle& advice) { ground.SyncPsu(StandAdviceOf(advice)); },
          py::arg("advice"))
      .def("next_plan", &NextPlan, py::arg("plan"), py::arg("advice") = py::none())
      .def_property_readonly("locked", &PythonGround::Locked)
      .def_property_readonly("crew_outside", &PythonGround::CrewOutside)
      .def_property_readonly("operation", &PythonGround::Operation)
      // A flight gives the plan of its next leg this way, when C++ has read it already.
      .def_property("plan", &PlanOf, [](PythonGround& ground, py::object plan) { ground.given_plan = std::move(plan); })
      .def_property_readonly("notice", &PythonGround::Notice)
      .def_property_readonly("psu",
                             [](const PythonGround& ground) -> py::object {
                               if (!ground.GateReported()) return py::none();
                               py::dict psu;
                               psu["reported"] = *ground.GateReported();
                               return psu;
                             })
      .def_property(
          "door", [](const PythonGround& ground) { return FromJson(Json::Parse(ground.Door()->text)); },
          [](PythonGround& ground, const py::handle& door) {
            ground.SetDoor(std::make_shared<const CabinDoor>(CabinDoor::FromRecord(ToJson(door))));
          });
}
