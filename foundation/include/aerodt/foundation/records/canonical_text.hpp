#pragma once

// The one text that stands for a record: keys in the order of their letters, nothing between the parts, every letter as it is.
//
// It is `Dump({.ascii_only = false, .sort_keys = true, .compact = true})`, so two records have the same text exactly when
// Python's json.dumps writes them alike: 1 and 1.0 are two texts, the order of the members does not matter. Identities of saved
// days are hashes of it. The text goes to the end of a buffer that many records share: the events of a busy day are 94,000
// records and 19 MB, and none of them needs memory of its own.

#include <string>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::foundation::records {

void AppendCanonicalText(std::string& text, const Json& value);
[[nodiscard]] std::string CanonicalText(const Json& value);

}  // namespace aerodt::foundation::records
