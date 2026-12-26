#include "aerodt/intelligence/prediction/landing_assist/pad_guidance.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cell_arrays.hpp"
#include "aerodt/communication/python/landing_records.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using namespace aerodt::intelligence::prediction::landing_assist;

namespace {

using Flags = python::CellArray<bool>;
using Figures = python::CellArray<float>;

[[nodiscard]] contracts::LandingPhase PhaseOf(const std::string& name) {
  using contracts::LandingPhase;
  for (const LandingPhase phase : {LandingPhase::kApproach, LandingPhase::kReposition, LandingPhase::kDecision,
                                   LandingPhase::kDescent, LandingPhase::kLanded}) {
    if (name == NameOf(phase)) return phase;
  }
  throw std::invalid_argument("no phase of a landing: " + name);
}

[[nodiscard]] py::tuple StatusOfPad(const PadAreas& areas, const Figures& probability, const Flags& fresh, const Flags& seen,
                                    double threshold, const std::optional<Flags>& strong,
                                    const std::optional<python::CellArray<double>>& age) {
  const std::size_t count = areas.fato.size();
  std::optional<CellMask> counted;
  if (strong) {
    const auto flags = python::CellValues(*strong, count);
    counted.emplace(flags.begin(), flags.end());
  }
  const PadView view = ViewOfPad(areas, python::CellValues(probability, count), python::CellValues(fresh, count),
                                 python::CellValues(seen, count), threshold, counted ? &*counted : nullptr,
                                 age ? python::CellValues(*age, count) : std::span<const double>());
  return py::make_tuple(NameOf(view.status), view.coverage, view.occupied_cells);
}

[[nodiscard]] py::dict SensingOf(const python::CellArray<double>& centers, const py::handle& pose, const Flags& measured,
                                 const Flags& known, const Figures& persistence, const Figures& last_elevated) {
  using namespace py::literals;
  const auto cells = python::RowsOf<2, CellCentre>(centers);
  const std::size_t count = cells.size();
  // Only the place of the vehicle counts, so the record may hold nothing else.
  contracts::LandingPose where;
  where.x = pose["x"].cast<double>();
  where.y = pose["y"].cast<double>();
  const SensingQuality quality =
      Sensing(cells, where, python::CellValues(measured, count), python::CellValues(known, count),
              python::CellValues(persistence, count), python::CellValues(last_elevated, count));
  return py::dict("clutter"_a = quality.clutter, "degraded"_a = quality.degraded);
}

}  // namespace

AERODT_PYTHON_BINDING(pad_guidance, "contracts_landing_assist") {
  module.attr("STALE_S") = kStaleS;

  py::class_<PadAreas>(module, "PadAreas")
      .def(py::init([](const python::CellArray<double>& centers, const contracts::PadGeometry& pad) {
             return PadAreas(python::RowsOf<2, CellCentre>(centers), pad);
           }),
           py::arg("centers"), py::arg("pad"))
      .def_property_readonly("tlof", [](const PadAreas& self) { return python::NewMask(self.tlof); })
      .def_property_readonly("fato", [](const PadAreas& self) { return python::NewMask(self.fato); });

  module.def(
      "strong_evidence",
      [](const Flags& measured, const Figures& returns_a_frame, const Figures& persistence, const Figures& raised_share,
         const Flags& confirmed) {
        const auto count = static_cast<std::size_t>(measured.size());
        return python::NewMask(StrongEvidence(python::CellValues(measured, count), python::CellValues(returns_a_frame, count),
                                              python::CellValues(persistence, count), python::CellValues(raised_share, count),
                                              python::CellValues(confirmed, count)));
      },
      py::arg("measured"), py::arg("returns_a_frame"), py::arg("persistence"), py::arg("raised_share"), py::arg("confirmed"),
      "Cells whose evidence may count while the sensors look through clutter.");
  module.def("sensing", &SensingOf, py::arg("centers"), py::arg("pose"), py::arg("measured"), py::arg("known"),
             py::arg("persistence"), py::arg("last_elevated"),
             "How much of what the sensors return round the vehicle is clutter, and whether that is too much.");
  module.def("pad_status", &StatusOfPad, py::arg("areas"), py::arg("probability"), py::arg("fresh"), py::arg("seen"),
             py::arg("threshold") = 0.5, py::arg("strong") = py::none(), py::arg("age") = py::none(),
             "The status of the pad, the fresh share of its touchdown area, and how many cells are occupied.");
  module.def(
      "advice", [](const std::string& phase, const std::string& status) { return NameOf(AdviceFor(PhaseOf(phase), PadStatusOf(status))); },
      py::arg("phase"), py::arg("status"));

  py::class_<PadStatusFilter>(module, "PadStatusFilter", "Steadies the pad's status across frames.")
      .def(py::init<int, int, int>(), py::arg("rise") = 2, py::arg("window") = 3, py::arg("fall") = 3)
      .def(
          "update", [](PadStatusFilter& self, const std::string& raw) { return NameOf(self.Update(PadStatusOf(raw))); },
          py::arg("raw_status"));
}
