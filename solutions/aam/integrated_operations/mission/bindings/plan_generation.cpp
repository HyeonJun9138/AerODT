#include <algorithm>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/fleet_values.hpp"
#include "aerodt/communication/python/route_network_face.hpp"
#include "aerodt/models/marking_records.hpp"
#include "aerodt/solutions/aam/mission/leg_timings.hpp"
#include "aerodt/solutions/aam/mission/timetable_generation.hpp"
#include "aerodt/solutions/aam/mission/timetable_request.hpp"
#include "timetable_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace models = aerodt::models;
namespace python = aerodt::solutions::aam::mission::python;
using aerodt::foundation::records::Json;
using mission::CapacityReference;
using mission::PlanningSurvey;
using mission::TimedAircraft;
using mission::TimetableRequest;

namespace {

// A refused request is the module's own GenerationError(words, field).
void TranslateGenerationRefusals() {
  static const bool done = [] {
    py::register_local_exception_translator([](std::exception_ptr pointer) {
      try {
        if (pointer) std::rethrow_exception(pointer);
      } catch (const mission::GenerationRefused& refusal) {
        const py::object kind =
            py::module_::import("solutions.aam.integrated_operations.mission.plan_generation").attr("GenerationError");
        const py::object error = kind(python::FromJson(Json(refusal.Words())), refusal.Field());
        PyErr_SetObject(kind.ptr(), error.ptr());
      }
    });
    return true;
  }();
  (void)done;
}

[[nodiscard]] py::tuple PairOf(const models::DeckLeg& leg) { return py::make_tuple(leg.from, leg.to); }

[[nodiscard]] Json FleetRows(const py::dict& request, const py::dict& stands, const py::object& layouts,
                             const py::object& catalog) {
  std::vector<mission::AircraftPlaces> decks;
  for (const auto& [port, names] : stands) {
    mission::AircraftPlaces& deck = decks.emplace_back();
    deck.vertiport = python::AnyText(port);
    for (const py::handle name : names) deck.stands.push_back(python::AnyText(name));
    if (!layouts.is_none() && layouts.contains(port))
      deck.markings = models::marking_records::MarkingsOf(python::PythonRecord(layouts[port]));
  }
  TimetableRequest asked;
  if (const auto fleet = python::PythonRecord(request).Find("fleet"); fleet && fleet->Truthy()) {
    for (const py::handle row : fleet->Value()) asked.fleet.push_back(mission::DeckFleet::FromRecord(python::ToJson(row)));
  }
  if (request.contains("fleet_policy")) {
    asked = TimetableRequest::FromRecord(python::ToJson(request));
  }
  Json::List rows;
  for (const models::FleetAircraft& aircraft : mission::FleetOf(asked, decks, python::CatalogFrom(catalog)))
    rows.push_back(mission::ToRecord(aircraft));
  return rows;
}

[[nodiscard]] py::tuple BuildTimings(const py::iterable& pairs, const py::iterable& records, const py::object& network,
                                     const py::dict& profile, const py::object& on_step, bool all_options,
                                     const py::object& planning, PlanningSurvey* survey, const TimedAircraft& aircraft) {
  std::vector<models::DeckLeg> asked;
  for (const py::handle pair : pairs) asked.push_back({python::AnyText(pair["from"]), python::AnyText(pair["to"])});
  const auto ports = python::PortsFrom(records);
  const auto drawn = python::NetworkOf(network);
  const mission::TimingSources sources{.ports = *ports,
                                       .network = *drawn,
                                       .aircraft = aircraft,
                                       .profile = python::ProfileFrom(profile),
                                       .planning = models::PlanningValues::FromRecord(python::ToJson(planning)),
                                       .survey = survey,
                                       .every_pad = all_options};
  mission::LegProgress progress;
  if (python::Truthy(on_step)) {
    progress = [&](std::int64_t step, std::int64_t total) { python::CallPython<void>("on_step", on_step, step, total); };
  }
  const mission::LegTimings made = mission::TimeLegs(asked, sources, progress);
  py::dict timings;
  for (const models::RotationLeg& leg : made.legs) {
    py::list options;
    for (const models::RotationOption& option : leg.options) options.append(python::FromJson(mission::ToRecord(option)));
    timings[PairOf({leg.origin, leg.destination})] = all_options ? py::object(options) : py::object(options[0]);
  }
  py::dict blocked;
  for (const auto& [leg, reason] : made.blocked) blocked[PairOf(leg)] = reason;
  return py::make_tuple(timings, made.Notes(), blocked);
}

// {answer, csv, summary, notes, review}: the summary, the notes and the flights are the same objects everywhere.
[[nodiscard]] py::dict RecordOf(const mission::GeneratedTimetable& made) {
  mission::GeneratedTimetable::SharedRecord shared;
  {
    const py::gil_scoped_release others;
    shared = made.ToSharedRecord();
  }
  const py::dict answer = python::FromJson(shared.answer);
  py::dict review;
  for (const char* const name : {"summary", "notes", "flights"}) review[name] = answer[name];
  for (const auto& [name, value] : shared.review.AsRecord().Members()) review[py::str(name)] = python::FromJson(value);
  py::dict result;
  result["answer"] = answer;
  result["csv"] = made.file;
  result["summary"] = answer["summary"];
  result["notes"] = answer["notes"];
  result["review"] = review;
  return result;
}

// `capacity_cache` is a dict of the caller: its "values" are the trials of the last request for a share of the capacity.
[[nodiscard]] py::object Generate(const py::dict& request, const py::object& vertiports, const py::object& network,
                                  std::shared_ptr<TimedAircraft> aircraft, const py::dict& profile, const py::object& catalog,
                                  std::shared_ptr<models::EnergyTable> packs, const py::object& on_progress,
                                  const py::object& fleet_override, const py::object& capacity_cache, bool preview,
                                  const py::object& survey_factory) {
  const TimetableRequest asked = TimetableRequest::FromRecord(python::ToJson(request));
  const bool compared = !capacity_cache.is_none() && asked.demand_mode == mission::DemandMode::kCapacity;
  py::list records;  // those that are planned with, for the survey
  mission::GenerationSources sources{
      .ports = [&](const std::vector<std::string>& ids) {
        const py::gil_scoped_acquire locked;
        const auto all = python::CallPython<py::object>("vertiports", vertiports);
        for (const py::handle record : all) {
          const auto id = python::PythonRecord(record).Find("id");
          if (id && id->IsText() && std::ranges::find(ids, id->AsText()) != ids.end()) records.append(record);
        }
        return python::PortsFrom(records, compared);
      },
      .network = [&] {
        const py::gil_scoped_acquire locked;
        return python::NetworkOf(python::CallPython<py::object>("network", network));
      },
      .aircraft = std::move(aircraft),
      .profile = python::ProfileFrom(profile),
      .catalog = python::CatalogFrom(catalog),
      .packs = std::move(packs)};
  if (python::Truthy(survey_factory)) {
    sources.survey = [&] {
      const py::gil_scoped_acquire locked;
      return python::CallPython<std::shared_ptr<PlanningSurvey>>("survey_factory", survey_factory, records);
    };
  }
  mission::GenerationOptions options;
  if (!fleet_override.is_none()) options.fleet = python::FleetFrom(fleet_override);
  std::shared_ptr<const CapacityReference> reference;
  if (compared) {
    options.capacity_reference = &reference;
    if (const auto kept = python::PythonRecord(capacity_cache).Find("values"))
      reference = kept->Value().cast<std::shared_ptr<CapacityReference>>();
  }
  const std::shared_ptr<const CapacityReference> before = reference;
  const auto keep = [&] {
    if (reference != before) capacity_cache["values"] = std::const_pointer_cast<CapacityReference>(reference);
  };
  mission::GenerationProgress progress;
  if (python::Truthy(on_progress)) {
    progress = [&](std::int64_t percent, std::string_view phase, const std::string& message) {
      python::CallPython<void>("on_progress", on_progress, percent, phase, message);
    };
  }
  if (preview && asked.demand_mode == mission::DemandMode::kCapacity) {
    std::optional<mission::CapacityOutcome> outcome;
    {
      const py::gil_scoped_release unlocked;
      outcome = mission::MeasureCapacity(asked, sources, options, progress);
    }
    keep();
    py::dict summary;
    summary["capacity"] = python::FromJson(outcome->ToRecord());
    summary["seed"] = asked.seed;
    summary["demand_mode"] = TextOf(asked.demand_mode);
    py::dict result;
    result["summary"] = summary;
    return result;
  }
  std::optional<mission::GeneratedTimetable> made;
  try {
    const py::gil_scoped_release unlocked;
    made = mission::GenerateTimetable(asked, sources, options, progress);
  } catch (...) {
    keep();
    throw;
  }
  keep();
  return RecordOf(*made);
}

}  // namespace

AERODT_PYTHON_BINDING(plan_generation, "turnaround_planning", "models_uam_energy") {
  python::TranslateRefusals();
  TranslateGenerationRefusals();
  py::list phases;
  for (const mission::GenerationPhaseInfo& phase : mission::GenerationPhases())
    phases.append(py::make_tuple(phase.name, phase.label, phase.end_percent));
  module.attr("PHASES") = py::tuple(phases);
  py::class_<CapacityReference, std::shared_ptr<CapacityReference>>(
      module, "CapacityReference", "The complete trials of one request, good for every share of its capacity.");
  module.def("validate_request", [](const py::object& raw) {
    return TimetableRequest::Validated(PyDict_Check(raw.ptr()) ? python::ToJson(raw) : Json(), &mission::DrawSeed).ToRecord();
  }, py::arg("raw"));
  module.def("fleet_rows", &FleetRows, py::arg("request"), py::arg("stands"), py::arg("layouts"), py::arg("catalog"));
  module.def("build_timings", &BuildTimings, py::arg("pairs"), py::arg("records"), py::arg("network"), py::arg("profile"),
             py::kw_only(), py::arg("on_step"), py::arg("all_options"), py::arg("planning"), py::arg("survey"),
             py::arg("aircraft"));
  module.def("generate", &Generate, py::arg("request"), py::kw_only(), py::arg("vertiports"), py::arg("network"),
             py::arg("aircraft"), py::arg("profile"), py::arg("catalog"), py::arg("packs"), py::arg("on_progress"),
             py::arg("fleet_override"), py::arg("capacity_cache"), py::arg("preview"), py::arg("survey_factory"));
  module.def("empty_reason", [](const Json& summary) {
    const mission::EmptyReason reason = ReasonOf(mission::EmptyDay::FromSummary(summary));
    return py::make_tuple(reason.field, reason.words);
  }, py::arg("summary"), "What to change, and why the day is empty.");
}
