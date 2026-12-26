// The words of the SDC twin and its seats for Python: whatever C++ class sits in a seat is asked
// with the plain dicts engine/contracts/sdc.py names. The other direction, a Python object in a
// seat of a C++ run, is communication/python/sdc_seats.hpp.
#include "aerodt/engine/contracts/sdc.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::communication::python::FromJson;
using aerodt::communication::python::ToJson;
using aerodt::foundation::records::Json;

namespace {

template <typename Record>
[[nodiscard]] py::list AsList(const std::vector<Record>& records) {
  py::list list(records.size());
  for (std::size_t index = 0; index < records.size(); ++index) list[index] = FromJson(records[index].ToRecord());
  return list;
}

[[nodiscard]] std::vector<sdc::SatelliteState> StatesOf(const py::dict& satellites) {
  std::vector<sdc::SatelliteState> states;
  states.reserve(satellites.size());
  for (const auto& [identifier, record] : satellites) {
    states.push_back(sdc::SatelliteState::FromRecord(ToJson(record)));
    states.back().id = identifier.cast<std::string>();
  }
  return states;
}

template <typename Enumeration>
[[nodiscard]] py::tuple WordsOf() {
  constexpr auto& words = sdc::Spelling<Enumeration>::kWords;
  py::tuple tuple(words.size());
  for (std::size_t index = 0; index < words.size(); ++index) tuple[index] = py::str(words[index].data(), words[index].size());
  return tuple;
}

}  // namespace

AERODT_PYTHON_BINDING(sdc) {
  module.attr("SOURCES") = WordsOf<sdc::Source>();
  module.attr("FUNCTIONS") = WordsOf<sdc::OperatingFunction>();
  module.attr("PRIORITIES") = WordsOf<sdc::Priority>();
  py::dict commands;
  for (const std::string_view word : sdc::Spelling<sdc::CommandKind>::kWords) {
    const auto keys = sdc::KeysOf(*sdc::Meaning<sdc::CommandKind>(word));
    commands[py::str(word.data(), word.size())] = py::tuple(py::cast(std::vector<std::string>(keys.begin(), keys.end())));
  }
  module.attr("COMMANDS") = commands;

  py::class_<sdc::SatelliteModel, std::shared_ptr<sdc::SatelliteModel>>(module, "SatelliteModel")
      .def("state", [](sdc::SatelliteModel& self, const std::string& satellite_id, double time_s, double step_s, double load_w,
                       double battery_soc) {
        return self.State(satellite_id, time_s, step_s, load_w, battery_soc).ToRecord();
      }, py::arg("satellite_id"), py::arg("time_s"), py::arg("step_s"), py::arg("load_w"), py::arg("battery_soc"));

  py::class_<sdc::CommunicationModel, std::shared_ptr<sdc::CommunicationModel>>(module, "CommunicationModel")
      .def("links", [](sdc::CommunicationModel& self, double time_s, const py::dict& satellites) {
        return AsList(self.Links(time_s, StatesOf(satellites)));
      }, py::arg("time_s"), py::arg("satellites"))
      .def("next_ground_contact_s", &sdc::CommunicationModel::NextGroundContactS, py::arg("satellite_id"), py::arg("time_s"))
      .def_property_readonly("pairs", &sdc::CommunicationModel::Pairs);

  py::class_<sdc::ObservationModel, std::shared_ptr<sdc::ObservationModel>>(module, "ObservationModel")
      .def("scenes", [](sdc::ObservationModel& self, double time_s, double step_s, const py::dict& satellites) {
        return AsList(self.Scenes(time_s, step_s, StatesOf(satellites)));
      }, py::arg("time_s"), py::arg("step_s"), py::arg("satellites"));

  py::class_<sdc::ResourceModel, std::shared_ptr<sdc::ResourceModel>>(module, "ResourceModel")
      .def(
          "capacity",
          [](sdc::ResourceModel& self, const std::string& satellite_id) { return self.CapacityOf(satellite_id).ToRecord(); },
          py::arg("satellite_id"));

  py::class_<sdc::MissionExecutionModel, std::shared_ptr<sdc::MissionExecutionModel>>(module, "MissionExecutionModel")
      .def("analysis_seconds", &sdc::MissionExecutionModel::AnalysisSeconds, py::arg("satellite_id"), py::arg("size_mb"))
      .def("transfer_megabytes", [](sdc::MissionExecutionModel& self, const Json& link, double step_s) {
        return self.TransferMegabytes(sdc::LinkState::FromRecord(link), step_s);
      }, py::arg("link"), py::arg("step_s"))
      .def("load_w", &sdc::MissionExecutionModel::LoadW, py::arg("computing"), py::arg("transmitting"));

  py::class_<sdc::OperatingFunctions, std::shared_ptr<sdc::OperatingFunctions>>(module, "OperatingFunctions")
      .def("decide", [](sdc::OperatingFunctions& self, const Json& view) {
        return AsList(self.Decide(sdc::SatelliteView::FromRecord(view)));
      }, py::arg("view"));
}
