#pragma once

// The networks and the collector of an approach that are Python objects, in the seats of the C++ flight.
//
// A flight runs without the interpreter's lock; each seat takes it for its own call. What a call raises goes through the
// flight to the caller.

#include <memory>
#include <optional>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cell_arrays.hpp"
#include "aerodt/communication/python/landing_records.hpp"
#include "aerodt/communication/python/map_structure_casters.hpp"
#include "aerodt/solutions/aam/flight_simulation/landing_assist/episode.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {

namespace python = communication::python;

template <typename Row, typename Value, std::size_t kWidth>
[[nodiscard]] std::vector<Row> AnsweredRows(const pybind11::handle& answer) {
  const auto values = python::CellArray<Value>::ensure(answer);
  if (!values) throw pybind11::error_already_set();
  const auto rows = python::RowsOf<kWidth, Row>(values);
  return {rows.begin(), rows.end()};
}
template <typename Value>
[[nodiscard]] std::vector<Value> Answered(const pybind11::handle& answer) {
  const auto values = python::CellArray<Value>::ensure(answer);
  if (!values) throw pybind11::error_already_set();
  return {values.data(), values.data() + values.size()};
}

[[nodiscard]] inline pybind11::array_t<float> ArrayOf(std::span<const perception::CellFeatures> features) {
  return python::NewRows<perception::kCellFeatureNames.size(), float>(features);
}

class PythonCells final : public perception::CellClassifier {
 public:
  explicit PythonCells(pybind11::object model) : model_(std::move(model)) {}
  std::vector<float> Predict(std::span<const perception::CellFeatures> cells) override {
    const pybind11::gil_scoped_acquire locked;
    return Answered<float>(model_.attr("predict")(ArrayOf(cells)));
  }

 private:
  pybind11::object model_;
};

class PythonObjects final : public perception::ObjectClassifier {
 public:
  explicit PythonObjects(pybind11::object model) : model_(std::move(model)) {}
  std::vector<perception::ClassScores> Predict(std::span<const perception::ObjectFeatures> groups) override {
    const pybind11::gil_scoped_acquire locked;
    const auto rows = python::NewRows<perception::kObjectFeatureNames.size(), float>(groups);
    return AnsweredRows<perception::ClassScores, float, perception::kDeckObjectClassNames.size()>(model_.attr("predict")(rows));
  }

 private:
  pybind11::object model_;
};

// The masks and figures every network gets.
[[nodiscard]] inline pybind11::dict ToDict(const DeckContext& context) {
  using namespace pybind11::literals;
  return pybind11::dict("measured"_a = python::NewMask(*context.measured), "fresh"_a = python::NewMask(*context.fresh),
                        "seen"_a = python::NewMask(*context.seen), "known"_a = python::NewMask(*context.known),
                        "deck"_a = python::NewMask(*context.deck), "radial"_a = python::NewCells(*context.radial));
}

class PythonNetwork final : public DeckNetwork {
 public:
  // `votes(groups, cell_classes)` is what the cells of each group make of it together.
  PythonNetwork(pybind11::object network, pybind11::object votes) : network_(std::move(network)), votes_(std::move(votes)) {}

  DeckAnswer Predict(const std::vector<perception::CellFeatures>& features, const DeckContext& context) override {
    const pybind11::gil_scoped_acquire locked;
    pybind11::dict told = ToDict(context);
    told["vehicle_height"] = context.vehicle_height;
    std::vector<float> distance;
    distance.reserve(features.size());
    for (const auto& cell : features) distance.push_back(cell[perception::CellFeature::kVehicleDistance]);
    told["vehicle_distance"] = python::NewCells(distance);
    const pybind11::sequence answer = network_.attr("predict")(ArrayOf(features), told);
    return {Answered<float>(answer[0]), Classes(answer[1])};
  }
  std::vector<perception::ClassScores> Votes(std::span<const perception::CellGroup> groups,
                                             std::span<const perception::ClassScores> cell_classes) override {
    const pybind11::gil_scoped_acquire locked;
    pybind11::list cells;
    for (const perception::CellGroup& group : groups) cells.append(pybind11::cast(group));
    return Classes(votes_(cells, python::NewRows<perception::kDeckObjectClassNames.size(), float>(cell_classes)));
  }

 private:
  [[nodiscard]] static std::vector<perception::ClassScores> Classes(const pybind11::handle& answer) {
    return AnsweredRows<perception::ClassScores, float, perception::kDeckObjectClassNames.size()>(answer);
  }

  pybind11::object network_;
  pybind11::object votes_;
};

class PythonGenerator final : public SceneGenerator {
 public:
  // `draw` is the numpy generator the model draws from.
  PythonGenerator(pybind11::object model, pybind11::object draw) : model_(std::move(model)), draw_(std::move(draw)) {}

  SceneEstimate Estimate(const SceneCondition& condition) override {
    const pybind11::gil_scoped_acquire locked;
    pybind11::dict told = ToDict(condition.context);
    told["memory_height"] = python::NewCells(condition.memory_height);
    told["memory_probability"] = python::NewCells(condition.memory_probability);
    told["persistence"] = python::NewCells(condition.persistence);
    told["elevated_share"] = python::NewCells(condition.elevated_share);
    told["returns"] = python::NewCells(condition.returns);
    told["age"] = python::NewCells(condition.age);
    told["prior_height"] = python::NewCells(condition.prior_height);
    told["vehicle_height"] = python::NewCells(condition.vehicle_height);
    told["vehicle_distance"] = python::NewCells(condition.vehicle_distance);
    const pybind11::sequence answer = model_.attr("estimate")(model_.attr("condition")(told), draw_);
    return {Answered<float>(answer[0]), Answered<double>(answer[1]), Answered<float>(answer[2])};
  }

 private:
  pybind11::object model_;
  pybind11::object draw_;
};

// Every figure of an object, as an evaluation reads it.
[[nodiscard]] pybind11::dict ToDict(const perception::DeckObject& object);

class PythonCollector final : public EvidenceCollector {
 public:
  PythonCollector(pybind11::object collect, pybind11::object scene)
      : collect_(std::move(collect)),
        scene_(std::move(scene)),
        wants_variants_(pybind11::bool_(pybind11::getattr(collect_, "wants_variants", pybind11::bool_(false)))) {}

  bool WantsVariants() const override { return wants_variants_; }
  void Collect(const FrameEvidence& evidence) override;

 private:
  pybind11::object collect_;
  pybind11::object scene_;
  bool wants_variants_;
  // The same for every frame, made at the first.
  pybind11::object known_;
  pybind11::object deck_;
  pybind11::object prior_;
  pybind11::object centres_;
};

}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist
