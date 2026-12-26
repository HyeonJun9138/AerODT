#include "aerodt/visualization/han_bank_terrain.hpp"

#include <algorithm>
#include <array>
#include <cmath>

#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "han_bank_picture.hpp"

namespace aerodt::visualization {
namespace {

using foundation::geodesy::LonLat;

constexpr double kPostsPerDegree = 3600.0;
constexpr std::int64_t kBlockPosts = 128;
constexpr std::int64_t kHaloPosts = 12;  // wider than the widest mean of BankProfile and the 3 x 3 support before it
constexpr std::size_t kBlockSide = kBlockPosts + 1;
constexpr std::size_t kFieldSide = kBlockSide + 2 * kHaloPosts;

// The part of the city the picture covers, a little inside its border.
constexpr double kReachEastDeg = 0.222;
constexpr double kReachNorthDeg = 0.076;
// The levelled band fades out towards the border of the picture.
constexpr double kFadeM = 240.0;

using PostLine = std::array<double, kFieldSide>;

// The posts of a block and its halo along one axis, in degrees.
[[nodiscard]] PostLine PostsOf(std::int64_t block) {
  PostLine degrees;
  for (std::size_t i = 0; i < kFieldSide; ++i) {
    degrees[i] = static_cast<double>(block * kBlockPosts - kHaloPosts + static_cast<std::int64_t>(i)) / kPostsPerDegree;
  }
  return degrees;
}

}  // namespace

HanBankTerrain::HanBankTerrain(std::shared_ptr<const engine::contracts::TerrainSource> source, HanShore shore)
    : source_(std::move(source)), shore_(std::move(shore)) {}

std::string HanBankTerrain::Version() const {
  std::string digits(8, '0');
  std::uint32_t left = shore_.Checksum();
  for (auto digit = digits.rbegin(); digit != digits.rend(); ++digit, left >>= 4) *digit = "0123456789abcdef"[left & 15];
  return "bank1-" + digits;
}

void HanBankTerrain::Apply(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                           std::span<double> height_m, std::span<const double> coverage) const {
  Move([&](std::size_t i) { return LonLat{longitude_deg[i], latitude_deg[i]}; }, height_m, coverage);
}

void HanBankTerrain::ApplyGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                               std::span<double> height_m, std::span<const double> coverage) const {
  const std::size_t columns = longitude_deg.size();
  Move([&](std::size_t i) { return LonLat{longitude_deg[i % columns], latitude_deg[i / columns]}; }, height_m, coverage);
}

template <typename PlaceAt>
void HanBankTerrain::Move(PlaceAt place_at, std::span<double> height_m, std::span<const double> coverage) const {
  std::optional<BlockNumber> number;  // of `block`; neighbours in the list mostly share one
  std::shared_ptr<const Block> block;
  for (std::size_t i = 0; i < height_m.size(); ++i) {
    const auto [longitude, latitude] = place_at(i);
    if (!(std::fabs(longitude - kPictureCentre.longitude_deg) < kReachEastDeg &&
          std::fabs(latitude - kPictureCentre.latitude_deg) < kReachNorthDeg && coverage[i] >= 1.0)) {
      continue;
    }
    const double x = longitude * kPostsPerDegree;
    const double y = latitude * kPostsPerDegree;
    const BlockNumber here{static_cast<std::int64_t>(std::floor(x / kBlockPosts)),
                           static_cast<std::int64_t>(std::floor(y / kBlockPosts))};
    if (number != here) {
      block = BlockAt(here);
      number = here;
    }
    if (block->empty()) continue;
    height_m[i] += Interpolate(*block, kBlockSide, x - static_cast<double>(here.column * kBlockPosts),
                               y - static_cast<double>(here.row * kBlockPosts));
  }
}

// The source is asked without the lock: it may need Python, and whoever holds Python may be waiting here. Two threads may work
// out the same block; both come to the same numbers.
std::shared_ptr<const HanBankTerrain::Block> HanBankTerrain::BlockAt(const BlockNumber& number) const {
  {
    const std::scoped_lock lock(adding_);
    if (const auto found = blocks_.find(number); found != blocks_.end()) return found->second;
  }
  auto block = std::make_shared<const Block>(Work(number));
  const std::scoped_lock lock(adding_);
  return blocks_.try_emplace(number, std::move(block)).first->second;
}

HanBankTerrain::Block HanBankTerrain::Work(const BlockNumber& number) const {
  const PostLine longitudes = PostsOf(number.column);
  const PostLine latitudes = PostsOf(number.row);
  const auto [distance, margin] = shore_.FieldAt(longitudes, latitudes);
  bool river = false;
  bool land = false;
  for (std::size_t i = 0; i < distance.size(); ++i) {
    river |= distance[i] > kOnWaterM && margin[i] > 0;
    land |= distance[i] < kOnLandM;
  }
  if (!river || !land) return {};

  std::vector<double> heights(distance.size());
  std::vector<double> coverages(distance.size());
  source_->SampleGrid(longitudes, latitudes, heights, coverages);
  std::vector<std::uint8_t> known(distance.size());
  for (std::size_t i = 0; i < known.size(); ++i) known[i] = coverages[i] >= 1.0 && margin[i] > 0;
  const std::vector<double> levelled = BankProfile({kFieldSide, kFieldSide, heights, known, distance}).value_or(heights);

  Block added;
  added.reserve(kBlockSide * kBlockSide);
  for (std::size_t row = kHaloPosts; row < kHaloPosts + kBlockSide; ++row) {
    for (std::size_t column = kHaloPosts; column < kHaloPosts + kBlockSide; ++column) {
      const std::size_t i = row * kFieldSide + column;
      added.push_back(static_cast<float>((levelled[i] - heights[i]) * Fade(margin[i] / kFadeM)));
    }
  }
  return added;
}

}  // namespace aerodt::visualization
