#include <memory>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/solutions/aam/flight_simulation/landing_assist/episode.hpp"
#include "aerodt/solutions/aam/flight_simulation/landing_assist/verification.hpp"
#include "landing_seats.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {

using namespace pybind11::literals;

py::dict ToDict(const perception::DeckObject& object) {
  py::dict row = python::ToDict(object.shape);
  py::list scores;
  for (const float score : object.scores) scores.append(static_cast<double>(score));
  row["class"] = NameOf(object.kind);
  row["label"] = LabelOf(object.kind);
  row["confidence"] = object.confidence;
  row["probability"] = object.probability;
  row["distance_m"] = object.distance_m;
  row["on_fato"] = object.on_fato;
  row["on_tlof"] = object.on_tlof;
  row["known"] = object.known;
  row["scores"] = scores;
  row["track"] = object.track;
  row["vx"] = object.vx;
  row["vy"] = object.vy;
  row["speed_mps"] = object.speed_mps;
  row["since_s"] = object.since_s;
  if (object.variants) {
    const auto number = [](perception::DeckObjectClass kind) { return static_cast<int>(kind); };
    py::dict variants("cluster"_a = number(object.variants->cluster));
    if (object.variants->vote) variants["vote"] = number(*object.variants->vote);
    if (object.variants->combined) variants["combined"] = number(*object.variants->combined);
    variants["rule"] = number(object.variants->rule);
    row["variants"] = variants;
  }
  return row;
}

void PythonCollector::Collect(const FrameEvidence& evidence) {
  const py::gil_scoped_acquire locked;
  if (!known_) {
    known_ = python::NewMask(*evidence.known);
    deck_ = python::NewMask(*evidence.deck);
    prior_ = python::NewCells(*evidence.prior_height);
    centres_ = python::NewRows<2, double>(std::span<const perception::CellCentre>(*evidence.centres));
  }
  const perception::FoundObjects& found = *evidence.found;
  py::list objects;
  for (const perception::DeckObject& object : found.objects) objects.append(ToDict(object));
  py::object variants = py::none();
  if (evidence.variants) {
    py::dict given("rule"_a = python::NewCells(evidence.variants->rule));
    if (evidence.variants->cells) given["mlp"] = python::NewCells(*evidence.variants->cells);
    if (evidence.variants->network) given["bev"] = python::NewCells(*evidence.variants->network);
    if (evidence.variants->ensemble) given["ensemble"] = python::NewCells(*evidence.variants->ensemble);
    variants = given;
  }
  py::object generated = py::none();
  if (evidence.generated) {
    generated = py::make_tuple(python::NewCells(evidence.generated->height_m), python::NewCells(evidence.generated->share),
                               python::NewCells(evidence.generated->spread_m));
  }
  collect_("index"_a = evidence.frame->index, "pose"_a = python::ToDict(evidence.frame->pose),
           "features"_a = ArrayOf(*evidence.features), "measured"_a = python::NewMask(*evidence.measured),
           "fresh"_a = python::NewMask(*evidence.fresh), "seen"_a = python::NewMask(*evidence.seen), "known"_a = known_,
           "deck"_a = deck_, "prior"_a = prior_, "centers"_a = centres_,
           "label_occupied"_a = python::NewMask(evidence.label_occupied),
           "label_owner"_a = python::NewCells(evidence.label_owner), "truth_height"_a = python::NewCells(evidence.truth_height),
           "memory"_a = python::NewCells(evidence.memory), "memory_height"_a = python::NewCells(evidence.memory_height),
           "object_rows"_a = python::NewRows<perception::kObjectFeatureNames.size(), float>(
               std::span<const perception::ObjectFeatures>(found.features)),
           "object_owner"_a = evidence.object_owner, "objects"_a = objects, "scene"_a = scene_, "variants"_a = variants,
           "generated"_a = generated);
}

namespace {

[[nodiscard]] CellMode CellModeOf(const std::string& name) {
  return name == "bev" ? CellMode::kDeck : name == "ensemble" ? CellMode::kEnsemble : CellMode::kCell;
}
[[nodiscard]] perception::ClassMode ClassModeOf(const std::string& name) {
  using perception::ClassMode;
  return name == "vote" ? ClassMode::kVote : name == "combined" ? ClassMode::kCombined : ClassMode::kCluster;
}

// The models of a Python `EpisodeModels`. The rules answer in C++, everything else in its own language.
[[nodiscard]] PerceptionStack StackOf(const py::object& models, const py::object& votes, const py::object& draw) {
  PerceptionStack stack;
  const py::object cells = models.attr("cells");
  if (py::isinstance<perception::RuleCellModel>(cells)) {
    stack.cells = cells.cast<std::shared_ptr<perception::RuleCellModel>>();
  } else {
    stack.cells = std::make_shared<PythonCells>(cells);
  }
  stack.cells_are_the_rule = py::str("rule").equal(py::getattr(cells, "kind", py::none()));
  const py::object objects = models.attr("objects");
  if (py::isinstance<perception::RuleObjectModel>(objects)) {
    stack.objects = objects.cast<std::shared_ptr<perception::RuleObjectModel>>();
  } else {
    stack.objects = std::make_shared<PythonObjects>(objects);
  }
  if (const py::object network = models.attr("bev"); !network.is_none())
    stack.network = std::make_shared<PythonNetwork>(network, votes);
  if (const py::object flow = models.attr("flow"); !flow.is_none())
    stack.generator = std::make_shared<PythonGenerator>(flow, draw);
  stack.cell_mode = CellModeOf(models.attr("cell_mode").cast<std::string>());
  stack.class_mode = ClassModeOf(models.attr("class_mode").cast<std::string>());
  stack.generated_share = models.attr("generated_share").cast<double>();
  return stack;
}

[[nodiscard]] py::dict ToDict(const Guidance& guidance) {
  const perception::Drift& drift = guidance.drift;
  py::object clearance = py::none();
  if (const auto& nearest = guidance.clearance) {
    clearance = py::dict("distance_m"_a = nearest->distance_m, "x"_a = nearest->x, "y"_a = nearest->y,
                         "top_m"_a = nearest->top_m);
  }
  return py::dict(
      "phase"_a = NameOf(guidance.phase), "status"_a = NameOf(guidance.status), "status_text"_a = TextOf(guidance.status),
      "coverage"_a = guidance.pad.coverage, "occupied_cells"_a = guidance.pad.occupied_cells,
      "advice"_a = NameOf(guidance.advice), "advice_text"_a = TextOf(guidance.advice), "clearance"_a = clearance,
      "drift"_a = py::dict("touchdown_x"_a = drift.touchdown_x, "touchdown_y"_a = drift.touchdown_y,
                           "offset_m"_a = drift.offset_m, "forward_m"_a = drift.forward_m, "left_m"_a = drift.left_m,
                           "speed_mps"_a = drift.speed_mps, "time_to_ground_s"_a = drift.time_to_ground_s),
      "drift_text"_a = TextOf(drift), "height_m"_a = guidance.height_m, "decision_height_m"_a = guidance.decision_height_m,
      "sensing"_a = py::dict("clutter"_a = guidance.sensing.clutter, "degraded"_a = guidance.sensing.degraded));
}

[[nodiscard]] py::dict ToDict(const PerceptionFigures& figures, double clutter) {
  return py::dict("returns"_a = figures.returns, "cells_measured"_a = figures.cells_measured,
                  "cells_fresh"_a = figures.cells_fresh, "cells_blind"_a = figures.cells_blind,
                  "cells_evidence"_a = figures.cells_evidence, "cells_obstacle"_a = figures.cells_obstacle,
                  "objects"_a = figures.objects, "cells_generated"_a = figures.cells_generated, "clutter"_a = clutter,
                  "ms"_a = py::dict("sensors"_a = figures.sensors_ms, "grid"_a = figures.grid_ms, "cells"_a = figures.cells_ms,
                                    "objects"_a = figures.objects_ms, "generate"_a = figures.generate_ms));
}

[[nodiscard]] py::dict ToDict(const FrameTruth& truth) {
  py::list objects;
  for (const deck::TruthObject& object : truth.objects) objects.append(python::ToDict(object));
  return py::dict("pad_occupied"_a = !truth.hazards.empty(), "hazards"_a = truth.hazards, "objects"_a = objects,
                  "occupied"_a = python::NewMask(truth.occupied));
}

// A flight and the arrays all its frames share.
class SeatedFlight {
 public:
  SeatedFlight(const py::object& built, const py::object& site, const py::object& rig, const py::object& models,
               std::uint64_t seed, const py::object& collect, const py::object& votes, const py::object& draw) {
    LandingFlightPlan plan;
    plan.scene = built.attr("scene").cast<std::shared_ptr<deck::DeckScene>>();
    plan.approach = built.attr("approach").cast<std::shared_ptr<deck::ApproachProfile>>();
    plan.conditions = python::ConditionsOf(built.attr("conditions"));
    plan.site = site.cast<std::shared_ptr<deck::DeckSite>>();
    plan.rig = rig.cast<std::shared_ptr<deck::SensorRig>>();
    plan.stack = StackOf(models, votes, draw);
    plan.seed = seed;
    if (!collect.is_none()) plan.collector = std::make_shared<PythonCollector>(collect, built.attr("scene"));
    flight_ = std::make_unique<LandingFlight>(std::move(plan));
  }

  [[nodiscard]] LandingFlight& Flight() { return *flight_; }
  [[nodiscard]] std::optional<LandingFrame> Next() {
    const py::gil_scoped_release unlocked;
    return flight_->Next();
  }
  [[nodiscard]] py::dict FrameOf(const LandingFrame& frame) {
    if (!known_) known_ = python::NewMask(*frame.known);
    py::list objects;
    for (const perception::DeckObject& object : frame.objects) {
      const py::dict all = landing_assist::ToDict(object);
      py::dict row;
      // What the display draws, in its order; `near_known_m` is for the classifiers.
      for (const char* name : {"track", "class", "label", "confidence", "probability", "x", "y", "yaw_deg", "length_m", "width_m",
                               "height_m", "cells", "remembered", "distance_m", "on_fato", "on_tlof", "known", "vx", "vy",
                               "speed_mps", "since_s", "scores"})
        row[name] = all[name];
      objects.append(row);
    }
    py::list sensors;
    for (const SensorState& sensor : frame.sensors) {
      sensors.append(py::dict("id"_a = sensor.id, "label"_a = sensor.label, "status"_a = sensor.status,
                              "latency_s"_a = sensor.latency_s, "age_s"_a = sensor.age_s, "returns"_a = sensor.returns,
                              "onboard"_a = sensor.onboard));
    }
    py::list alerts;
    for (const Alert& alert : frame.alerts) alerts.append(py::dict("level"_a = alert.level, "text"_a = alert.text));
    return py::dict(
        "index"_a = frame.index, "t"_a = frame.t, "pose"_a = python::ToDict(frame.pose),
        "state"_a = python::NewCells(frame.state), "probability"_a = python::NewCells(frame.probability),
        "evidence"_a = python::NewCells(frame.evidence), "height"_a = python::NewCells(frame.height),
        "generated_height"_a = python::NewCells(frame.generated_height),
        "generated_share"_a = python::NewCells(frame.generated_share), "sources"_a = python::NewCells(frame.sources),
        "points"_a = python::NewRows<3, float>(std::span<const std::array<float, 3>>(frame.points)),
        "point_sources"_a = python::NewCells(frame.point_sources), "known"_a = known_, "objects"_a = objects,
        "guidance"_a = ToDict(frame.guidance), "sensors"_a = sensors, "alerts"_a = alerts,
        "ai"_a = ToDict(frame.figures, frame.guidance.sensing.clutter), "truth"_a = ToDict(frame.truth));
  }

 private:
  std::unique_ptr<LandingFlight> flight_;
  py::object known_;
};

// The verdict on the rest of an approach. Without `should_stop` and without frames to keep it never needs Python, unless a
// model or the collector is a Python object.
[[nodiscard]] py::object Evaluated(SeatedFlight& seated, const py::object& should_stop, bool keep_frames) {
  py::list kept;
  std::optional<ApproachVerdict> verdict;
  if (should_stop.is_none() && !keep_frames) {
    const py::gil_scoped_release unlocked;
    verdict = Evaluate(seated.Flight());
  } else {
    ApproachEvaluation evaluation(seated.Flight().Approach(), seated.Flight().RateHz());
    while (!seated.Flight().Finished() && (should_stop.is_none() || !py::bool_(should_stop()))) {
      const std::optional<LandingFrame> frame = seated.Next();
      evaluation.Take(*frame);
      if (keep_frames) kept.append(seated.FrameOf(*frame));
    }
    verdict = evaluation.Verdict();
  }
  if (!verdict) return py::none();
  py::object result = py::cast(verdict->ToRecord());
  if (keep_frames) return py::make_tuple(result, kept);
  return result;
}

void Define(py::module_& module) {
  module.attr("UNKNOWN") = static_cast<int>(CellState::kUnknown);
  module.attr("REMEMBERED") = static_cast<int>(CellState::kRemembered);
  module.attr("FRESH") = static_cast<int>(CellState::kFresh);
  module.attr("OFF_DECK") = static_cast<int>(CellState::kOffDeck);
  module.attr("MAX_POINTS") = kMaxPoints;
  module.attr("STABLE_FRAMES") = kStableFrames;
  module.attr("CLEAR_FRAMES") = kClearFrames;
  module.attr("CLEAR_RETURNS") = kClearReturns;
  module.attr("DRAW_SEED_OFFSET") = kDrawSeedOffset;
  module.def(
      "frame_count",
      [](const deck::ApproachProfile& approach, const deck::SensorRig& rig) { return FramesOf(approach, rig.rate_hz); },
      py::arg("approach"), py::arg("rig"));

  py::class_<SeatedFlight>(module, "LandingFlight", "One approach of a built scenario, a frame at a time.")
      .def(py::init<const py::object&, const py::object&, const py::object&, const py::object&, std::uint64_t,
                    const py::object&, const py::object&, const py::object&>(),
           py::arg("built"), py::arg("site"), py::arg("rig"), py::arg("models"), py::kw_only(), py::arg("seed"),
           py::arg("collect"), py::arg("votes"), py::arg("draw"))
      .def(
          "next",
          [](SeatedFlight& self) -> py::object {
            const std::optional<LandingFrame> frame = self.Next();
            return frame ? py::object(self.FrameOf(*frame)) : py::none();
          },
          "The next frame, None after the last.")
      .def("evaluate", &Evaluated, py::arg("should_stop") = py::none(), py::arg("keep_frames") = false,
           "The rest of the approach checked against the truth (verification.py).");
}

}  // namespace
}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist

AERODT_PYTHON_BINDING(landing_episode, "contracts_landing_assist", "site", "scene", "approach", "sensors",
                      "observation_grid", "landing_objects") {
  aerodt::solutions::aam::flight_simulation::landing_assist::Define(module);
}
