#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/solutions/satellite/orbit_design/analysis.hpp"

namespace design = aerodt::solutions::satellite::orbit_design;
namespace simulation = aerodt::solutions::satellite::mission_simulation;
using aerodt::foundation::records::Json;

namespace {

// Names as places, given out as they are met.
class Places {
 public:
  [[nodiscard]] std::size_t Of(const std::string& name) {
    const auto [found, met] = places_.try_emplace(name, names_.size());
    if (met) names_.push_back(name);
    return found->second;
  }
  [[nodiscard]] const std::vector<std::string>& Names() const { return names_; }

 private:
  std::map<std::string, std::size_t> places_;
  std::vector<std::string> names_;
};

// The bookkeeping of one observation on its own, by the names of the satellites.
class NamedOpportunity {
 public:
  NamedOpportunity(const Json& request, const Json& config, std::size_t samples)
      : opportunity_(design::ObservationRequest::FromRecord(request, simulation::Configuration::FromRecord(config, 0.0)),
                     samples) {}
  void Sample(std::size_t index, const std::set<std::string>& observers, bool lit, const std::set<std::string>& connected) {
    opportunity_.Sample(index, PlacesOf(observers), lit, PlacesOf(connected));
  }
  [[nodiscard]] Json Report(double span_s) const { return opportunity_.Report(span_s).ToRecord(); }

 private:
  [[nodiscard]] design::Opportunity::Satellites PlacesOf(const std::set<std::string>& names) {
    design::Opportunity::Satellites places;
    for (const std::string& name : names) places.insert(places_.Of(name));
    return places;
  }

  design::Opportunity opportunity_;
  Places places_;
};

[[nodiscard]] std::map<std::string, std::int64_t> Reachable(const std::set<std::string>& grounded,
                                                            const std::map<std::string, std::vector<std::string>>& neighbours,
                                                            const std::set<std::pair<std::string, std::string>>& up) {
  Places places;
  std::vector<std::size_t> sources;
  for (const std::string& name : grounded) sources.push_back(places.Of(name));
  design::Network network;
  std::vector<bool> pair_up;
  std::vector<std::pair<std::size_t, design::Network::Neighbour>> ways;
  for (const auto& [name, others] : neighbours) {
    const std::size_t at = places.Of(name);
    for (const std::string& other : others) {
      ways.push_back({at, {places.Of(other), pair_up.size()}});
      pair_up.push_back(up.contains({name, other}) || up.contains({other, name}));
    }
  }
  network.neighbours.resize(places.Names().size());
  for (const auto& [at, way] : ways) network.neighbours[at].push_back(way);
  const auto hops = design::HopsFrom(sources, network, pair_up);
  std::map<std::string, std::int64_t> reached;
  for (std::size_t place = 0; place < hops.size(); ++place) {
    if (hops[place]) reached.emplace(places.Names()[place], *hops[place]);
  }
  return reached;
}

[[nodiscard]] Json Analyse(const Json& config, double epoch_unix_s, const Json& hours, const std::optional<Json>& opportunity) {
  const simulation::Configuration configuration = simulation::Configuration::FromRecord(config, epoch_unix_s);
  std::optional<design::ObservationRequest> request;
  if (opportunity) request = design::ObservationRequest::FromRecord(*opportunity, configuration);
  const py::gil_scoped_release unlocked;
  return design::Analyse(configuration, hours.AsReal(), request).ToRecord(config, hours.AsNumber());
}

}  // namespace

AERODT_PYTHON_BINDING(orbit_design_analysis) {
  module.attr("SAMPLE_S") = design::kSampleS;
  module.attr("RING_POINTS") = design::kRingPoints;
  module.def("analyse", &Analyse, py::arg("config"), py::arg("epoch_unix_s"), py::arg("hours"), py::arg("opportunity"));
  module.def("reachable", &Reachable, py::arg("grounded"), py::arg("neighbours"), py::arg("up"));
  py::class_<NamedOpportunity>(module, "Opportunity")
      .def(py::init<const Json&, const Json&, std::size_t>(), py::arg("request"), py::arg("config"), py::arg("samples"))
      .def("sample", &NamedOpportunity::Sample, py::arg("index"), py::arg("observers"), py::arg("lit"), py::arg("connected"))
      .def("report", &NamedOpportunity::Report, py::arg("span_s"));
}
