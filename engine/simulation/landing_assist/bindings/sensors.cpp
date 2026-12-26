#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/landing_records.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "aerodt/engine/simulation/landing_assist/sensors.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using namespace aerodt::engine::simulation::landing_assist;
using aerodt::foundation::random::NumpyGenerator;
using aerodt::foundation::records::Json;
using python::NumberArray;

namespace {

// The stream of a numpy Generator, taken over for one calculation and given back where it then stands.
class BorrowedStream {
 public:
  explicit BorrowedStream(const py::object& generator) : bits_(generator.attr("bit_generator")), state_(bits_.attr("state")) {
    if (state_["bit_generator"].cast<std::string>() != "PCG64")
      throw py::type_error("the sensors draw from numpy.random.default_rng");
    const py::dict position = state_["state"];
    const auto [high, low] = Halves(position["state"]);
    const auto [increment_high, increment_low] = Halves(position["inc"]);
    random = NumpyGenerator(NumpyGenerator::State{high, low, increment_high, increment_low});
  }
  void GiveBack() {
    state_["state"]["state"] = (py::int_(random.Position().high) << py::int_(64)) | py::int_(random.Position().low);
    bits_.attr("state") = state_;
  }

  NumpyGenerator random{NumpyGenerator::State{}};

 private:
  [[nodiscard]] static std::pair<std::uint64_t, std::uint64_t> Halves(const py::object& whole) {
    return {(whole >> py::int_(64)).cast<std::uint64_t>(), (whole & py::int_(~std::uint64_t{0})).cast<std::uint64_t>()};
  }

  py::object bits_;
  py::dict state_;
};

// A sensor of the rig, the same object as in `rig.sensors`.
[[nodiscard]] py::object SensorOf(const py::object& rig, const SensorSpec& sensor) {
  return py::cast(&sensor, py::return_value_policy::reference_internal, rig);
}

[[nodiscard]] std::tuple<py::list, py::list> Swept(const py::object& rig, const DeckScene& scene, const py::handle& pose,
                                                   double t, const py::object& rng, const py::handle& conditions,
                                                   const contracts::PadGeometry& pad) {
  const auto& sensors = rig.cast<const SensorRig&>();
  const contracts::LandingPose where = python::PlaceOf(pose);
  const Conditions weather = python::ConditionsOf(conditions);
  BorrowedStream stream(rng);
  RigSweep swept;
  {
    const py::gil_scoped_release unlocked;
    swept = SweepRig(sensors, scene, where, t, stream.random, weather, pad);
  }
  stream.GiveBack();
  py::list sweeps;
  for (contracts::SensorSweep& sweep : swept.sweeps) sweeps.append(std::make_shared<contracts::SensorSweep>(std::move(sweep)));
  py::list reports;
  for (const SensorReport& report : swept.reports)
    reports.append(py::make_tuple(SensorOf(rig, *report.sensor), NameOf(report.status), report.latency_s, report.returns));
  return {sweeps, reports};
}

[[nodiscard]] Vector3 PointOf(const NumberArray& rows, py::ssize_t row) {
  return {rows.at(row, 0), rows.at(row, 1), rows.at(row, 2)};
}

using Triple = std::tuple<double, double, double>;
using TurnedBox = std::tuple<Triple, Triple, double, double>;  // centre, half sizes, cosine and sine of the yaw

[[nodiscard]] std::vector<TurnedBox> SelfBoxes(const py::handle& pose) {
  std::vector<TurnedBox> boxes;
  for (const auto& [centre, half, yaw_cos, yaw_sin, id] : SelfShapes(python::PlaceOf(pose)))
    boxes.push_back({{centre.x, centre.y, centre.z}, {half.x, half.y, half.z}, yaw_cos, yaw_sin});
  return boxes;
}

[[nodiscard]] py::tuple CastRays(const NumberArray& origins, const NumberArray& directions, SceneShapes shapes,
                                 const contracts::PadGeometry& pad, const std::vector<TurnedBox>& extra_boxes) {
  if (directions.ndim() != 2 || directions.shape(1) != 3 || origins.ndim() != 2 || origins.shape(0) != directions.shape(0) ||
      origins.shape(1) != 3)
    throw std::invalid_argument("origins and directions need the shape (n, 3)");
  for (const auto& [centre, half, yaw_cos, yaw_sin] : extra_boxes)
    shapes.boxes.push_back(
        {std::make_from_tuple<Vector3>(centre), std::make_from_tuple<Vector3>(half), yaw_cos, yaw_sin, kSelfId});
  const py::ssize_t count = directions.shape(0);
  py::array_t<double> distances(count);
  py::array_t<std::int32_t> ids(count);
  for (py::ssize_t i = 0; i < count; ++i) {
    const RayHit hit = RayCaster(PointOf(origins, i), shapes, pad).Cast(PointOf(directions, i));
    distances.mutable_at(i) = hit.distance_m;
    ids.mutable_at(i) = hit.object_id;
  }
  return py::make_tuple(distances, ids);
}

}  // namespace

AERODT_PYTHON_BINDING(sensors, "contracts_landing_assist", "scene") {
  module.attr("BODY_HEIGHT_M") = kBodyHeightM;
  module.attr("DUST_HEIGHT_M") = kDustHeightM;
  module.attr("SURFACE") = kSurfaceId;
  module.attr("CLUTTER") = kClutterId;
  module.attr("NOTHING") = kNothingId;
  module.attr("SELF_ID") = kSelfId;

  py::class_<SensorSpec>(module, "SensorSpec")
      .def_readonly("id", &SensorSpec::id)
      .def_readonly("label", &SensorSpec::label)
      .def_readonly("kind", &SensorSpec::kind)
      .def_property_readonly("mount",
                             [](const SensorSpec& self) { return std::tuple(self.mount.x, self.mount.y, self.mount.z); })
      .def_property_readonly(
          "directions",
          [](const py::object& self) {
            const auto& rays = self.cast<const SensorSpec&>().directions;
            return python::LockedView({static_cast<py::ssize_t>(rays.size()), 3}, reinterpret_cast<const double*>(rays.data()),
                                      self);
          },
          "Unit rays in the body frame, of the site lidar in the deck frame.")
      .def_property_readonly("range_m", [](const SensorSpec& self) { return std::tuple(self.range_min_m, self.range_max_m); })
      .def_readonly("sigma_m", &SensorSpec::sigma_m)
      .def_readonly("per_m", &SensorSpec::per_m)
      .def_readonly("dropout", &SensorSpec::dropout)
      .def_readonly("link_latency_s", &SensorSpec::link_latency_s)
      .def_property_readonly("fov_deg",
                             [](const SensorSpec& self) { return std::tuple(self.fov_horizontal_deg, self.fov_vertical_deg); })
      .def_readonly("yaw_deg", &SensorSpec::yaw_deg)
      .def_readonly("pitch_deg", &SensorSpec::pitch_deg)
      .def_property_readonly("onboard", &SensorSpec::Onboard);

  py::class_<SensorRig, std::shared_ptr<SensorRig>>(module, "SensorRig")
      .def(py::init(&SensorRig::FromRecord), py::arg("document"))
      .def_readonly("rate_hz", &SensorRig::rate_hz)
      .def_readonly("envelope_radius_m", &SensorRig::envelope_radius_m)
      .def_property_readonly("sensors", [](const py::object& self) {
        const auto& sensors = self.cast<const SensorRig&>().sensors;
        py::tuple all(sensors.size());
        for (std::size_t i = 0; i < sensors.size(); ++i) all[i] = SensorOf(self, sensors[i]);
        return all;
      })
      .def("describe", [](const SensorRig& self) {
        Json::List sensors;
        for (const SensorSpec& sensor : self.sensors) sensors.push_back(sensor.ToRecord());
        return Json(std::move(sensors));
      })
      .def("sensor_origin", [](const SensorRig&, const SensorSpec& spec, const py::handle& pose) {
        const auto [origin, rotation] = PlaceSensor(spec, spec.Onboard() ? python::PlaceOf(pose) : contracts::LandingPose{});
        const std::array<double, 3> point{origin.x, origin.y, origin.z};
        return std::pair(python::NewArray(point), NumberArray({3, 3}, rotation.values.data()));
      }, py::arg("spec"), py::arg("pose"), "Where a sensor stands and how it is turned with the vehicle at `pose`.");

  module.def("self_shapes", &SelfBoxes, py::arg("pose"),
             "The vehicle as boxes (centre, half sizes, yaw) for the sensors that are not on it.");
  module.def(
      "cast", &CastRays, py::arg("origins"), py::arg("directions"), py::arg("shapes"), py::arg("pad"),
      py::arg("extra_boxes") = std::vector<TurnedBox>(),
      "Distance along each ray to the first thing it meets, and what that was.\n\n"
      "`origins` and `directions` are (n, 3); directions are unit. Returns (distance, id) with id `SURFACE` for the deck or\n"
      "ground, `NOTHING` (and an infinite distance) for a ray that meets nothing.");
  module.def(
      "sweep", &Swept, py::arg("rig"), py::arg("scene"), py::arg("pose"), py::arg("t"), py::arg("rng"), py::arg("conditions"),
      py::arg("pad"),
      "Every sensor's returns at time `t` with the vehicle at `pose`: a list of `SensorSweep`, and what each sensor did\n"
      "(sensor, \"ok\", \"fault\" or \"link_lost\", latency in seconds, number of returns).");
}
