// The records of a flying day as the Python around them knows them: `aircraft.hold['fix']`,
// `aircraft.instruction.get('action')`, `engine.events[-1]['kind']`. An aircraft has attributes; everything that hangs on it
// reads and writes like a dict, and a dict given in its place becomes a new record.
#include "aerodt/engine/simulation/scenario_state.hpp"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/engine_casters.hpp"
#include "aerodt/communication/python/ground_records.hpp"
#include "aerodt/communication/python/kept_objects.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/loose_object.hpp"
#include "aerodt/communication/python/map_view.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/route_casters.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "psu_casters.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using python::DefineAnswer;
using python::DefineAttribute;
using python::DefineKept;
using python::DefineKeptList;
using python::RecordClass;
using python::detail::MemberFrom;
using simulation::Aircraft;
using simulation::ArrivalReview;
using simulation::BatteryState;
using simulation::DepartureDecision;
using simulation::EntryBooking;
using simulation::GroundJob;
using simulation::Hold;
using simulation::Instruction;
using simulation::LogLine;
using simulation::PreparedDeparture;
using simulation::SkidTransfer;
using simulation::TaxiGrant;
using simulation::TrailPoint;
using simulation::Unloading;

namespace {

// A member that nobody edits: Python writes a dict and gets a dict, the same one as long as the member stays.
template <typename Owner, typename Value>
void DefineTold(RecordClass<Owner>& record, const char* name, simulation::PartPtr<const Value> Owner::* member) {
  record.Custom(
      name, [member](const Owner& owner) { return owner.*member != nullptr; },
      [member](const Owner& owner) {
        const auto& value = owner.*member;
        return python::SharedFace(value, [&] { return python::FromJson(value->ToRecord()); });
      },
      [member](Owner& owner, const py::object& given) {
        owner.*member = given.is_none() ? nullptr : std::make_shared<const Value>(Value::FromRecord(python::ToJson(given)));
      },
      [member](Owner& owner) { (owner.*member).reset(); });
}

template <typename Record>
[[nodiscard]] bool Always(const Record&) {
  return true;
}

// ---- an aircraft on the ground -----------------------------------------------------------------

void DefineGroundJob(const py::module_& module) {
  python::BindTable<SkidTransfer>(module, "CarrierTable");
  RecordClass<GroundJob>(module, "GroundJob")
      .Field("route_id", &GroundJob::route_id)
      .Field("distance_m", &GroundJob::distance_m)
      .Custom("path_m", &Always<GroundJob>,
              [](const GroundJob& job) -> py::object {  // the ground control finds a route again by this very tuple
                if (!job.Geometry()) return py::tuple();
                return python::SharedFace(job.Geometry(), [&] { return python::FromPoints(job.path_m); });
              },
              [](GroundJob& job, py::object path) {
                job.SetPath(py::len(path) == 0 ? std::vector<models::GroundPoint>() : python::TakePath(path));
              },
              [](GroundJob& job) { job.SetPath({}); })
      .Field("length_m", &GroundJob::length_m)
      .Field("ready_s", &GroundJob::ready_s)
      .Field("end_s", &GroundJob::end_s)
      .Field("wait_s", &GroundJob::wait_s)
      .Field("requested_s", &GroundJob::requested_s)
      .Field("vertiport", &GroundJob::vertiport)
      .Custom("authority", &Always<GroundJob>,
              [](const GroundJob& job) { return job.authority ? python::FromAuthority(*job.authority) : py::none(); },
              [](GroundJob& job, const py::object& given) {
                job.authority = given.is_none() ? std::nullopt : std::optional(python::ToAuthority(given));
              },
              [](GroundJob& job) { job.authority.reset(); })
      .Optional("carrier_gate", &GroundJob::carrier_gate)
      .Optional("carrier_wait_s", &GroundJob::carrier_wait_s)
      .Optional("boarding_s", &GroundJob::boarding_s)
      .Custom("taxi_grant", [](const GroundJob& job) { return job.taxi_asked; },
              [](const GroundJob& job) { return py::cast(job.taxi_grant); },
              [](GroundJob& job, const py::object& given) {
                job.taxi_grant = MemberFrom<std::optional<TaxiGrant>>("taxi_grant", given);
                job.taxi_asked = true;
              },
              [](GroundJob& job) {
                job.taxi_grant.reset();
                job.taxi_asked = false;
              })
      .Shared("candidates", &GroundJob::candidates)
      .Optional("equipment", &GroundJob::equipment)
      .Shared("carrier", &GroundJob::carrier)
      .Optional("carrier_assigned_s", &GroundJob::carrier_assigned_s);

  RecordClass<Unloading>(module, "Unloading")
      .Field("from_s", &Unloading::from_s)
      .Field("duration_s", &Unloading::duration_s)
      .Field("count", &Unloading::count)
      .Field("flight_id", &Unloading::flight_id)
      .Field("vertiport", &Unloading::vertiport)
      .Field("stand", &Unloading::stand)
      .Custom("schedule", &Always<Unloading>, [](const Unloading& unloading) { return python::FromWalk(unloading.schedule); },
              [](Unloading& unloading, const py::object& given) { unloading.schedule = python::ToWalk(given); },
              [](Unloading& unloading) { unloading.schedule.reset(); });
}

// ---- in the air --------------------------------------------------------------------------------

void DefineHold(const py::module_& module) {
  RecordClass<Hold>(module, "Hold")
      .Optional("fix", &Hold::fix)
      .Field("slot", &Hold::slot)
      .Field("entered_s", &Hold::entered_s)
      .Optional("separation_checked_s", &Hold::separation_checked_s)
      .Flag("separation", &Hold::separation)
      .Flag("psu_queue", &Hold::psu_queue)
      .Flag("manual", &Hold::manual)
      .Optional("rejoin", &Hold::rejoin)
      .Optional("seconds", &Hold::seconds)
      .Custom("sequence", [](const Hold& hold) { return hold.seconds.has_value(); },
              [](const Hold& hold) { return py::cast(hold.sequence); },
              [](Hold& hold, const py::object& given) {
                hold.sequence = MemberFrom<std::optional<std::int64_t>>("sequence", given);
              },
              [](Hold& hold) { hold.sequence.reset(); });
}

void DefineInstruction(const py::module_& module) {
  RecordClass<Instruction> record(module, "Instruction");
  record.Optional("action", &Instruction::action)
      .Optional("right_m", &Instruction::right_m)
      .Optional("speed_factor", &Instruction::speed_factor)
      .Optional("traffic_id", &Instruction::traffic_id)
      .Optional("cpa_s", &Instruction::cpa_s)
      .Optional("miss_m", &Instruction::miss_m)
      .Optional("observed_s", &Instruction::observed_s)
      .Optional("reason", &Instruction::reason);
  DefineTold(record, "traffic_order", &Instruction::traffic_order);
  DefineTold(record, "arrival_readback", &Instruction::arrival_readback);
  record.Optional("blocked_by", &Instruction::blocked_by)
      .Optional("merge_traffic", &Instruction::merge_traffic)
      .Optional("entry_s", &Instruction::entry_s)
      .Optional("ready_s", &Instruction::ready_s)
      .Optional("soc_pct", &Instruction::soc_pct)
      .Optional("required_soc_pct", &Instruction::required_soc_pct)
      .Optional("charge_state", &Instruction::charge_state)
      .Optional("stop_distance_m", &Instruction::stop_distance_m)
      .Optional("distance_m", &Instruction::distance_m)
      .Optional("wait_seconds", &Instruction::wait_seconds)
      .Optional("route_id", &Instruction::route_id)
      .Optional("updated_s", &Instruction::updated_s)
      .Optional("clearance", &Instruction::clearance)
      .Custom("clearance_reason", [](const Instruction& told) { return told.clearance.has_value(); },
              [](const Instruction& told) { return py::cast(told.clearance_reason); },
              [](Instruction& told, const py::object& given) {
                told.clearance_reason = MemberFrom<std::optional<std::string>>("clearance_reason", given);
              },
              [](Instruction& told) { told.clearance_reason.reset(); })
      .Optional("holding_slot", &Instruction::holding_slot)
      .Optional("holding_target", &Instruction::holding_target)
      .Optional("holding_state", &Instruction::holding_state)
      .Others(&Instruction::others);
}

// ---- before a departure and on the way in ------------------------------------------------------

// What psu_sequencing.py answers. Who stood in the way is not in the record: a departure that is prepared has nobody.
[[nodiscard]] py::object FromDecision(const std::optional<DepartureDecision>& decision) {
  if (!decision) return py::none();
  const py::object made = py::module_::import("engine.simulation.psu_sequencing").attr("DepartureDecision");
  return made(decision->state, decision->reason, py::arg("clearance") = decision->clearance);
}
[[nodiscard]] std::optional<DepartureDecision> ToDecision(const py::object& given) {
  if (given.is_none()) return std::nullopt;
  return DepartureDecision{.state = given.attr("state").cast<simulation::PermitState>(),
                           .reason = given.attr("reason").cast<std::string>(),
                           .clearance = given.attr("clearance").cast<simulation::Permit>()};
}

// A map that belongs to a review and is written by whoever has it.
template <typename Pointer>
void DefineOwnMap(RecordClass<ArrivalReview>& record, const char* name, Pointer ArrivalReview::* member,
                  const std::shared_ptr<typename Pointer::element_type>& at_first) {
  using Map = typename Pointer::element_type;
  record.Custom(
      name, [member](const ArrivalReview& review) { return review.*member != nullptr; },
      [member](const ArrivalReview& review) { return py::cast(python::MapView<Map>(review.*member)); },
      [member](ArrivalReview& review, const py::object& given) {
        auto map = std::make_shared<Map>();
        python::detail::FillFrom(*map, given);
        review.*member = std::move(map);
      },
      [member, at_first](ArrivalReview& review) { review.*member = at_first ? std::make_shared<Map>(*at_first) : nullptr; },
      [member](ArrivalReview& copy, const py::dict&) {
        if (copy.*member) copy.*member = std::make_shared<Map>(*(copy.*member));
      });
}

void DefineIntentions(const py::module_& module) {
  RecordClass<EntryBooking>(module, "EntryBooking")
      .Field("key", &EntryBooking::key)
      .Field("entry_s", &EntryBooking::entry_s)
      .Field("departure_s", &EntryBooking::departure_s)
      .Optional("landing_offset_s", &EntryBooking::landing_offset_s);

  RecordClass<PreparedDeparture>(module, "PreparedDeparture")
      .SharedOrNone("aircraft", &PreparedDeparture::aircraft)
      .SharedOrNone("flight", &PreparedDeparture::flight)
      .SharedOrNone("route", &PreparedDeparture::route)
      .SharedOrNone("base_route", &PreparedDeparture::base_route)
      .Nullable("pad", &PreparedDeparture::pad)
      .Custom("authority", &Always<PreparedDeparture>,
              [](const PreparedDeparture& prepared) { return FromDecision(prepared.authority); },
              [](PreparedDeparture& prepared, const py::object& given) { prepared.authority = ToDecision(given); },
              [](PreparedDeparture& prepared) { prepared.authority.reset(); })
      .SharedOrNone("waiting", &PreparedDeparture::waiting)
      .Field("waiting_created", &PreparedDeparture::waiting_created)
      .Field("terminal_created", &PreparedDeparture::terminal_created);

  python::BindMap<ArrivalReview::Routes>(module, "ReviewedRoutes");
  python::BindMap<ArrivalReview::GroundGeometry>(module, "ReviewedGeometry");
  RecordClass<ArrivalReview> review(module, "ArrivalReview");
  review.Field("next_s", &ArrivalReview::next_s);
  DefineOwnMap(review, "routes", &ArrivalReview::routes, ArrivalReview().routes);
  DefineOwnMap(review, "ground_geometry", &ArrivalReview::ground_geometry, ArrivalReview().ground_geometry);
}

// ---- the aircraft ------------------------------------------------------------------------------

[[nodiscard]] std::shared_ptr<BatteryState> PackOf(const py::object& seats) {
  const py::object profile = py::module_::import("models.uam_energy").attr("energy_profile")(seats);
  const py::object battery = py::module_::import("engine.simulation.uam_energy").attr("BatteryState")(profile);
  return battery.cast<std::shared_ptr<BatteryState>>();
}

// The stand-in of a test (types.SimpleNamespace): the names it does not have keep the value they start with. Whether an
// aircraft is in the air follows from its phase, so a stand-in may say so only where that is true; one without a phase flies
// in cruise.
[[nodiscard]] std::shared_ptr<Aircraft> MadeOfLoose(const python::LooseObject& loose) {
  const py::dict names = loose.given.attr("__dict__");
  auto aircraft = std::make_shared<Aircraft>(models::FleetRow{}, PackOf(names.attr("get")("seats", 4)));
  const py::object face = py::cast(aircraft);
  const py::object airborne = names.attr("get")("airborne");
  if (python::Truthy(airborne) && !names.contains("phase")) aircraft->phase = "cruise";
  for (const auto& [name, value] : names) {
    if (!py::str("airborne").equal(name)) py::setattr(face, name, value);
  }
  if (!airborne.is_none() && !airborne.equal(face.attr("airborne"))) {
    throw py::type_error("whether an aircraft is airborne follows from its phase");
  }
  return aircraft;
}

// From a row of the schedule, `schedule['aircraft'][0]`.
[[nodiscard]] std::shared_ptr<Aircraft> MadeOf(const py::object& row) {
  static const python::Key kSeats("seats"), kAircraft("aircraft_id"), kAsset("asset_id"), kType("type_id"), kHome("home"),
      kStand("stand"), kFlights("flights");
  const auto text = [&row](const char* name, const python::Key& key) {
    return MemberFrom<std::string>(name, python::Field(row, key));
  };
  models::FleetRow fleet;
  fleet.seats = MemberFrom<std::int64_t>("seats", python::Field(row, kSeats));
  fleet.aircraft_id = text("aircraft_id", kAircraft);
  if (const py::object asset = python::FieldIf(row, kAsset)) fleet.asset_id = MemberFrom<std::string>("asset_id", asset);
  fleet.type_id = text("type_id", kType);
  fleet.home = text("home", kHome);
  fleet.stand = text("stand", kStand);
  fleet.flights = MemberFrom<std::vector<std::string>>("flights", python::Field(row, kFlights));
  return std::make_shared<Aircraft>(fleet, PackOf(py::int_(fleet.seats)));
}

void DefineAircraft(const py::module_& module) {
  python::BindList<std::string>(module, "TextList");
  python::BindList<TrailPoint>(module, "Trail");

  py::class_<Aircraft, std::shared_ptr<Aircraft>> type(module, "Aircraft", python::KeepsObjects<Aircraft>(),
                                                       "One airframe through the day: where it is and what it is doing.");
  type.def(py::init(&MadeOfLoose))
      .def(py::init(&MadeOf), py::arg("record"))
      .def("place", [](Aircraft& aircraft, double latitude, double longitude, double altitude, std::optional<double> heading,
                       std::optional<double> step) { aircraft.Place({latitude, longitude, altitude}, heading, step); },
           py::arg("latitude"), py::arg("longitude"), py::arg("altitude"), py::arg("heading") = py::none(),
           py::arg("step") = py::none(),
           "`step`: how long it took to get here, which turns two heights into a rate. Without it this is no motion.")
      .def("remember", &Aircraft::Remember, py::arg("now"), "Keep this position on the track of the flight being flown.")
      .def("reset", &Aircraft::Reset, py::arg("energy").none(false), py::arg("opens_s"),
           "Everything but its names, as it stands at the opening of the day.")
      .def_property("battery_pct", [](const Aircraft& aircraft) { return aircraft.energy->soc_pct; },
                    [](Aircraft& aircraft, double percent) {
                      using aerodt::foundation::numeric::ClampOf;
                      aircraft.energy->soc_pct = ClampOf(percent, 0.0, 100.0);
                    });
  using python::Access;
  DefineAttribute(type, "aircraft_id", &Aircraft::aircraft_id);
  DefineAttribute(type, "seats", &Aircraft::seats);
  DefineAttribute(type, "seat_class", &Aircraft::seat_class);
  DefineAttribute(type, "asset_id", &Aircraft::asset_id);
  DefineAttribute(type, "type_id", &Aircraft::type_id);
  DefineAttribute(type, "label", &Aircraft::label);
  DefineAttribute(type, "vertiport", &Aircraft::vertiport);
  DefineAttribute(type, "stand", &Aircraft::stand);
  DefineAttribute(type, "latitude", &Aircraft::latitude);
  DefineAttribute(type, "longitude", &Aircraft::longitude);
  DefineAttribute(type, "altitude", &Aircraft::altitude);
  DefineAttribute(type, "heading", &Aircraft::heading);
  DefineAttribute(type, "phase", &Aircraft::phase);
  DefineKept(type, "flight", &Aircraft::flight);
  DefineKept(type, "route", &Aircraft::route);
  DefineAttribute(type, "index", &Aircraft::index);
  DefineAttribute(type, "elapsed", &Aircraft::elapsed);
  DefineAttribute(type, "ready_s", &Aircraft::ready_s);
  DefineKeptList(type, "flights", &Aircraft::flights);
  DefineAttribute(type, "next_flight", &Aircraft::next_flight);
  DefineKept(type, "clearance", &Aircraft::clearance);
  DefineKept(type, "hold", &Aircraft::hold);
  DefineAttribute(type, "hold_seconds", &Aircraft::hold_seconds);
  DefineAttribute(type, "completed", &Aircraft::completed);
  DefineAttribute(type, "cancelled", &Aircraft::cancelled);
  DefineKept(type, "energy", &Aircraft::energy, Access::kNeverNone);
  DefineAttribute(type, "passengers", &Aircraft::passengers);
  DefineAttribute(type, "speed_mps", &Aircraft::speed_mps);
  DefineAttribute(type, "climb_mps", &Aircraft::climb_mps);
  DefineAttribute(type, "placed_altitude", &Aircraft::placed_altitude);
  DefineAttribute(type, "hold_slot", &Aircraft::hold_slot);
  DefineKept(type, "telemetry", &Aircraft::telemetry, Access::kNeverNone);
  DefineAttribute(type, "pilot_active", &Aircraft::pilot_active);
  DefineAttribute(type, "external", &Aircraft::external);
  DefineAttribute(type, "failed", &Aircraft::failed);
  DefineKeptList(type, "trail", &Aircraft::trail);
  DefineAttribute(type, "trail_flight", &Aircraft::trail_flight);
  DefineKept(type, "unloading", &Aircraft::unloading);
  DefineAttribute(type, "departed_s", &Aircraft::departed_s);
  DefineKept(type, "instruction", &Aircraft::instruction, Access::kNeverNone);
  DefineKept(type, "ground", &Aircraft::ground);
  DefineAttribute(type, "gate_revision", &Aircraft::gate_revision);
  DefineAnswer(type, "airborne", &Aircraft::IsAirborne);
  DefineAnswer(type, "finished", &Aircraft::IsFinished);
  py::implicitly_convertible<python::LooseObject, Aircraft>();
}

}  // namespace

AERODT_PYTHON_BINDING(scenario_state, "flight_schedule", "mission_phases", "psu_permits", "holding_queue", "pilot_vehicle",
                      "simulation_uam_energy", "ground_operations", "ground_routes", "skid_transport") {
  DefineHold(module);
  DefineInstruction(module);
  DefineGroundJob(module);
  DefineIntentions(module);
  DefineAircraft(module);

  python::BindList<LogLine>(module, "LogLines");
  module.def("log_lines", [](const py::object& given) {
    const auto lines = std::make_shared<std::vector<LogLine>>(python::ItemsFrom<LogLine>(given));
    return python::ListView<LogLine>(lines, lines.get());
  }, py::arg("given") = py::tuple(), "A list of events: each line is one dict that stays as it was written.");
}
