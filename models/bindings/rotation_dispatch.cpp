#include "aerodt/models/rotation_dispatch.hpp"

#include <algorithm>
#include <initializer_list>
#include <map>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "day_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;

namespace {

std::vector<std::string> TextsFrom(const py::handle& list) {
  const python::Items items(list);
  std::vector<std::string> texts;
  for (std::size_t i = 0; i < items.Size(); ++i) texts.push_back(AnyText(items[i]));
  return texts;
}

std::vector<models::DemandRow> DemandFrom(const py::object& rows, std::int64_t start_minutes) {
  static const python::Key kFrom("from"), kTo("to"), kHour("hour"), kService("service_hour"), kPassengers("passengers");
  const std::int64_t first_hour = aerodt::foundation::numeric::FloorDivide(start_minutes, 60);
  const python::Items items(rows);
  std::vector<models::DemandRow> demand;
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const std::int64_t hour = Whole(python::Field(items[i], kHour));
    const py::object service = python::FieldIf(items[i], kService);
    demand.push_back({.service_hour = service ? Whole(service) : hour + (hour < first_hour ? 24 : 0),
                      .leg = {AnyText(python::Field(items[i], kFrom)), AnyText(python::Field(items[i], kTo))},
                      .passengers = Whole(python::Field(items[i], kPassengers))});
  }
  return demand;
}

std::vector<models::DispatchDeck> DecksFrom(const py::dict& stands, const py::dict& names, const py::dict& charger_gates) {
  std::vector<models::DispatchDeck> decks;
  for (const auto& [port, gates] : stands) {
    models::DispatchDeck& deck = decks.emplace_back();
    deck.vertiport = AnyText(port);
    deck.stands = TextsFrom(gates);
    if (names.contains(port)) deck.name = TextOrEmpty(names[port]);
    if (charger_gates.contains(port)) deck.chargers = TextsFrom(charger_gates[port]);
  }
  return decks;
}

std::optional<models::ManualPreference> PreferenceFrom(const py::object& given) {
  static const python::Key kSeats("seats"), kVertiport("vertiport");
  if (!python::Truthy(given)) return std::nullopt;
  models::ManualPreference preference;
  if (const py::object seats = python::FieldIf(given, kSeats)) preference.seats = Whole(seats);
  if (const py::object vertiport = python::FieldIf(given, kVertiport)) preference.vertiport = AnyText(vertiport);
  return preference;
}

template <typename Choice>
Choice ChoiceFrom(const std::string& text, std::initializer_list<Choice> choices) {
  for (const Choice choice : choices) {
    if (models::TextOf(choice) == text) return choice;
  }
  throw py::value_error(text);
}

aerodt::foundation::records::Json Optimize(
    const models::LegNetwork& network, const py::object& catalog_loader, const py::object& fleet, const py::dict& stands,
    const py::object& demand, std::int64_t start_minutes, std::int64_t end_minutes, const py::object& seed,
    const py::dict& names, const std::string& scenario_date, const py::object& on_progress, const py::dict& charger_gates,
    const std::string& demand_release, const py::object& manual_preference,
    const std::optional<std::map<std::int64_t, std::int64_t>>& passenger_limits, const std::string& objective) {
  using models::DemandRelease;
  using models::SearchObjective;
  const models::DispatchRequest request{
      .demand = DemandFrom(demand, start_minutes),
      .fleet = python::FleetFrom(fleet),
      .decks = DecksFrom(stands, names, charger_gates),
      .start_minutes = start_minutes,
      .end_minutes = end_minutes,
      .seed = Whole(seed),
      .scenario_date = scenario_date,
      .release = ChoiceFrom(demand_release, {DemandRelease::kHourStart, DemandRelease::kSpread}),
      .objective = ChoiceFrom(objective, {SearchObjective::kMaxFlights, SearchObjective::kPassengers}),
      .manual = PreferenceFrom(manual_preference),
      .passenger_limits = passenger_limits};
  const models::CatalogSource catalog = CatalogFrom(catalog_loader);
  models::DispatchProgress progress;
  if (!on_progress.is_none()) {
    progress = [&on_progress](std::int64_t done, std::int64_t total) {
      python::CallPython<void>("on_progress", on_progress, done, total);
    };
  }
  const py::gil_scoped_release unlocked;
  return models::Optimize(network, request, catalog, progress).ToRecord();
}

// The rotations of the search with decks by name, for a test.
std::vector<std::pair<py::tuple, std::string>> Rotations(const std::string& origin, const py::dict& choices,
                                                         const py::dict& free, std::size_t max_size) {
  std::vector<std::string> names{origin};
  const auto number_of = [&](const std::string& name) {
    const auto place = std::ranges::find(names, name);
    if (place != names.end()) return static_cast<std::size_t>(place - names.begin());
    names.push_back(name);
    return names.size() - 1;
  };
  std::map<std::size_t, std::vector<std::size_t>> destinations;
  for (const auto& [from, list] : choices) {
    std::vector<std::size_t>& decks = destinations[number_of(AnyText(from))];
    for (const std::string& to : TextsFrom(list)) decks.push_back(number_of(to));
  }
  std::map<std::size_t, std::size_t> stands;
  for (const auto& [deck, gates] : free) stands[number_of(AnyText(deck))] = py::len(gates);
  std::vector<models::NextDecks> next(names.size());
  for (auto& [from, decks] : destinations) next[from] = {true, std::move(decks)};
  std::vector<std::size_t> free_stands(names.size());
  for (const auto& [deck, count] : stands) free_stands[deck] = count;

  std::vector<std::pair<py::tuple, std::string>> rotations;
  models::RotationSearch search(0, next, free_stands, max_size);
  while (const auto rotation = search.Next()) {
    py::tuple path(rotation->origins.size());
    for (std::size_t i = 0; i < rotation->origins.size(); ++i) path[i] = names[rotation->origins[i]];
    rotations.emplace_back(std::move(path), names[rotation->last]);
  }
  return rotations;
}

}  // namespace

AERODT_PYTHON_BINDING(rotation_dispatch, "network_slots", "aam_fleet") {
  module.attr("WAVE_S") = models::kDispatchWaveS;
  module.attr("LOOKAHEAD_S") = models::kDispatchLookaheadS;
  module.attr("GROUP_TRIALS") = models::kDenseGroupTrials;
  module.def("optimize", &Optimize, py::arg("model"), py::arg("catalog"), py::kw_only(), py::arg("fleet"), py::arg("stands"),
             py::arg("demand"), py::arg("start_minutes"), py::arg("end_minutes"), py::arg("seed"), py::arg("names"),
             py::arg("scenario_date"), py::arg("on_progress"), py::arg("charger_gates"), py::arg("demand_release"),
             py::arg("manual_preference"), py::arg("passenger_limits"), py::arg("objective"));
  module.def("rotations", &Rotations, py::arg("origin"), py::arg("choices"), py::arg("free"), py::arg("max_size"));
}
