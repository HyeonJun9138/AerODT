// Lets the tests put the folding of capital letters next to Python's own.
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/text/case_folding.hpp"

AERODT_PYTHON_BINDING(case_folding_checks) {
  // Texts cross as bytes: a lone surrogate has no other way.
  module.def("case_folded", [](const std::string& given) { return py::bytes(aerodt::foundation::text::CaseFolded(given)); });
}
