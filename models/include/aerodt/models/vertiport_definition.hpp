#pragma once

// A vertiport as its author describes it: where it is, how it is named and turned, which design aircraft it serves, how its
// gates (stands) and FATOs (final approach and take-off areas) are arranged, what each FATO is used for and which side of the
// deck it stands on. generated_layout.hpp makes the deck of it.

#include <array>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {

inline constexpr int kMaxGates = 20;
inline constexpr int kMaxFatos = 8;
// What a vertiport belongs to, in the operator's own words: a metropolitan area, a trial site, whatever the study is
// organised by. It is a plain label rather than a derived region because the grouping people work by is not always the one a
// coordinate implies -- Seoul and Incheon are one capital-area network here, and a test site is its own thing however close it
// sits to a city.
inline constexpr std::string_view kDefaultGroup = "미분류";
inline constexpr int kGroupMaxLength = 40;

struct AllowedRange {
  double low{};
  double high{};
};
inline constexpr AllowedRange kVehicleDRangeM{4.0, 30.0};
inline constexpr AllowedRange kPlatformHeightRangeM{0.0, 60.0};
// Sandbox operating bounds, not certified terminal procedures.
inline constexpr AllowedRange kTerminalHeightRangeM{1.0, 300.0};
inline constexpr double kDefaultPlatformHeightM = 1.0;
inline constexpr double kDefaultTerminalHeightM = 30.0;

// The arrangements. Design frame: x east, y north, unrotated; the whole layout is later turned clockwise by the heading and
// centred on the platform.
enum class DeckPattern { kRow, kColumn, kDouble, kFlank, kSplit, kRadial, kCourt };
struct DeckPatternOption {
  DeckPattern pattern;
  std::string_view id;
  std::string_view label;
  std::string_view description;
  bool sided;  // its FATOs stand off an edge of the stand block, and so can be asked for on any side of it
};
[[nodiscard]] const std::array<DeckPatternOption, 7>& DeckPatternOptions();
[[nodiscard]] const DeckPatternOption& OptionOf(DeckPattern pattern);

// Which side of the deck a FATO stands off, in the vertiport's own frame: the front is the approach edge the name faces, and
// the sides turn with the heading. Only the arrangements that line stands up can use them; the ones that put the FATOs in the
// middle report "center" instead.
enum class DeckSide { kFront, kBack, kLeft, kRight };
struct DeckSideOption {
  DeckSide side;
  std::string_view id;
  std::string_view label;
};
[[nodiscard]] const std::array<DeckSideOption, 4>& DeckSideOptions();
[[nodiscard]] std::string_view NameOf(DeckSide side);

// "takeoff", "landing", "both"; empty for a pad without a role.
[[nodiscard]] std::string_view NameOf(PadRole role);
[[nodiscard]] std::optional<PadRole> PadRoleNamed(std::string_view name);
inline constexpr std::array<PadRole, 3> kPadRoles{PadRole::kTakeoff, PadRole::kLanding, PadRole::kBoth};

// Design aircraft classes by D-value (the diameter of the smallest circle round the aircraft). Representative, not
// type-specific data.
enum class VehicleClass { kSmall, kMedium, kLarge, kCustom };
struct VehicleClassOption {
  VehicleClass vehicle_class;
  std::string_view id;
  std::string_view label;
  std::optional<double> d_m;  // nothing for the class whose size the author gives
  std::string_view description;
};
[[nodiscard]] const std::array<VehicleClassOption, 4>& VehicleClassOptions();

// How the deck height is chosen over uneven ground. `kManual` uses altitude_m.
[[nodiscard]] std::string_view NameOf(GroundReference reference);

struct FatoDefinition {
  std::string id;  // "F1"
  PadRole role{PadRole::kBoth};
  DeckSide side{DeckSide::kFront};
};

struct VertiportDefinition {
  std::string name;
  std::string group;
  // A place keeps the kind of number it was written with: the layout repeats it.
  foundation::records::Number latitude_deg;
  foundation::records::Number longitude_deg;
  std::optional<foundation::records::Number> altitude_m;
  double heading_deg{};
  DeckPattern pattern{DeckPattern::kRow};
  VehicleClass vehicle_class{VehicleClass::kMedium};
  double vehicle_d_m{};
  std::optional<double> undercarriage_m;
  double platform_height_m{kDefaultPlatformHeightM};
  GroundReference ground_reference{GroundReference::kHighest};
  int gates{};
  std::vector<FatoDefinition> fatos;
  std::optional<int> carrier_count;
  double takeoff_height_m{kDefaultTerminalHeightM};
  double landing_height_m{kDefaultTerminalHeightM};
  std::optional<std::string> id;
  std::optional<std::string> created_at;
  std::optional<std::string> updated_at;

  // What somebody sent, with its defaults filled in. Throws std::invalid_argument("field: reason") for the first field that is
  // wrong.
  [[nodiscard]] static VertiportDefinition Validated(const foundation::records::Json& raw);
  // A definition that was validated before, or one a program wrote with only what a deck needs: size, heading, gates, FATOs and
  // place. A field of those that is missing throws MissingField.
  [[nodiscard]] static VertiportDefinition FromRecord(const foundation::records::Json& record);
  // As it is stored.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// How many skid carriers a deck shares: what its author asks for, or what a deck of that size has in a simulation. Throws
// std::invalid_argument when more are asked for than there are gates.
[[nodiscard]] int CarrierCount(int gates);
[[nodiscard]] int CarrierCount(int gates, const foundation::records::Json& configured);

// What a form can offer: patterns, vehicle classes, defaults and limits.
[[nodiscard]] foundation::records::Json DefinitionOptions();

}  // namespace aerodt::models
