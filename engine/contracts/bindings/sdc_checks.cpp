// The seat contract from the C++ side, for the tests: every record read and written again, and
// one question to every seat, asked the way a run asks.
#include <initializer_list>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/sdc_seats.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "aerodt/engine/contracts/sdc.hpp"

namespace python = aerodt::communication::python;
namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::OrNull;
using aerodt::foundation::records::RecordsOf;

namespace {

template <typename Record>
[[nodiscard]] Json ReadAndWritten(const Json& record) {
  return Record::FromRecord(record).ToRecord();
}

// What each seat answers. The interpreter lock is let go first, as a run does.
[[nodiscard]] Json AskEverySeat(const sdc::SimulationModels& models, const std::shared_ptr<sdc::OperatingFunctions>& functions,
                                const std::string& satellite_id, double time_s, const Json& view) {
  const auto shown = sdc::SatelliteView::FromRecord(view);
  Json answers = Json::Object();
  const py::gil_scoped_release unlocked;
  const auto state = models.satellite->State(satellite_id, time_s, 5.0, 35.0, 0.8);
  const auto links = models.communication->Links(time_s, std::span(&state, 1));
  answers.Set("state", state.ToRecord());
  answers.Set("links", RecordsOf(links));
  const auto contact_s = models.communication->NextGroundContactS(satellite_id, time_s);
  answers.Set("contact_s", OrNull(contact_s));
  Json pairs = Json::Array();
  for (const auto& [a, b] : models.communication->Pairs()) pairs.Append(Json::Array({a, b}));
  answers.Set("pairs", pairs);
  answers.Set("scenes", RecordsOf(models.observation->Scenes(time_s, 5.0, std::span(&state, 1))));
  answers.Set("capacity", models.resource->CapacityOf(satellite_id).ToRecord());
  answers.Set("analysis_s", models.mission_execution->AnalysisSeconds(satellite_id, 150.0));
  answers.Set("carried_mb", links.empty() ? Json() : Json(models.mission_execution->TransferMegabytes(links.front(), 5.0)));
  answers.Set("load_w", models.mission_execution->LoadW(true, false));
  // A run without functions of its own hands in nothing.
  answers.Set("commands", functions ? RecordsOf(functions->Decide(shown)) : Json());
  return answers;
}

// The six seats as a run holds them, with whatever Python code put there.
class SeatedRun final : public python::HoldsPython {
 public:
  SeatedRun(const py::object& satellite, const py::object& communication, const py::object& observation,
            const py::object& resource, const py::object& mission_execution, const py::object& functions) {
    satellite_.Set(satellite, python::SatelliteModelOf(satellite));
    communication_.Set(communication, python::CommunicationModelOf(communication));
    observation_.Set(observation, python::ObservationModelOf(observation));
    resource_.Set(resource, python::ResourceModelOf(resource));
    mission_execution_.Set(mission_execution, python::MissionExecutionModelOf(mission_execution));
    functions_.Set(functions, python::OperatingFunctionsOf(functions));
  }

  [[nodiscard]] Json Ask(const std::string& satellite_id, double time_s, const Json& view) const {
    const sdc::SimulationModels models{satellite_.Face(), communication_.Face(), observation_.Face(), resource_.Face(),
                                       mission_execution_.Face()};
    if (!models.satellite || !models.communication || !models.observation || !models.resource || !models.mission_execution)
      throw py::type_error("a run asks all five models");
    return AskEverySeat(models, functions_.Face(), satellite_id, time_s, view);
  }
  [[nodiscard]] py::object Functions() const { return functions_.Given(); }

  int VisitPython(visitproc visit, void* arg) const override {
    const std::initializer_list<const python::HoldsPython*> seats{&satellite_, &communication_,     &observation_,
                                                                  &resource_,  &mission_execution_, &functions_};
    for (const auto* const seat : seats) {
      if (const int stop = seat->VisitPython(visit, arg)) return stop;
    }
    return 0;
  }
  void ReleasePython() override {
    const std::initializer_list<python::HoldsPython*> seats{&satellite_, &communication_,     &observation_,
                                                            &resource_,  &mission_execution_, &functions_};
    for (auto* const seat : seats) seat->ReleasePython();
  }

 private:
  python::SeatSlot<sdc::SatelliteModel> satellite_;
  python::SeatSlot<sdc::CommunicationModel> communication_;
  python::SeatSlot<sdc::ObservationModel> observation_;
  python::SeatSlot<sdc::ResourceModel> resource_;
  python::SeatSlot<sdc::MissionExecutionModel> mission_execution_;
  python::SeatSlot<sdc::OperatingFunctions> functions_;
};

}  // namespace

AERODT_PYTHON_BINDING(sdc_checks, "sdc") {
  module.def("echo_state", &ReadAndWritten<sdc::SatelliteState>);
  module.def("echo_link", &ReadAndWritten<sdc::LinkState>);
  module.def("echo_scene", &ReadAndWritten<sdc::Scene>);
  module.def("echo_capacity", &ReadAndWritten<sdc::Capacity>);
  module.def("echo_view", &ReadAndWritten<sdc::SatelliteView>);
  // Why it is refused, the name it was given, whether it has a verdict, and the command that was read.
  module.def("echo_command", [](const Json& record) {
    const auto command = sdc::Command::FromRecord(record);
    std::optional<std::string> defect;
    if (command.defect) defect = sdc::WordOf(*command.defect);
    return std::tuple(defect, command.name, command.verdict.has_value(), command.defect ? Json() : command.ToRecord());
  });
  py::class_<SeatedRun>(module, "SeatedRun", python::CollectsCycles<SeatedRun>())
      .def(py::init<const py::object&, const py::object&, const py::object&, const py::object&, const py::object&,
                    const py::object&>(),
           py::arg("satellite"), py::arg("communication"), py::arg("observation"), py::arg("resource"),
           py::arg("mission_execution"), py::arg("functions") = py::none())
      .def("ask", &SeatedRun::Ask, py::arg("satellite_id"), py::arg("time_s"), py::arg("view"))
      .def_property_readonly("functions", &SeatedRun::Functions);
}
