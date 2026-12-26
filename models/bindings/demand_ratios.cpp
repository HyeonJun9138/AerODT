#include "aerodt/models/demand_ratios.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace models = aerodt::models;
using aerodt::communication::python::Truthy;
using namespace py::literals;

namespace {

using Names = aerodt::foundation::records::OrderedMap<std::string, std::string>;
constexpr const char* kDirections[] = {"departure", "arrival"};

// The decks in scope; not given, those that have weights.
[[nodiscard]] std::vector<std::string> DecksInScope(const py::object& weights, const py::object& scope) {
  std::vector<std::string> decks;
  for (const py::handle deck : scope.is_none() ? py::object(weights.attr("keys")()) : scope) decks.push_back(py::str(deck));
  return decks;
}

// What is no number at all counts as an average deck.
[[nodiscard]] std::int64_t ClampedWeight(py::handle value) {
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (number) return models::ClampDeckWeight(number.cast<double>());
  if (!PyErr_ExceptionMatches(PyExc_TypeError) && !PyErr_ExceptionMatches(PyExc_ValueError)) throw py::error_already_set();
  PyErr_Clear();
  return models::kDeckWeightDefault;
}

// An operator's weights, cleaned: every deck in scope, in range, on a step.
[[nodiscard]] models::DeckWeightTable CleanWeights(const py::object& raw, const py::object& scope) {
  const py::dict weights = py::isinstance<py::dict>(raw) ? py::dict(raw) : py::dict();
  models::DeckWeightTable cleaned;
  for (const std::string& deck : DecksInScope(weights, scope)) {
    const py::object given = weights.attr("get")(deck);
    const py::dict entry = py::isinstance<py::dict>(given) ? py::dict(given) : py::dict();
    models::DeckWeights weight;
    if (entry.contains(kDirections[0])) weight.departure = ClampedWeight(entry[kDirections[0]]);
    if (entry.contains(kDirections[1])) weight.arrival = ClampedWeight(entry[kDirections[1]]);
    cleaned.Set(deck, weight);
  }
  return cleaned;
}

[[nodiscard]] py::dict WeightRecord(const models::DeckWeights& weights) {
  return py::dict("departure"_a = weights.departure, "arrival"_a = weights.arrival);
}

}  // namespace

AERODT_PYTHON_BINDING(demand_ratios) {
  py::dict departure_shares, arrival_shares, place_names;
  for (const models::ReferenceDemand& row : models::kReferenceDemand) {
    const py::str source(row.source);
    departure_shares[source] = row.departure_share;
    arrival_shares[source] = row.arrival_share;
    place_names[source] = row.place;
  }
  module.attr("SOURCE") = models::kDemandRatiosSource;
  module.attr("DEPARTURE_SHARES") = departure_shares;
  module.attr("ARRIVAL_SHARES") = arrival_shares;
  module.attr("PLACE_NAMES") = place_names;
  module.attr("DEFAULT_WEIGHT") = models::kDeckWeightDefault;
  module.attr("WEIGHT_STEP") = models::kDeckWeightStep;
  module.attr("WEIGHT_MIN") = models::kDeckWeightMin;
  module.attr("WEIGHT_MAX") = models::kDeckWeightMax;
  module.attr("DIRECTIONS") = py::make_tuple(kDirections[0], kDirections[1]);

  module.def("average_share", [](const py::dict& shares) {
    std::vector<double> values;
    for (const auto& [deck, share] : shares) values.push_back(share.cast<double>());
    return models::AverageShare(values);
  }, py::arg("shares"));
  module.def("weight_of", &models::DeckWeightOf, py::arg("share"), py::arg("average"));
  module.def("clamp_weight", &ClampedWeight, py::arg("value"));

  // The reference weights for the decks that have been placed: dicts, or objects with an id and a name.
  module.def("defaults_for", [](const py::object& vertiports) {
    py::list rows;
    if (!Truthy(vertiports)) return rows;
    for (const py::handle record : vertiports) {
      const bool mapping = py::isinstance<py::dict>(record);
      const auto field = [&](const char* name) {
        return mapping ? py::object(record.attr("get")(name)) : py::getattr(record, name, py::none());
      };
      const py::object identifier = field("id");
      if (!Truthy(identifier)) continue;
      py::object name = field("name");
      if (!Truthy(name)) name = py::str("");
      const auto [reference, weights] = models::DefaultsOfPlace(py::isinstance<py::str>(name) ? name.cast<std::string>() : "");
      std::optional<double> departure_share, arrival_share;
      if (reference != nullptr) {
        departure_share = reference->departure_share;
        arrival_share = reference->arrival_share;
      }
      rows.append(py::dict("vertiport"_a = identifier, "name"_a = name,
                           "source"_a = reference != nullptr ? reference->source : "", "known"_a = reference != nullptr,
                           "departure"_a = weights.departure, "arrival"_a = weights.arrival,
                           "departure_share"_a = departure_share, "arrival_share"_a = arrival_share));
    }
    return rows;
  }, py::arg("vertiports"));

  module.def("shares", [](const py::object& weights, const py::object& scope) {
    const std::vector<std::string> decks = DecksInScope(weights, scope);
    py::dict answer;
    for (const char* direction : kDirections) {
      models::DeckValues values;
      for (const std::string& deck : decks) {
        const py::object entry = weights.attr("get")(deck);
        values.Set(deck, Truthy(entry) ? py::float_(entry.attr("get")(direction, models::kDeckWeightDefault)).cast<double>()
                                       : static_cast<double>(models::kDeckWeightDefault));
      }
      answer[direction] = models::SharesOfWeights(values);
    }
    return answer;
  }, py::arg("weights"), py::arg("scope") = py::none());
  module.def("validate", [](const py::object& raw, const py::object& scope) {
    py::dict cleaned;
    for (const auto& [deck, weights] : CleanWeights(raw, scope)) cleaned[py::str(deck)] = WeightRecord(weights);
    return cleaned;
  }, py::arg("raw"), py::arg("scope") = py::none());
  module.def("summary", [](const py::object& weights, const py::object& scope, const std::optional<Names>& names) {
    const models::DeckWeightSummary summary = models::SummaryOfWeights(CleanWeights(weights, scope), names.value_or(Names{}));
    py::list rows;
    for (const models::DeckWeightRow& row : summary.rows) {
      rows.append(py::dict("vertiport"_a = row.vertiport, "name"_a = row.name, "departure"_a = row.weights.departure,
                           "arrival"_a = row.weights.arrival, "departure_share"_a = row.departure_share,
                           "arrival_share"_a = row.arrival_share));
    }
    return py::dict("rows"_a = rows, "busiest"_a = summary.busiest, "quietest"_a = summary.quietest,
                    "silent"_a = summary.silent, "even"_a = summary.even);
  }, py::arg("weights"), py::arg("scope") = py::none(), py::kw_only(), py::arg("names") = py::none());
}
