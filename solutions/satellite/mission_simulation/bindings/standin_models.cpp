#include "aerodt/solutions/satellite/mission_simulation/standin_models.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"

namespace simulation = aerodt::solutions::satellite::mission_simulation;
namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::foundation::records::Json;

namespace {

using MemberRow = std::tuple<std::string, std::int64_t, std::int64_t, simulation::Orbit>;  // id, plane, slot, orbit

[[nodiscard]] std::vector<simulation::Member> MembersOf(const std::vector<MemberRow>& rows) {
  std::vector<simulation::Member> members;
  members.reserve(rows.size());
  for (const auto& [id, plane, slot, orbit] : rows) members.push_back({id, plane, slot, orbit});
  return members;
}

template <typename Item>
[[nodiscard]] std::vector<Item> ItemsOf(const Json& records) {
  std::vector<Item> items;
  for (const Json& record : records.AsList()) items.push_back(Item::FromRecord(record));
  return items;
}

// Scenes are drawn from the text of the seed, and Python knows the text of any seed.
[[nodiscard]] std::string SeedText(const py::handle& seed) { return py::str(seed); }

[[nodiscard]] simulation::MissionParameters MissionOf(const Json& record) {
  // The time after which a transfer is given up is the run's business.
  return {record.At("analysis_s_per_mb").AsReal(), record.RealOr("transfer_timeout_s", 0.0)};
}

}  // namespace

AERODT_PYTHON_BINDING(standin_models, "sdc", "orbit") {
  using simulation::StandInCommunicationModel;
  using simulation::StandInMissionExecutionModel;
  using simulation::StandInObservationModel;
  using simulation::StandInResourceModel;
  using simulation::StandInSatelliteModel;

  // The questions themselves (`state`, `links`, `scenes` ...) are those of the seats: engine/contracts/bindings/sdc.cpp.
  py::class_<StandInSatelliteModel, sdc::SatelliteModel, std::shared_ptr<StandInSatelliteModel>>(module,
                                                                                                 "StandInSatelliteModel")
      .def(py::init([](const std::vector<MemberRow>& members, double epoch_unix_s, const Json& power) {
             return std::make_shared<StandInSatelliteModel>(MembersOf(members), epoch_unix_s,
                                                            simulation::PowerParameters::FromRecord(power));
           }),
           py::arg("members"), py::arg("epoch_unix_s"), py::arg("power"));

  py::class_<StandInCommunicationModel, sdc::CommunicationModel, std::shared_ptr<StandInCommunicationModel>>(
      module, "StandInCommunicationModel")
      .def(py::init([](const std::vector<MemberRow>& members, const Json& stations, double epoch_unix_s,
                       const Json& parameters) {
             return std::make_shared<StandInCommunicationModel>(MembersOf(members), ItemsOf<simulation::Station>(stations),
                                                                epoch_unix_s,
                                                                simulation::CommunicationParameters::FromRecord(parameters));
           }),
           py::arg("members"), py::arg("stations"), py::arg("epoch_unix_s"), py::arg("parameters"))
      .def(
          "next_ground_contact_s",
          [](StandInCommunicationModel& self, const std::string& satellite_id, double time_s, double horizon_s, double step_s) {
            return self.NextGroundContactS(satellite_id, time_s, horizon_s, step_s);
          },
          py::arg("satellite_id"), py::arg("time_s"), py::arg("horizon_s") = StandInCommunicationModel::kHorizonS,
          py::arg("step_s") = StandInCommunicationModel::kSearchStepS);

  py::class_<StandInObservationModel, sdc::ObservationModel, std::shared_ptr<StandInObservationModel>>(
      module, "StandInObservationModel")
      .def(py::init([](const Json& targets, double epoch_unix_s, const Json& parameters, const py::object& seed) {
             return std::make_shared<StandInObservationModel>(ItemsOf<simulation::Target>(targets), epoch_unix_s,
                                                              simulation::ObservationParameters::FromRecord(parameters),
                                                              SeedText(seed));
           }),
           py::arg("targets"), py::arg("epoch_unix_s"), py::arg("parameters"), py::arg("seed"));

  py::class_<StandInResourceModel, sdc::ResourceModel, std::shared_ptr<StandInResourceModel>>(module, "StandInResourceModel")
      .def(py::init([](const Json& parameters) {
        return std::make_shared<StandInResourceModel>(simulation::ResourceParameters::FromRecord(parameters));
      }), py::arg("parameters"));

  py::class_<StandInMissionExecutionModel, sdc::MissionExecutionModel, std::shared_ptr<StandInMissionExecutionModel>>(
      module, "StandInMissionExecutionModel")
      .def(py::init([](const Json& mission, const Json& power) {
             return std::make_shared<StandInMissionExecutionModel>(MissionOf(mission),
                                                                   simulation::PowerParameters::FromRecord(power));
           }),
           py::arg("mission"), py::arg("power"));

  // Of the configuration only what the models are built from: the parts a run adds need not be there.
  module.def("build_models", [](const py::dict& config, const std::vector<MemberRow>& members, double epoch_unix_s) {
    const Json document = config.cast<Json>();
    simulation::Configuration configuration;
    configuration.parameters = simulation::Parameters::FromRecord(document.At("parameters"));
    configuration.stations = ItemsOf<simulation::Station>(document.At("stations"));
    configuration.targets = ItemsOf<simulation::Target>(document.At("targets"));
    configuration.scenario.epoch_unix_s = epoch_unix_s;
    configuration.scenario.seed = SeedText(config["scenario"]["seed"]);
    const auto models = simulation::BuildModels(configuration, MembersOf(members));
    py::dict seats;
    seats["satellite"] = models.satellite;
    seats["communication"] = models.communication;
    seats["observation"] = models.observation;
    seats["resource"] = models.resource;
    seats["mission_execution"] = models.mission_execution;
    return seats;
  }, py::arg("config"), py::arg("members"), py::arg("epoch_unix_s"));
}
