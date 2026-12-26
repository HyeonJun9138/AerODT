#pragma once

// Finished entities of the twin: made once, never changed, read by any thread. They come with their own text for the live
// stream, so that every audience and every browser gets the same one without writing it again.

#include <span>
#include <string>

#include "aerodt/engine/contracts/live.hpp"

namespace aerodt::engine::contracts {

class LiveEntities {
 public:
  virtual ~LiveEntities() = default;
  [[nodiscard]] virtual std::span<const TwinEntity> All() const = 0;
  // The `entities` array of a message of the live stream.
  [[nodiscard]] virtual const std::string& Text() const = 0;
};

}  // namespace aerodt::engine::contracts
