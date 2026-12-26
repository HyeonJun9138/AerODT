#pragma once

// The banks of the Han river as the map draws them. For the picture only, never for a simulation.
//
// Beside the river the bare-earth heights ripple from post to post. HanBankTerrain levels a band along the shore line and
// leaves the source as it is. Which side of the line a place lies on comes from the picture of distances the water itself is
// drawn with, so flats on land are told from river, islands and piers. The work is done on a fixed lattice of one arcsecond,
// block by block with a halo around each, so asking for another tile or level cannot move a bank.

#include <compare>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/terrain_source.hpp"

namespace aerodt::visualization {

// Where the crossings of some meridians and parallels lie, one parallel after the other.
struct ShoreField {
  std::vector<double> distance_m;  // from the shore line, above zero on water. The picture knows 64 m to either side
  std::vector<double> margin_m;    // to the border of the picture, below zero outside of it
};

// The picture of distances (han_banks.bin, made by tools/visual_assets/build_han_banks.py): one byte for each 12.5 m of a plane
// that touches the earth in the middle of the city, south to north.
class HanShore {
 public:
  // Nothing when the file is missing, damaged or of another make: the map is drawn without levelled banks then.
  [[nodiscard]] static std::optional<HanShore> Read(const std::filesystem::path& file);
  [[nodiscard]] static std::optional<HanShore> Decode(std::span<const std::byte> content);

  [[nodiscard]] ShoreField FieldAt(std::span<const double> longitude_deg, std::span<const double> latitude_deg) const;
  [[nodiscard]] std::uint32_t Checksum() const { return checksum_; }

 private:
  HanShore(std::vector<std::uint8_t> pixels, std::uint32_t checksum) : pixels_(std::move(pixels)), checksum_(checksum) {}

  std::vector<std::uint8_t> pixels_;
  std::uint32_t checksum_{};
};

// Heights on a regular grid, one row after the other, and what is known of each place.
struct BankField {
  std::size_t rows{};
  std::size_t columns{};
  std::span<const double> height_m;
  std::span<const std::uint8_t> known;  // zero where the height does not count
  std::span<const double> distance_m;   // as in ShoreField
};

// The heights with both sides of the shore line levelled. Nothing when the field shows no level water to measure the river by:
// the heights stay as they are.
[[nodiscard]] std::optional<std::vector<double>> BankProfile(const BankField& field);

// Several threads may ask at once.
class HanBankTerrain {
 public:
  HanBankTerrain(std::shared_ptr<const engine::contracts::TerrainSource> source, HanShore shore);

  // Names the picture. A tile drawn with it is another version than one without.
  [[nodiscard]] std::string Version() const;

  // Moves the heights the source gave for these places. Only places close to the river that are fully known change.
  void Apply(std::span<const double> longitude_deg, std::span<const double> latitude_deg, std::span<double> height_m,
             std::span<const double> coverage) const;
  // The same for every crossing of some meridians and parallels, one parallel after the other.
  void ApplyGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg, std::span<double> height_m,
                 std::span<const double> coverage) const;

 private:
  // What the banks add to the posts of a block, those of its north and east border included; empty where there is no bank.
  using Block = std::vector<float>;
  struct BlockNumber {
    std::int64_t column{};
    std::int64_t row{};
    friend auto operator<=>(const BlockNumber&, const BlockNumber&) = default;
  };

  template <typename PlaceAt>
  void Move(PlaceAt place_at, std::span<double> height_m, std::span<const double> coverage) const;
  [[nodiscard]] std::shared_ptr<const Block> BlockAt(const BlockNumber& number) const;
  [[nodiscard]] Block Work(const BlockNumber& number) const;

  std::shared_ptr<const engine::contracts::TerrainSource> source_;
  HanShore shore_;
  mutable std::mutex adding_;
  mutable std::map<BlockNumber, std::shared_ptr<const Block>> blocks_;  // the picture covers fewer than a hundred
};

}  // namespace aerodt::visualization
