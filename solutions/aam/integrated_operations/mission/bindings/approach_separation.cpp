#include "aerodt/solutions/aam/mission/approach_separation.hpp"

#include <cstddef>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::engine::contracts::SeparationRow;
using aerodt::foundation::geodesy::Geodetic;

namespace {

using namespace aerodt::communication::python;

std::vector<SeparationRow> RowsOf(const py::object& observations) {
  const Items items(observations);
  std::vector<SeparationRow> rows;
  rows.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) rows.push_back(SeparationRowOf(items[i]));
  return rows;
}

}  // namespace

AERODT_PYTHON_BINDING(approach_separation) {
  module.def("clear_transfer", [](const py::object& own, const Geodetic& target, const py::object& observations,
                                  const py::object& policy) {
    return mission::IsSeparationClear(SeparationRowOf(own), target, RowsOf(observations), PilotPolicyOf(policy));
  }, py::arg("own"), py::arg("target"), py::arg("observations"), py::arg("policy"));
  module.def("candidates", [](const py::object& own, const py::object& observations, const py::object& policy) {
    return mission::SeparationCandidates(SeparationRowOf(own), RowsOf(observations), PilotPolicyOf(policy));
  }, py::arg("own"), py::arg("observations"), py::arg("policy"));
}
