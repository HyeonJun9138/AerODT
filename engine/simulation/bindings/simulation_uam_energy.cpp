#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/engine/simulation/simulation_uam_energy.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::records::Json;
using models::EnergyProfile;
using models::FlightStage;
using simulation::BatteryLevel;
using simulation::BatteryState;
using simulation::ChargingConnection;

namespace {

// What DemandKw needs of a profile. A parked aircraft needs nothing.
[[nodiscard]] EnergyProfile DemandProfile(const py::handle& given, const py::handle& phase, FlightStage stage) {
  static const python::NumberField<EnergyProfile> kPack[] = {
      {python::Key("capacity_kwh"), &EnergyProfile::capacity_kwh},
      {python::Key("reference_capacity_kwh"), &EnergyProfile::reference_capacity_kwh}};
  static const python::NumberField<EnergyProfile> kAirframe[] = {
      {python::Key("auxiliary_kw"), &EnergyProfile::auxiliary_kw},
      {python::Key("reference_mass_kg"), &EnergyProfile::reference_mass_kg},
      {python::Key("passenger_mass_kg"), &EnergyProfile::passenger_mass_kg},
      {python::Key("reference_passengers"), &EnergyProfile::reference_passengers},
      {python::Key("reference_cruise_mps"), &EnergyProfile::reference_cruise_mps}};
  static const python::Key kPower("power_kw"), kHold("hold");
  EnergyProfile profile;
  if (stage == FlightStage::kParked) return profile;
  python::ReadNumbers(given, kPack, profile);
  const py::object power = python::Field(given, kPower);
  profile.stage_power_kw.fill(python::Real(python::Field(power, kHold)));
  if (const py::object own = power.attr("get")(phase); !own.is_none()) {
    profile.stage_power_kw[static_cast<std::size_t>(stage)] = python::Real(own);
  }
  python::ReadNumbers(given, kAirframe, profile);
  return profile;
}

[[nodiscard]] BatteryState MadeOf(const py::dict& given, double soc_pct) {
  return BatteryState(std::make_shared<const EnergyProfile>(EnergyProfile::FromRecord(given.cast<Json>())), soc_pct);
}

[[nodiscard]] std::optional<FlightStage> KnownStage(const std::optional<std::string>& name) {
  if (!name) return std::nullopt;
  const FlightStage stage = models::StageOf(*name);
  if (stage == FlightStage::kOther) throw std::invalid_argument("unknown stage of a flight: '" + *name + "'");
  return stage;
}

[[nodiscard]] py::frozenset WarnedLevels(const BatteryState& battery) {
  py::set names;
  for (const BatteryLevel level : {BatteryLevel::kLow, BatteryLevel::kCritical, BatteryLevel::kDepleted}) {
    if (battery.IsWarned(level)) names.add(simulation::NameOf(level));
  }
  return py::frozenset(names);
}

}  // namespace

AERODT_PYTHON_BINDING(simulation_uam_energy) {
  module.def("demand_kw", [](const py::object& profile, const py::object& phase, double speed_mps, double climb_mps,
                             double tilt_deg, double passengers) {
    const FlightStage stage = PyUnicode_Check(phase.ptr()) ? models::StageOf(python::Text(phase)) : FlightStage::kOther;
    return simulation::DemandKw(DemandProfile(profile, phase, stage), stage, speed_mps, climb_mps, tilt_deg, passengers);
  }, py::arg("profile"), py::arg("phase"), py::arg("speed_mps"), py::arg("climb_mps"), py::arg("tilt_deg"),
             py::arg("passengers"));

  // Shared, so that an aircraft made in C++ can hand out the very battery it holds.
  py::class_<BatteryState, std::shared_ptr<BatteryState>> type(module, "BatteryState",
                                                               "The battery of one aircraft through a day.");
  type.def(py::init(&MadeOf), py::arg("profile"), py::arg("soc_pct") = 100)
      .def("discharge", &BatteryState::Discharge, py::arg("power_kw"), py::arg("seconds"))
      .def("charge", &BatteryState::Charge, py::arg("seconds"))
      .def("snapshot", &BatteryState::Snapshot)
      .def("__copy__", [](const BatteryState& battery) { return battery; })
      .def("__deepcopy__", [](const BatteryState& battery, const py::dict&) { return battery; }, "The profile stays shared.")
      .def_property_readonly("profile", [](const BatteryState& battery) {
        return python::SharedFace(battery.profile, [&] { return py::cast(battery.profile->record); });
      }, "The profile it was made with, always the same dict; a change in it changes nothing.")
      .def_property("charge_state", [](const BatteryState& battery) {
        return simulation::NameOf(battery.charge_state);
      }, [](BatteryState& battery, std::string_view name) { battery.charge_state = simulation::ChargeStateOf(name); })
      .def_property("connection", [](const BatteryState& battery) {
        return python::SharedFace(battery.connection, [&] { return py::cast(battery.connection->ToRecord()); });
      }, [](BatteryState& battery, const Json& record) {
        if (record.IsNull()) {
          battery.connection = nullptr;
        } else {
          battery.connection = std::make_shared<const ChargingConnection>(ChargingConnection::FromRecord(record));
        }
      }, "Where it is plugged in, always the same dict: another connection is set as a whole.")
      .def_property("last_phase", [](const BatteryState& battery) {
        return battery.last_stage ? std::optional(models::NameOf(*battery.last_stage)) : std::nullopt;
      }, [](BatteryState& battery, const std::optional<std::string>& name) { battery.last_stage = KnownStage(name); })
      .def_property("warned", &WarnedLevels, [](BatteryState& battery, const py::iterable& names) {
        BatteryState warned = battery;  // an unknown name changes nothing
        warned.ClearWarnings();
        for (const py::handle name : names) warned.SetWarned(simulation::BatteryLevelOf(name.cast<std::string>()));
        battery = std::move(warned);
      }, "The levels this flight was warned about: set it, the answer is a copy.");
  // The engine reads these at every tick.
  python::DefineAttribute(type, "soc_pct", &BatteryState::soc_pct);
  python::DefineAttribute(type, "used_kwh", &BatteryState::used_kwh);
  python::DefineAttribute(type, "charged_kwh", &BatteryState::charged_kwh);
  python::DefineAttribute(type, "grid_kwh", &BatteryState::grid_kwh);
  python::DefineAttribute(type, "deficit_kwh", &BatteryState::deficit_kwh);
  python::DefineAttribute(type, "power_kw", &BatteryState::power_kw);
  python::DefineAttribute(type, "charge_power_kw", &BatteryState::charge_power_kw);
  python::DefineAttribute(type, "parked_at", &BatteryState::parked_at_s);
  python::DefineAttribute(type, "flight_id", &BatteryState::flight_id);
  python::DefineAttribute(type, "last_sample_s", &BatteryState::last_sample_s);
  python::DefineAttribute(type, "flight_start_used", &BatteryState::flight_start_used_kwh);
  python::DefineAttribute(type, "flight_start_deficit", &BatteryState::flight_start_deficit_kwh);
  python::DefineAttribute(type, "flight_start_charged", &BatteryState::flight_start_charged_kwh);
  python::DefineAttribute(type, "flight_start_grid", &BatteryState::flight_start_grid_kwh);
}
