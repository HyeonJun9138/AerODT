// Reading the picture of distances, and where a place lies in it.

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <fstream>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/visualization/han_bank_terrain.hpp"
#include "han_bank_picture.hpp"

namespace aerodt::visualization {
namespace {

using foundation::numeric::Power;
using foundation::numeric::Radians;

static_assert(std::endian::native == std::endian::little, "the picture is little-endian");

constexpr std::size_t kColumns = 3072;
constexpr std::size_t kRows = 1280;
constexpr float kPixelM = 12.5F;
constexpr double kMetresPerCode = 0.5;
constexpr double kShoreCode = 128;  // the byte that lies on the shore line

constexpr std::size_t kLargestFile = 262144;
constexpr std::size_t kHeaderBytes = 32;
constexpr std::uint16_t kLargestRun = 16383;
enum RunKind { kLiteral = 0, kFarOnLand = 1, kFarOnWater = 2 };

// The ellipsoid of WGS84.
constexpr double kEquatorM = 6378137;
constexpr double kEccentricitySquared = .0066943799901413165;

// The checksum of zip and png files.
[[nodiscard]] std::uint32_t Crc32(std::span<const std::byte> content) {
  static constexpr auto kTable = [] {
    std::array<std::uint32_t, 256> table{};
    for (std::uint32_t i = 0; i < table.size(); ++i) {
      std::uint32_t value = i;
      for (int bit = 0; bit < 8; ++bit) value = (value >> 1) ^ ((value & 1U) != 0 ? 0xEDB88320U : 0U);
      table[i] = value;
    }
    return table;
  }();
  std::uint32_t rest = 0xFFFFFFFFU;
  for (const std::byte byte : content) rest = (rest >> 8) ^ kTable[(rest ^ std::to_integer<std::uint32_t>(byte)) & 0xFFU];
  return ~rest;
}

template <typename Value>
[[nodiscard]] Value ValueAt(std::span<const std::byte> content, std::size_t offset) {
  Value value;
  std::memcpy(&value, content.data() + offset, sizeof(value));
  return value;
}

[[nodiscard]] bool IsOurPicture(std::span<const std::byte> header) {
  return std::memcmp(header.data(), "HBR1", 4) == 0 && ValueAt<std::uint16_t>(header, 4) == kColumns &&
         ValueAt<std::uint16_t>(header, 6) == kRows && ValueAt<float>(header, 8) == kPixelM &&
         ValueAt<double>(header, 12) == kPictureCentre.longitude_deg &&
         ValueAt<double>(header, 20) == kPictureCentre.latitude_deg;
}

// Runs of a two-byte word each: two bits say of what, fourteen how many. Literal bytes follow their word. Nothing when the runs
// do not fill the picture exactly.
[[nodiscard]] std::optional<std::vector<std::uint8_t>> Unpack(std::span<const std::byte> runs) {
  std::vector<std::uint8_t> pixels;
  pixels.reserve(kColumns * kRows);
  while (!runs.empty()) {
    if (runs.size() < sizeof(std::uint16_t)) return std::nullopt;
    const auto word = ValueAt<std::uint16_t>(runs, 0);
    runs = runs.subspan(sizeof(word));
    const int kind = word >> 14;
    const std::size_t count = word & kLargestRun;
    if (count == 0 || kind > kFarOnWater || pixels.size() + count > kColumns * kRows) return std::nullopt;
    if (kind == kLiteral) {
      if (runs.size() < count) return std::nullopt;
      for (const std::byte byte : runs.first(count)) pixels.push_back(std::to_integer<std::uint8_t>(byte));
      runs = runs.subspan(count);
    } else {
      pixels.insert(pixels.end(), count, kind == kFarOnWater ? std::uint8_t{255} : std::uint8_t{0});
    }
  }
  if (pixels.size() != kColumns * kRows) return std::nullopt;
  return pixels;
}

}  // namespace

std::optional<HanShore> HanShore::Read(const std::filesystem::path& file) {
  std::ifstream stream(file, std::ios::binary);
  std::vector<std::byte> content(kLargestFile + 1);
  stream.read(reinterpret_cast<char*>(content.data()), static_cast<std::streamsize>(content.size()));
  content.resize(static_cast<std::size_t>(stream.gcount()));
  if (content.size() > kLargestFile) return std::nullopt;
  return Decode(content);
}

std::optional<HanShore> HanShore::Decode(std::span<const std::byte> content) {
  if (content.size() < kHeaderBytes || !IsOurPicture(content)) return std::nullopt;
  const std::span<const std::byte> runs = content.subspan(kHeaderBytes);
  const auto checksum = ValueAt<std::uint32_t>(content, kHeaderBytes - sizeof(std::uint32_t));
  if (Crc32(runs) != checksum) return std::nullopt;
  auto pixels = Unpack(runs);
  if (!pixels) return std::nullopt;
  return HanShore(std::move(*pixels), checksum);
}

// The plane of the picture touches the ellipsoid at its centre: ground() in build_han_banks.py and han_banks.js.
ShoreField HanShore::FieldAt(std::span<const double> longitude_deg, std::span<const double> latitude_deg) const {
  struct Meridian {
    double cosine{};
    double sine{};
  };
  std::vector<Meridian> meridians;
  meridians.reserve(longitude_deg.size());
  for (const double longitude : longitude_deg) {
    const double east = Radians(longitude - kPictureCentre.longitude_deg);
    meridians.push_back({std::cos(east), std::sin(east)});
  }

  const double centre_cosine = std::cos(Radians(kPictureCentre.latitude_deg));
  const double centre_sine = std::sin(Radians(kPictureCentre.latitude_deg));
  const double centre_curve_m = kEquatorM / std::sqrt(1 - kEccentricitySquared * Power(centre_sine, 2));

  ShoreField field;
  field.distance_m.reserve(longitude_deg.size() * latitude_deg.size());
  field.margin_m.reserve(longitude_deg.size() * latitude_deg.size());
  for (const double latitude : latitude_deg) {
    const double cosine = std::cos(Radians(latitude));
    const double sine = std::sin(Radians(latitude));
    const double curve_m = kEquatorM / std::sqrt(1 - kEccentricitySquared * sine * sine);
    const double axis_m = (1 - kEccentricitySquared) * (curve_m * sine - centre_curve_m * centre_sine) * centre_cosine;
    for (const Meridian& meridian : meridians) {
      const double east_m = curve_m * cosine * meridian.sine;
      const double north_m = axis_m - (curve_m * cosine * meridian.cosine - centre_curve_m * centre_cosine) * centre_sine;
      const double x = east_m / kPixelM + kColumns / 2.0 - .5;
      const double y = north_m / kPixelM + kRows / 2.0 - .5;
      const double border = std::min({x, y, kColumns - 1.0 - x, kRows - 1.0 - y});
      const double code = Interpolate(pixels_, kColumns, std::clamp(x, 0.0, kColumns - 1.01), std::clamp(y, 0.0, kRows - 1.01));
      field.distance_m.push_back((code - kShoreCode) * kMetresPerCode);
      field.margin_m.push_back(border * kPixelM);
    }
  }
  return field;
}

}  // namespace aerodt::visualization
