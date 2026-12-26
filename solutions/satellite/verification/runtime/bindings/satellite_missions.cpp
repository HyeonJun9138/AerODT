#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/solutions/satellite/verification/missions.hpp"

namespace python = aerodt::communication::python;
namespace simulation = aerodt::solutions::satellite::mission_simulation;
namespace verification = aerodt::solutions::satellite::verification;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::OrNull;
using verification::Mission;
using verification::MissionJudgement;
using verification::PlannedFault;
using verification::Run;
using verification::StoryOf;

namespace {

[[nodiscard]] py::tuple Judge(const Mission& self) {
  const MissionJudgement judged = self.Judge();
  Json checks = Json::Array();
  for (const verification::MissionCheck& check : judged.checks) checks.Append(check.ToRecord());
  return py::make_tuple(python::FromJson(checks), judged.duration_s, judged.recovery_s);
}

[[nodiscard]] Json PlanOf(const Mission& self) {
  Json plan = Json::Array();
  for (const PlannedFault& planned : self.Plan()) {
    Json item = planned.ToRecord();
    item.Set("done_s", OrNull(planned.done_s));
    plan.Append(std::move(item));
  }
  return plan;
}

[[nodiscard]] std::shared_ptr<simulation::ClusterFunctions> FunctionsOf(const std::string& story, bool priority, bool reroute,
                                                                        bool rereplicate, const std::string& area) {
  return std::make_shared<simulation::ClusterFunctions>(
      verification::ClusterRulesOf(StoryOf(story).story, {priority, reroute, rereplicate}, area));
}

[[nodiscard]] double StartS(const std::string& story, const Json& configuration, double epoch_unix_s, const Json& area) {
  return verification::StartS(StoryOf(story).story, simulation::Configuration::FromRecord(configuration, epoch_unix_s),
                              simulation::Target::FromRecord(area));
}

}  // namespace

AERODT_PYTHON_BINDING(satellite_missions, "satellite_run", "cluster_functions") {
  module.attr("HORIZON_S") = Mission::kHorizonS;
  module.attr("SCENE_MB") = Mission::kSceneMb;
  Json stories = Json::Object();
  Json imaging = Json::Array();
  for (const verification::StoryDescription& story : verification::Stories()) {
    stories.Set(
        std::string(story.id),
        Json::Object({{"no", story.number}, {"name", story.name}, {"kind", story.kind}, {"situation", story.situation}}));
    if (story.imaging) imaging.Append(story.id);
  }
  module.attr("SCENARIOS") = python::FromJson(stories);
  module.attr("IMAGING") = python::FromJson(imaging);

  module.def("functions_of", &FunctionsOf, py::arg("story"), py::arg("priority"), py::arg("reroute"), py::arg("rereplicate"),
             py::arg("area"));
  module.def("start_s", &StartS, py::arg("story"), py::arg("config"), py::arg("epoch_unix_s"), py::arg("area"));

  py::class_<Mission>(module, "Mission")
      .def(py::init([](const std::string& story, std::shared_ptr<Run> run, double start_s, std::string area) {
             const verification::StoryDescription& described = StoryOf(story);
             const py::gil_scoped_release unlocked;
             return Mission::Begin(described.story, std::move(run), start_s, std::move(area));
           }),
           py::arg("story"), py::arg("run"), py::arg("start_s"), py::arg("area"))
      .def_property_readonly("id", [](const Mission& self) { return std::string(self.Description().id); })
      .def_property_readonly("start_s", &Mission::StartedS)
      .def_property_readonly("told_s", &Mission::ToldS)
      .def_property_readonly("peak_mb", &Mission::PeakMb)
      .def_property_readonly("plan", &PlanOf)
      .def_property_readonly("done", &Mission::Done)
      .def_property_readonly("finished", &Mission::Finished)
      .def("over", &Mission::Over)
      .def("advance", &Mission::Advance)
      .def("tell", &Mission::Tell, py::arg("steps"), py::call_guard<py::gil_scoped_release>())
      .def("play", &Mission::Play, py::call_guard<py::gil_scoped_release>())
      .def("judge", &Judge)
      .def("digest", &Mission::Digest)
      .def("entry", &Mission::Entry)
      .def("live", &Mission::Live);
}
