#include <array>
#include <map>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/models/terminal_design.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;
using models::FloorPoint;
using models::TerminalDesign;

namespace {

[[nodiscard]] py::tuple Pair(const FloorPoint& point) { return py::make_tuple(point[0], point[1]); }
[[nodiscard]] py::tuple Pair(const models::Spread& spread) { return py::make_tuple(spread.mean, spread.deviation); }

// The kinds of facility as Python reads them: {id: {label, size, height, role, ...}} with only what a kind has.
[[nodiscard]] py::dict Kinds() {
  py::dict kinds;
  for (const models::FacilitySpec& spec : models::FacilitySpecs()) {
    py::dict kind;
    kind["label"] = spec.label;
    kind["size"] = Pair(spec.size_m);
    kind["height"] = spec.height_m;
    kind["role"] = models::NameOf(spec.role);
    if (spec.service) kind["service"] = Pair(*spec.service);
    if (spec.queue) kind["queue"] = Pair(*spec.queue);
    if (spec.area) kind["area"] = models::NameOf(*spec.area).id;
    if (spec.service_s) kind["service_s"] = Pair(*spec.service_s);
    if (spec.staffed) kind["staffed"] = *spec.staffed;
    if (spec.through) kind["through"] = Pair(*spec.through);
    if (spec.standing) kind["standing"] = *spec.standing;
    if (spec.servers) kind["servers"] = *spec.servers;
    if (spec.staff) kind["staff"] = Pair(*spec.staff);
    if (!spec.seats.empty()) {
      py::tuple seats(spec.seats.size());
      for (std::size_t i = 0; i < spec.seats.size(); ++i)
        seats[i] = py::make_tuple(spec.seats[i].at[0], spec.seats[i].at[1], spec.seats[i].heading_deg);
      kind["seats_m"] = seats;
    }
    kinds[py::str(std::string(spec.id))] = kind;
  }
  return kinds;
}

}  // namespace

AERODT_PYTHON_BINDING(terminal_design) {
  const Json default_name(models::kDefaultTerminalName);
  module.attr("KINDS") = Kinds();
  module.def(
      "validate",
      [](const Json& raw, const std::optional<std::vector<std::string>>& stands) {
        return TerminalDesign::Validated(raw, stands).ToRecord();
      },
      py::arg("raw"), py::arg("stands") = py::none());
  module.def(
      "check",
      [](const Json& terminal, const std::vector<std::string>& stands) {
        Json::List findings;
        for (const models::DesignFinding& finding : models::CheckTerminal(TerminalDesign::FromRecord(terminal), stands))
          findings.push_back(finding.ToRecord());
        return Json(std::move(findings));
      },
      py::arg("terminal"), py::arg("stands") = std::vector<std::string>());
  module.def(
      "template",
      [](const std::vector<std::string>& stands, const Json& name) { return models::TerminalFor(stands, name).ToRecord(); },
      py::arg("stands") = std::vector<std::string>{"G1", "G2", "G3", "G4"}, py::arg("name") = default_name);
  module.def(
      "fit",
      [](const Json& storey, const std::vector<std::string>& stands, const Json& name,
         const std::optional<std::map<std::string, FloorPoint>>& stand_points) {
        return models::FitTerminal(models::TerminalStorey::FromRecord(storey), stands, name,
                                   stand_points.value_or(std::map<std::string, FloorPoint>()))
            .ToRecord();
      },
      py::arg("storey"), py::arg("stands"), py::arg("name") = default_name, py::arg("stand_points") = py::none());
  module.def("describe", &models::TerminalOptions);
  module.def(
      "footprint",
      [](const Json& item) {
        std::vector<py::tuple> corners;
        for (const FloorPoint& corner : models::Facility::FromRecord(item).Footprint()) corners.push_back(Pair(corner));
        return corners;
      },
      py::arg("item"));
  module.def(
      "service_point", [](const Json& item) { return Pair(models::Facility::FromRecord(item).ServicePoint()); },
      py::arg("item"));
  module.def(
      "queue_slot",
      [](const Json& item, std::size_t index, double spacing) {
        return Pair(models::Facility::FromRecord(item).QueueSlot(index, spacing));
      },
      py::arg("item"), py::arg("index"), py::arg("spacing") = models::kQueueSpacingM);
}
