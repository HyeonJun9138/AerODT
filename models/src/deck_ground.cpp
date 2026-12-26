#include "aerodt/models/deck_ground.hpp"

#include <stdexcept>

#include "aerodt/models/deck_ground_records.hpp"

namespace aerodt::models {

DeckGround DeckGround::FromRecord(const foundation::records::Json& layout) { return deck_ground_records::GroundOf(layout); }

std::int64_t CarrierCount(std::size_t gates, std::optional<std::int64_t> configured) {
  if (configured) {
    if (*configured < 1 || *configured > static_cast<std::int64_t>(gates)) {
      throw std::invalid_argument("carrier_count: expected an integer from 1 to the number of gates");
    }
    return *configured;
  }
  if (gates <= 3) return 1;
  if (gates <= 6) return 2;
  return gates <= 12 ? 3 : 4;
}

}  // namespace aerodt::models
