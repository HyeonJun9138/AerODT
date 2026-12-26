// The records of the receiver are dictionaries: a corrected one shares everything but the sensors that declare an error.
#include "aerodt/engine/live_twin/uam/uam_sensor_calibration.hpp"

#include <string>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/received_sensors.hpp"

namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace uam = aerodt::engine::live_twin::uam;
using aerodt::communication::python::Member;
using aerodt::communication::python::MemberIf;
using aerodt::communication::python::Read;
using aerodt::communication::python::Truthy;

namespace {

class SensorCalibration final : public aerodt::communication::python::HoldsPython {
 public:
  SensorCalibration(py::dict model, models::KnownBias bias) : model_(std::move(model)), bias_(std::move(bias)) {}

  // The record itself when there is nothing to correct.
  [[nodiscard]] py::dict CalibrateRecord(const py::dict& record) const {
    if (Truthy(MemberIf<"calibration_applied">(record))) return record;
    const auto sensors = py::reinterpret_borrow<py::dict>(aerodt::communication::python::SensorsOf(record));
    const py::str profile_name("calibration_profile");
    py::dict corrected;
    bool changed = false;
    for (const auto& [name, sensor] : sensors) {
      const int declared = PySequence_Contains(sensor.ptr(), profile_name.ptr());
      if (declared < 0) throw py::error_already_set();
      corrected[name] = sensor;
      changed |= declared != 0;
    }
    if (!changed) return record;
    for (const auto& [name, sensor] : sensors) {
      const py::handle profile = MemberIf<"calibration_profile">(sensor);
      if (!profile) continue;
      if (!profile.equal(py::str(bias_.model_id))) throw py::value_error("Unknown calibration profile");
      corrected[name] = Corrected(name.cast<std::string>(), sensor);
    }
    py::dict result = record.attr("copy")();
    result["aligned_sensors"] = corrected;
    result["calibration_applied"] = true;
    return result;
  }

  // What the panel says about the correction of one aircraft.
  [[nodiscard]] py::dict CalibrationDetail(const py::dict& record) const {
    const py::handle sensors = aerodt::communication::python::SensorsOf(record);
    const py::handle gnss = MemberIf<"gnss">(sensors);
    py::dict detail;
    detail["model_id"] = Member<"model_id">(model_);
    detail["label"] = Member<"label">(model_);
    detail["rule"] = model_.attr("copy")();
    detail["truth_error_m"] = py::none();
    detail["basis"] = "sensor_observation_epoch";
    detail["random_noise_recoverable"] = false;
    if (!Truthy(gnss) || !MemberIf<"calibration_profile">(gnss)) {
      detail["status"] = Truthy(gnss) ? "stochastic" : "waiting";
      return detail;
    }
    py::object fixed;
    try {
      fixed = py::reinterpret_borrow<py::object>(Member<"aligned_sensors">(CalibrateRecord(record)));
    } catch (const py::value_error&) {
      detail["status"] = "unsupported";
      return detail;
    }
    const auto sampled = py::reinterpret_borrow<py::object>(Member<"sample_time">(gnss));
    const py::handle offset = MemberIf<"clock_offset_s">(record);
    detail["status"] = "applied";
    detail["sample_time"] = sampled;
    detail["sequence"] = Member<"sequence">(gnss);
    detail["receiver_sample_time"] = offset ? sampled + py::reinterpret_borrow<py::object>(offset) : sampled;
    detail["raw"] = Point(Member<"values">(gnss));
    detail["corrected"] = Point(Member<"values">(Member<"gnss">(fixed)));
    detail["removed_position_bias_m"] = uam::PositionBias(bias_);
    detail["heading"] = py::none();
    if (const py::handle ahrs = MemberIf<"ahrs">(sensors)) {
      const py::handle profile = MemberIf<"calibration_profile">(ahrs);
      if (profile && profile.equal(py::str(bias_.model_id))) {
        py::dict heading;
        heading["raw"] = Member<"heading_deg">(Member<"values">(ahrs));
        heading["corrected"] = Member<"heading_deg">(Member<"values">(Member<"ahrs">(fixed)));
        heading["sample_time"] = Member<"sample_time">(ahrs);
        detail["heading"] = heading;
      }
    }
    return detail;
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(model_.ptr());
    return 0;
  }
  void ReleasePython() override { const py::object model = std::move(model_); }

 private:
  [[nodiscard]] static py::dict Point(py::handle values) {
    py::dict point;
    point["latitude_deg"] = Member<"latitude_deg">(values);
    point["longitude_deg"] = Member<"longitude_deg">(values);
    point["altitude_ellipsoid_m"] = Member<"altitude_ellipsoid_m">(values);
    return point;
  }

  // A copy of the sensor without the error it declares.
  [[nodiscard]] py::object Corrected(const std::string& name, py::handle sensor) const {
    const py::object copy = py::module_::import("copy").attr("deepcopy")(sensor);
    const py::object values = copy[py::str("values")], uncertainty = copy[py::str("uncertainty")];
    if (name == contracts::GnssReading::kSensorId) {
      contracts::GnssReading reading;
      Read(Member<"latitude_deg">(values), reading.latitude_deg);
      Read(Member<"longitude_deg">(values), reading.longitude_deg);
      Read(Member<"altitude_ellipsoid_m">(values), reading.altitude_ellipsoid_m);
      uam::RemoveKnownBias(reading, bias_);
      values["longitude_deg"] = reading.longitude_deg;
      values["latitude_deg"] = reading.latitude_deg;
      values["altitude_ellipsoid_m"] = reading.altitude_ellipsoid_m;
      uncertainty["position_variance_ned_m2"] = reading.position_variance_ned_m2;
      uncertainty["velocity_variance_m2ps2"] = reading.velocity_variance_m2ps2;
    } else if (name == contracts::AhrsReading::kSensorId) {
      contracts::AhrsReading reading;
      Read(Member<"heading_deg">(values), reading.heading_deg);
      Read(Member<"pitch_deg">(values), reading.pitch_deg);
      Read(Member<"roll_deg">(values), reading.roll_deg);
      uam::RemoveKnownBias(reading, bias_);
      values["heading_deg"] = reading.heading_deg;
      values["pitch_deg"] = reading.pitch_deg;
      values["roll_deg"] = reading.roll_deg;
      uncertainty["attitude_variance_deg2"] = reading.attitude_variance_deg2;
    } else if (name == contracts::BarometerReading::kSensorId) {
      contracts::BarometerReading reading;
      Read(Member<"altitude_ellipsoid_m">(values), reading.altitude_ellipsoid_m);
      uam::RemoveKnownBias(reading, bias_);
      values["altitude_ellipsoid_m"] = reading.altitude_ellipsoid_m;
      values["pressure_pa"] = reading.pressure_pa;
      uncertainty["altitude_variance_m2"] = reading.altitude_variance_m2;
    }
    return copy;
  }

  py::dict model_;
  models::KnownBias bias_;
};

}  // namespace

AERODT_PYTHON_BINDING(uam_sensor_calibration, "sensor_calibration") {
  py::class_<SensorCalibration>(module, "SensorCalibration",
                                aerodt::communication::python::CollectsCycles<SensorCalibration>())
      .def(py::init<py::dict, models::KnownBias>(), py::arg("model"), py::arg("known_bias"))
      .def("calibrate_record", &SensorCalibration::CalibrateRecord, py::arg("record"))
      .def("calibration_detail", &SensorCalibration::CalibrationDetail, py::arg("record"));
}
