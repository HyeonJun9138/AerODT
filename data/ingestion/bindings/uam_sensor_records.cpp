#include "aerodt/data/ingestion/uam_sensor_records.hpp"

#include <map>
#include <optional>
#include <string>

#include "aerodt/communication/python/received_sensors.hpp"

namespace contracts = aerodt::engine::contracts;
namespace ingestion = aerodt::data::ingestion;
namespace python = aerodt::communication::python;
using ingestion::UamSensorRecords;
using aerodt::foundation::records::Number;

namespace {

py::list Names(const std::vector<std::string>& names) {
  py::list list;
  for (const auto& name : names) list.append(python::ToPython(name));
  return list;
}

// The dictionary the pages read, made anew every time. A sensor that is held and in the packet too is one object in it.
py::dict ToDict(const contracts::ReceivedPacket& record) {
  std::map<const contracts::SensorReport*, py::object> made;
  const auto sensors = [&](const std::vector<std::shared_ptr<const contracts::SensorReport>>& reports) {
    py::dict result;
    for (const auto& report : reports) {
      auto& sensor = made[report.get()];
      if (!sensor) sensor = python::FromJson(report->sent);
      result[python::ToPython(report->name)] = sensor;
    }
    return result;
  };
  py::dict packet = python::FromJson(record.packet->sent);
  packet["sensors"] = sensors(record.packet->sensors);
  if (record.samples) {
    packet["samples"] = python::FromJson(*record.samples);
  }
  py::dict result, alignment;
  result["packet"] = packet;
  result["received_time"] = python::ToPython(record.received_time);
  result["continuity"] = record.continuity;
  result["clock_offset_s"] = python::ToPython(record.clock_offset_s);
  result["clock_uncertainty_s"] = python::ToPython(record.clock_uncertainty_s);
  result["aligned_sensors"] = sensors(record.aligned_sensors);
  alignment["late"] = Names(record.late_sensors);
  alignment["held"] = Names(record.held_sensors);
  result["sensor_alignment"] = alignment;
  return result;
}

py::list PastOf(const UamSensorRecords& records, const std::string& entity_id) {
  py::list past;
  for (const auto& record : records.Past(entity_id)) {
    py::dict entry = ToDict(*record);
    entry["packet"]["samples"] = py::list();
    past.append(entry);
  }
  return past;
}

// One aircraft, None when nobody has heard of it; without a name [(entity, record), ...] of all.
py::object Read(const UamSensorRecords& records, const std::optional<std::string>& entity_id) {
  if (entity_id && !entity_id->empty()) {
    const auto record = records.Latest(*entity_id);
    return record ? py::object(ToDict(*record)) : py::none();
  }
  py::list all;
  for (const auto& [key, record] : records.Latest()) all.append(py::make_tuple(key, ToDict(*record)));
  return std::move(all);
}

}  // namespace

AERODT_PYTHON_BINDING(uam_sensor_records) {
  using ingestion::PacketCounters;
  const auto count = [](std::int64_t PacketCounters::*counter) {
    return [counter](const UamSensorRecords& records) { return records.Counters().*counter; };
  };
  py::class_<UamSensorRecords, std::shared_ptr<UamSensorRecords>>(module, "UamSensorRecords")
      .def(py::init<>())
      .def("clear", &UamSensorRecords::Clear)
      .def("register", [](UamSensorRecords& records, const py::dict& packet, const Number& received, const Number& clock_offset_s,
                          const Number& clock_uncertainty_s, bool unordered) {
        return records.Register(python::PacketOf(packet), {received, clock_offset_s, clock_uncertainty_s, unordered});
      }, py::arg("packet"), py::arg("received"), py::kw_only(), py::arg("clock_offset_s") = 0.0,
           py::arg("clock_uncertainty_s") = 0.0, py::arg("unordered") = false)
      .def("read", &Read, py::arg("entity_id") = py::none())
      .def("past", &PastOf, py::arg("entity_id"))
      .def("counters", [](const UamSensorRecords& records) {
        const PacketCounters counted = records.Counters();
        py::dict counters;
        counters["accepted"] = counted.accepted;
        counters["missing_packets"] = counted.missing;
        counters["duplicates"] = counted.duplicates;
        counters["rejected"] = counted.rejected;
        counters["coalesced_packets"] = counted.coalesced;
        counters["late_sensors"] = counted.late_sensors;
        return counters;
      })
      .def("latest_observation_time", &UamSensorRecords::LatestObservationTime)
      .def("account_coalesced", &UamSensorRecords::AccountCoalesced, py::arg("count"), py::arg("missing_before"))
      // {entity: [record, ...]}, a picture of this moment.
      .def_property_readonly("history", [](const UamSensorRecords& records) {
        py::dict history;
        for (const auto& [key, record] : records.Latest()) history[py::str(key)] = PastOf(records, key);
        return history;
      })
      .def_property_readonly("process", &UamSensorRecords::Process)
      .def_property_readonly("started", &UamSensorRecords::Started)
      .def_property_readonly("sequence", &UamSensorRecords::Sequence)
      .def_property_readonly("generation", &UamSensorRecords::Generation)
      .def_property_readonly("accepted", count(&PacketCounters::accepted))
      .def_property_readonly("missing", count(&PacketCounters::missing))
      .def_property_readonly("duplicates", count(&PacketCounters::duplicates))
      .def_property("rejected", count(&PacketCounters::rejected), &UamSensorRecords::SetRejected)
      .def_property_readonly("coalesced", count(&PacketCounters::coalesced))
      .def_property_readonly("late_sensors", count(&PacketCounters::late_sensors));
}
