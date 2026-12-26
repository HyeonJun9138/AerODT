// Levelling the banks of a field of heights.

#include <algorithm>
#include <cmath>

#include "aerodt/visualization/han_bank_terrain.hpp"
#include "han_bank_picture.hpp"

namespace aerodt::visualization {
namespace {

using Image = std::vector<double>;

struct Shape {
  std::size_t rows{};
  std::size_t columns{};
};

// The mean of the square of 2 * radius + 1 places round every place; outside of the image everything is zero. The sums run from
// the first place to the last, down the columns and then along the rows.
[[nodiscard]] Image BoxMean(const Image& image, const Shape& shape, std::size_t radius) {
  const double length = static_cast<double>(2 * radius + 1);
  const auto mean_along = [length, radius](const double* from, double* to, std::size_t count, std::size_t stride, Image& sums) {
    sums.resize(count + 1);
    sums[0] = 0.0;
    for (std::size_t i = 0; i < count; ++i) sums[i + 1] = sums[i] + from[i * stride];
    for (std::size_t i = 0; i < count; ++i) {
      const std::size_t first = i > radius ? i - radius : 0;
      const std::size_t last = std::min(count, i + radius + 1);
      to[i * stride] = (sums[last] - sums[first]) / length;
    }
  };
  Image sums;
  Image down(image.size());
  for (std::size_t column = 0; column < shape.columns; ++column) {
    mean_along(image.data() + column, down.data() + column, shape.rows, shape.columns, sums);
  }
  Image result(image.size());
  for (std::size_t row = 0; row < shape.rows; ++row) {
    const std::size_t first = row * shape.columns;
    mean_along(down.data() + first, result.data() + first, shape.columns, 1, sums);
  }
  return result;
}

// The heights of the marked places round every place.
struct Level {
  Image share;     // of the square that is marked
  Image mean;      // of the marked heights
  Image variance;  // of the marked heights
};

[[nodiscard]] Level LevelOf(const Image& height, const std::vector<std::uint8_t>& marked, const Shape& shape,
                            std::size_t radius) {
  Image mask(height.size());
  Image first(height.size());
  Image second(height.size());
  for (std::size_t i = 0; i < height.size(); ++i) {
    mask[i] = marked[i] != 0 ? 1.0 : 0.0;
    first[i] = height[i] * mask[i];
    second[i] = height[i] * height[i] * mask[i];
  }
  Level level{BoxMean(mask, shape, radius), BoxMean(first, shape, radius), BoxMean(second, shape, radius)};
  for (std::size_t i = 0; i < height.size(); ++i) {
    const double share = std::max(level.share[i], .0001);
    level.mean[i] /= share;
    level.variance[i] = level.variance[i] / share - level.mean[i] * level.mean[i];
  }
  return level;
}

// A water place of the picture alone is not enough. The 3 x 3 posts round it have to be level in the source as well before they
// tell how high this stretch of the river stands.
[[nodiscard]] std::vector<std::uint8_t> LevelWater(const BankField& field, const Image& height, const Shape& shape) {
  Image known(height.size());
  Image square(height.size());
  for (std::size_t i = 0; i < height.size(); ++i) {
    known[i] = field.known[i] != 0 ? 1.0 : 0.0;
    square[i] = height[i] * height[i];
  }
  const Image known_share = BoxMean(known, shape, 1);
  const Image mean = BoxMean(height, shape, 1);
  const Image mean_square = BoxMean(square, shape, 1);
  std::vector<std::uint8_t> water(height.size());
  for (std::size_t i = 0; i < height.size(); ++i) {
    water[i] = field.known[i] != 0 && field.distance_m[i] > kOnWaterM && known_share[i] > .999 &&
               std::fabs(mean_square[i] - mean[i] * mean[i]) < .12 * .12;
  }
  return water;
}

}  // namespace

// The two sides are measured separately: a roof on land is never dragged across the river.
std::optional<std::vector<double>> BankProfile(const BankField& field) {
  const Shape shape{field.rows, field.columns};
  Image height(field.height_m.size());
  std::vector<std::uint8_t> land(height.size());
  for (std::size_t i = 0; i < height.size(); ++i) {
    height[i] = field.known[i] != 0 ? field.height_m[i] : 0.0;
    land[i] = field.known[i] != 0 && field.distance_m[i] < kOnLandM;
  }
  const std::vector<std::uint8_t> water = LevelWater(field, height, shape);
  if (std::ranges::none_of(water, [](std::uint8_t marked) { return marked != 0; })) return std::nullopt;

  const Level river = LevelOf(height, water, shape, 10);
  // Hills and the backs of steep banks stay. A shoulder is taken from neighbouring land only, without what is left of water
  // under the photograph.
  const Level shoulder = LevelOf(height, land, shape, 4);

  std::vector<double> result(field.height_m.begin(), field.height_m.end());
  for (std::size_t i = 0; i < height.size(); ++i) {
    if (field.known[i] == 0) continue;
    const double h = height[i];
    const double distance = field.distance_m[i];
    const double stage = river.mean[i];
    const double rise = shoulder.mean[i] - stage;
    const double rough = std::max(shoulder.variance[i], 0.0);
    double strength = Fade((river.share[i] - .003) / .085) * Fade(shoulder.share[i] / .18) * (1 - Fade((rough - 16.) / 48.));
    // A level roof or a platform out over the water is no second stage of the river. Mixed stages and banks that are not
    // confirmed stay as they are.
    strength *= (1 - Fade((river.variance[i] - 1.) / 3.)) * Fade((rise - .5) / 2.);
    strength *= 1 - Fade((h - stage - 22) / 14);
    strength *= Fade((h - stage + 4) / 4);
    const double target = stage + std::max(rise, 0.0) * Fade((9. - distance) / 63.);
    // Deep water keeps its measured level and its steps. The shore line gets a short slope across the mapped bank instead of
    // the edge of a raster cell.
    strength *= 1 - Fade((distance - 12) / 40);
    result[i] += strength * std::clamp(target - h, -18., 18.);
  }
  return result;
}

}  // namespace aerodt::visualization
