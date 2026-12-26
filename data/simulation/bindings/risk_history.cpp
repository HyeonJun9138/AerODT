#include "aerodt/data/simulation/risk_history.hpp"

#include <pybind11/gil_safe_call_once.h>

#include <chrono>
#include <cmath>
#include <limits>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/live_entities_face.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::data::simulation;
using aerodt::foundation::records::Number;
using aerodt::foundation::records::Numbers;
using simulation::RiskHistory;
using simulation::RiskObservation;
using simulation::RiskSighting;

namespace {

class History final : public RiskHistory, public python::HoldsPython {
 public:
  History(std::size_t max_entities, py::object clock) : RiskHistory(max_entities), clock_(std::move(clock)) {}

  // A clock of a test, or the steady one. Read before the history is touched: Python code never runs under its lock.
  [[nodiscard]] double Now() const {
    if (!clock_ || clock_.is_none())
      return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
    return python::Real(clock_());
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(clock_.ptr());
    return 0;
  }
  void ReleasePython() override { clock_ = py::object(); }

 private:
  py::object clock_;
};

// None for what is no number: Python's own test of a moment or a coordinate.
[[nodiscard]] std::optional<Number> NumberIf(py::handle value) {
  if (PyFloat_Check(value.ptr())) return Number(PyFloat_AS_DOUBLE(value.ptr()));
  if (PyLong_Check(value.ptr())) return Number(value.cast<std::int64_t>());
  return std::nullopt;
}

// A place that is not made of three numbers is one that does not exist.
[[nodiscard]] Numbers<3> Place(py::handle source) {
  constexpr double kNowhere = std::numeric_limits<double>::quiet_NaN();
  const python::Items items(source);
  Numbers<3> place{kNowhere, kNowhere, kNowhere};
  if (items.Size() != 3) return place;
  for (std::size_t i = 0; i < 3; ++i) place[i] = NumberIf(items[i]).value_or(kNowhere);
  return place;
}

template <typename Value>
[[nodiscard]] Value Member(py::handle object, const python::Key& name) {
  Value value{};
  python::Read(python::Attribute(object, name), value);
  return value;
}

// What the history reads of the twin's picture, and only of the kinds it follows: the sky holds many thousand satellites.
[[nodiscard]] std::vector<RiskSighting> ReadSightings(py::handle entities, const Number& state_time) {
  static const python::Key kKind("kind"), kId("entity_id"), kContinuity("continuity_id"), kSource("source"),
      kProvenance("provenance"), kDiscontinuity("discontinuity"), kQuality("quality"), kValidUntil("valid_until"),
      kDerivation("derivation"), kStateTime("state_time"), kObservedAt("observation_time"), kPosition("position_ecef_m"),
      kPose("display_observation"), kContext("context"), kEstimation("estimation"), kAge("observation_age_s"),
      kSigma("horizontal_sigma_m");
  std::vector<RiskSighting> sightings;
  for (const py::handle source : py::reinterpret_borrow<py::iterable>(entities)) {
    const py::object kind = python::Attribute(source, kKind);
    if (!PyUnicode_Check(kind.ptr()) || !simulation::IsFollowed(python::Text(kind))) continue;
    contracts::TwinEntity entity;
    entity.kind = python::Text(kind);
    entity.entity_id = Member<std::string>(source, kId);
    entity.continuity_id = Member<std::int64_t>(source, kContinuity);
    entity.source = Member<std::string>(source, kSource);
    entity.provenance = Member<std::string>(source, kProvenance);
    entity.discontinuity = python::Truthy(python::Attribute(source, kDiscontinuity));
    entity.quality = Member<std::string>(source, kQuality);
    entity.valid_until = Member<std::optional<Number>>(source, kValidUntil);
    entity.derivation = Member<std::string>(source, kDerivation);
    entity.state_time = Member<Number>(source, kStateTime);
    if (const py::object pose = python::Attribute(source, kPose); !pose.is_none()) {
      contracts::DisplayObservation seen;
      seen.context = Member<std::string>(pose, kContext);
      seen.observation_time = NumberIf(python::Attribute(pose, kObservedAt)).value_or(std::numeric_limits<double>::quiet_NaN());
      seen.position_ecef_m = Place(python::Attribute(pose, kPosition));
      entity.display_observation = std::move(seen);
    } else {
      entity.observation_time = NumberIf(python::Attribute(source, kObservedAt));
      entity.position_ecef_m = Place(python::Attribute(source, kPosition));
    }
    if (const py::object estimation = python::Attribute(source, kEstimation); !estimation.is_none()) {
      contracts::SensorEstimation estimate;
      estimate.observation_age_s = Member<Number>(estimation, kAge);
      estimate.horizontal_sigma_m =
          NumberIf(python::Attribute(estimation, kSigma)).value_or(std::numeric_limits<double>::quiet_NaN());
      entity.estimation = std::move(estimate);
    }
    if (auto sighting = simulation::SightingOf(entity, state_time)) sightings.push_back(std::move(*sighting));
  }
  return sightings;
}

void Observe(History& history, py::handle snapshot) {
  const std::optional<Number> state_time = NumberIf(snapshot.attr("state_time"));
  if (!state_time || !std::isfinite(*state_time)) return;
  const auto epoch = snapshot.attr("epoch").cast<std::int64_t>();
  const py::object shown = snapshot.attr("entities");
  if (py::isinstance<python::EntitiesFace>(shown)) {
    const auto entities = shown.cast<const python::EntitiesFace&>().Entities();
    const double now = history.Now();
    const py::gil_scoped_release unlocked;
    history.Observe(*state_time, epoch, entities->All(), now);
    return;
  }
  const std::vector<RiskSighting> sightings = ReadSightings(shown, *state_time);
  history.Observe(*state_time, epoch, sightings, history.Now());
}

// (continuity, source, provenance, context of the observation) as in the twin's own picture, or words.
[[nodiscard]] simulation::TrackContext ReadContext(const py::tuple& context) {
  if (context.size() == 4 && PyLong_Check(context[0].ptr())) {
    simulation::TrackOrigin origin;
    python::Read(context[0], origin.continuity_id);
    python::Read(context[1], origin.source);
    python::Read(context[2], origin.provenance);
    python::Read(context[3], origin.observation_context);
    return origin;
  }
  std::vector<std::string> words;
  python::Read(context, words);
  return words;
}

[[nodiscard]] bool ObservePerceived(History& history, std::string entity_id, py::handle moment, py::handle position,
                                    py::handle sigma_m, std::optional<std::int64_t> epoch, const py::tuple& context,
                                    std::string basis) {
  const std::optional<Number> time = NumberIf(moment);
  if (!time) return false;
  const Numbers<3> place = Place(position);
  if (!std::isfinite(place[0]) || !std::isfinite(place[1]) || !std::isfinite(place[2])) return false;
  const simulation::CameraSighting sighting{
      std::move(entity_id), *time, place.Reals(), python::Real(sigma_m), ReadContext(context), std::move(basis)};
  return history.Observe(sighting, epoch);
}

void Lease(History& history, const py::iterable& entity_ids, std::optional<std::int64_t> epoch) {
  std::vector<std::string> ids;
  for (const py::handle entity_id : entity_ids) ids.push_back(entity_id.cast<std::string>());
  if (epoch == history.Epoch()) history.Lease(ids, epoch, history.Now());
}

// The dataclass of the module. A row is turned into one when it is first asked for, and is that same object from then on.
[[nodiscard]] py::object RowOf(const std::shared_ptr<const RiskObservation>& row) {
  PYBIND11_CONSTINIT static py::gil_safe_call_once_and_store<py::object> found;
  return python::SharedFace(row, [&] {
    const py::object& row_class =
        found
            .call_once_and_store_result(
                []() -> py::object { return py::module_::import("data.simulation.risk_history").attr("RiskObservation"); })
            .get_stored();
    return row_class(python::ToPython(row->time), python::ToPython(row->position_ecef_m), python::ToPython(row->sigma_m),
                     row->covariance_basis, row->basis, row->age_steps);
  });
}

[[nodiscard]] py::tuple ToPython(const simulation::RiskWindow& window) {
  py::tuple rows(window.size());
  for (std::size_t i = 0; i < window.size(); ++i) rows[i] = RowOf(window[i]);
  return rows;
}

[[nodiscard]] py::dict Windows(const History& history, const py::iterable& entity_ids, const Number& end,
                               std::optional<std::int64_t> epoch) {
  std::vector<std::string> ids;
  for (const py::handle entity_id : entity_ids) ids.push_back(entity_id.cast<std::string>());
  const std::vector<simulation::RiskWindow> windows = history.Windows(ids, end, epoch);
  py::dict answer;
  for (std::size_t i = 0; i < ids.size(); ++i) answer[py::str(ids[i])] = ToPython(windows[i]);
  return answer;
}

[[nodiscard]] py::object ContextOf(const RiskHistory::Track& track) {
  if (const auto* const words = std::get_if<std::vector<std::string>>(&track.context)) return python::ToPython(*words);
  const auto& origin = std::get<simulation::TrackOrigin>(track.context);
  return py::make_tuple(origin.continuity_id, origin.source, origin.provenance, python::ToPython(origin.observation_context));
}

[[nodiscard]] py::dict SamplesOf(const RiskHistory::Track& track) {
  py::dict samples;
  for (const auto& [number, first, latest] : track.slots)
    samples[py::int_(py::float_(number))] = latest ? py::make_tuple(RowOf(first), RowOf(latest)) : py::make_tuple(RowOf(first));
  return samples;
}

[[nodiscard]] py::dict Entries(const History& history) {
  py::dict entries;
  for (RiskHistory::Track& track : history.Tracks()) {
    const py::str name(track.entity_id);
    entries[name] = std::move(track);
  }
  return entries;
}

[[nodiscard]] py::dict Leases(const History& history) {
  py::dict leases;
  for (const auto& [entity_id, until_s] : history.Leases()) leases[py::str(entity_id)] = until_s;
  return leases;
}

}  // namespace

AERODT_PYTHON_BINDING(risk_history, "live_entities") {
  module.attr("STEP") = simulation::kRiskSlotS;

  py::class_<RiskHistory::Track>(module, "TrackHistory", "The track of one object as it was when it was asked for.")
      .def_property_readonly("context", &ContextOf)
      .def_readonly("first_time", &RiskHistory::Track::first_time)
      .def_readonly("last_token", &RiskHistory::Track::last_observed_at)
      .def_property_readonly("samples", &SamplesOf);

  py::class_<History>(module, "RiskHistory", python::CollectsCycles<History>(), "Bounded immutable past observations.")
      .def(py::init<std::size_t, py::object>(), py::kw_only(), py::arg("max_entities") = 512, py::arg("clock") = py::none())
      .def("observe", &Observe, py::arg("snapshot"))
      .def("observe_perceived", &ObservePerceived,
           "One camera sighting of a perceived object, as a row in its history; True if it was taken in.", py::arg("entity_id"),
           py::arg("moment"), py::arg("position"), py::arg("sigma_m"), py::kw_only(), py::arg("epoch"),
           py::arg("context") = py::tuple(), py::arg("basis") = "camera_detection_estimate")
      .def("lease", &Lease, "Protect a bounded recent selection for 15 real seconds, not forever.", py::arg("entity_ids"),
           py::kw_only(), py::arg("epoch"))
      .def(
          "window",
          [](const History& self, const std::string& id, const Number& end) { return ToPython(self.Window(id, end)); },
          py::arg("entity_id"), py::arg("end"))
      .def("windows", &Windows, py::arg("entity_ids"), py::arg("end"), py::arg("epoch"))
      .def_property_readonly("max_entities", &History::MaxEntities)
      .def_property_readonly("entries", &Entries)
      .def_property_readonly("_leases", &Leases)
      .def_property_readonly("epoch", &History::Epoch)
      .def_property_readonly("generation", &History::Generation)
      .def_property_readonly("last_time", &History::LastTime);
}
