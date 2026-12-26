// Lets the tests put the identities of records next to Python's json and hashlib.
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/records/canonical_text.hpp"

using namespace aerodt::foundation;

AERODT_PYTHON_BINDING(identity_checks) {
  module.def("canonical_text", [](const records::Json& value) { return records::CanonicalText(value); });
  module.def("sha256_of_pieces", [](const std::vector<py::bytes>& pieces) {
    hash::Sha256Stream stream;
    std::vector<std::string> digests;
    for (const auto& piece : pieces) {
      stream.Add(std::string(piece));
      digests.push_back(stream.HexDigest());
    }
    return digests;
  });
}
