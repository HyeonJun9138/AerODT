#include "aerodt/communication/python/sdc_seats.hpp"

#include <pybind11/stl.h>

#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/communication/python/native_seat.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
namespace sdc = engine::contracts::sdc;
using foundation::records::Json;

template <typename Record>
[[nodiscard]] std::vector<Record> RecordsOf(const py::object& answer) {
  std::vector<Record> records;
  for (const py::handle item : answer) records.push_back(Record::FromRecord(ToJson(item)));
  return records;
}

[[nodiscard]] py::dict ByIdentifier(std::span<const sdc::SatelliteState> satellites) {
  py::dict states;
  for (const auto& state : satellites) states[py::str(state.id)] = FromJson(state.ToRecord());
  return states;
}

class PythonSatelliteModel final : public sdc::SatelliteModel {
 public:
  explicit PythonSatelliteModel(py::handle model) : model_(model) {}
  sdc::SatelliteState State(const std::string& satellite_id, double time_s, double step_s, double load_w,
                            double battery_soc) override {
    const py::gil_scoped_acquire lock;
    Json record = CallPython<Json>("state", model_.attr("state"), satellite_id, time_s, step_s, load_w, battery_soc);
    // What was asked need not be said again.
    for (const auto& [key, asked] : {Json::Member{"id", satellite_id}, {"time_s", time_s}, {"load_w", load_w}}) {
      if (!record.Contains(key)) record.Set(key, asked);
    }
    return sdc::SatelliteState::FromRecord(record);
  }

 private:
  py::handle model_;
};

class PythonCommunicationModel final : public sdc::CommunicationModel {
 public:
  explicit PythonCommunicationModel(py::handle model) : model_(model) {}
  std::vector<sdc::LinkState> Links(double time_s, std::span<const sdc::SatelliteState> satellites) override {
    const py::gil_scoped_acquire lock;
    return RecordsOf<sdc::LinkState>(CallPython<py::object>("links", model_.attr("links"), time_s, ByIdentifier(satellites)));
  }
  std::optional<double> NextGroundContactS(const std::string& satellite_id, double time_s) override {
    const py::gil_scoped_acquire lock;
    return CallPython<std::optional<double>>("next_ground_contact_s", model_.attr("next_ground_contact_s"), satellite_id,
                                             time_s);
  }
  std::vector<Pair> Pairs() const override {
    const py::gil_scoped_acquire lock;
    return model_.attr("pairs").cast<std::vector<Pair>>();
  }

 private:
  py::handle model_;
};

class PythonObservationModel final : public sdc::ObservationModel {
 public:
  explicit PythonObservationModel(py::handle model) : model_(model) {}
  std::vector<sdc::Scene> Scenes(double time_s, double step_s, std::span<const sdc::SatelliteState> satellites) override {
    const py::gil_scoped_acquire lock;
    return RecordsOf<sdc::Scene>(
        CallPython<py::object>("scenes", model_.attr("scenes"), time_s, step_s, ByIdentifier(satellites)));
  }

 private:
  py::handle model_;
};

class PythonResourceModel final : public sdc::ResourceModel {
 public:
  explicit PythonResourceModel(py::handle model) : model_(model) {}
  sdc::Capacity CapacityOf(const std::string& satellite_id) override {
    const py::gil_scoped_acquire lock;
    return sdc::Capacity::FromRecord(CallPython<Json>("capacity", model_.attr("capacity"), satellite_id));
  }

 private:
  py::handle model_;
};

class PythonMissionExecutionModel final : public sdc::MissionExecutionModel {
 public:
  explicit PythonMissionExecutionModel(py::handle model) : model_(model) {}
  double AnalysisSeconds(const std::string& satellite_id, double size_mb) override {
    const py::gil_scoped_acquire lock;
    return CallPython<double>("analysis_seconds", model_.attr("analysis_seconds"), satellite_id, size_mb);
  }
  double TransferMegabytes(const sdc::LinkState& link, double step_s) override {
    const py::gil_scoped_acquire lock;
    return CallPython<double>("transfer_megabytes", model_.attr("transfer_megabytes"), FromJson(link.ToRecord()), step_s);
  }
  double LoadW(bool computing, bool transmitting) override {
    const py::gil_scoped_acquire lock;
    return CallPython<double>("load_w", model_.attr("load_w"), computing, transmitting);
  }

 private:
  py::handle model_;
};

class PythonOperatingFunctions final : public sdc::OperatingFunctions {
 public:
  explicit PythonOperatingFunctions(py::handle functions) : functions_(functions) {}
  std::vector<sdc::Command> Decide(const sdc::SatelliteView& view) override {
    const py::gil_scoped_acquire lock;
    const auto answer = CallPython<py::object>("decide", functions_.attr("decide"), FromJson(view.ToRecord()));
    return CommandsOf(answer).value_or(std::vector<sdc::Command>());
  }

 private:
  py::handle functions_;
};

}  // namespace

std::optional<std::vector<sdc::Command>> CommandsOf(py::handle answer) {
  if (!py::isinstance<py::list>(answer) && !py::isinstance<py::tuple>(answer)) return std::nullopt;
  std::vector<sdc::Command> commands;
  for (const py::handle item : answer)
    commands.push_back(sdc::Command::FromRecord(py::isinstance<py::dict>(item) ? ToJson(item) : Json()));
  return commands;
}

std::shared_ptr<sdc::SatelliteModel> SatelliteModelOf(py::handle given) {
  return SeatOf<sdc::SatelliteModel, PythonSatelliteModel>(given);
}

std::shared_ptr<sdc::CommunicationModel> CommunicationModelOf(py::handle given) {
  return SeatOf<sdc::CommunicationModel, PythonCommunicationModel>(given);
}

std::shared_ptr<sdc::ObservationModel> ObservationModelOf(py::handle given) {
  return SeatOf<sdc::ObservationModel, PythonObservationModel>(given);
}

std::shared_ptr<sdc::ResourceModel> ResourceModelOf(py::handle given) {
  return SeatOf<sdc::ResourceModel, PythonResourceModel>(given);
}

std::shared_ptr<sdc::MissionExecutionModel> MissionExecutionModelOf(py::handle given) {
  return SeatOf<sdc::MissionExecutionModel, PythonMissionExecutionModel>(given);
}

std::shared_ptr<sdc::OperatingFunctions> OperatingFunctionsOf(py::handle given) {
  return SeatOf<sdc::OperatingFunctions, PythonOperatingFunctions>(given);
}

}  // namespace aerodt::communication::python
