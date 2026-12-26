#pragma once

// What stands on a deck beside its pads and taxiways, by the same rules for a generated deck and one drawn by hand: the
// charging cabinet and the lounge of every stand, the rail round the edge, and the sizes all of it follows from.
//
// A vertiport deck is a place people stand on, not only a place aircraft land on. Two things follow, and neither is decided by
// the arrangement: an edge nobody can walk off, and somewhere at each stand for them to come out of. Both are derived from
// the layout after it is laid out, so an arrangement this file has never heard of gets them too.
//
// Nothing here is a certified figure. The rail's height is the ordinary one for edge protection; the shelter is the size of a
// small bus stop.
//
// Points here are in the design frame (DeckPoint: x east, y north, not turned). DeckPlacement brings them onto the deck.

#include <array>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

// ------------------------------------------------------------------------------------------------- sizes

// Ground dimensions in metres for a design aircraft, to the centimetre. They use the proportions of VTOL vertiport and
// heliport design (FATO 1.5 D, stand 1.2 D, safety area 0.25 D or 3 m, taxiway twice the undercarriage width). They are
// representative sandbox values, not certification figures, and are reported in every layout so the display never guesses them.
struct DeckDimensions {
  double vehicle_d_m{};
  double undercarriage_m{};
  double fato_radius_m{};    // FATO diameter 1.5 D; marking "F"
  double tlof_radius_m{};    // touchdown and lift-off area 0.83 D
  double safety_margin_m{};  // safety area beyond the FATO edge
  double gate_radius_m{};    // stand diameter 1.2 D; marking "G<n>"
  double taxiway_width_m{};
  double gate_pitch_m{};
  double fato_pitch_m{};
  double apron_offset_m{};  // stand centre to spine centreline
  double fato_offset_m{};   // spine centreline to FATO centre
  double platform_margin_m{};
  double charger_radius_m{};  // circle the cabinet fits inside
  double charger_size_m{};    // side of the square building
  double charger_height_m{};
  double charger_offset_m{};  // stand centre to cabinet centre

  [[nodiscard]] static DeckDimensions FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};
// Without a width of the undercarriage, or with 0, it is taken from the size.
[[nodiscard]] DeckDimensions DimensionsFor(double vehicle_d_m, std::optional<double> undercarriage_m = std::nullopt);

// ------------------------------------------------------------------------------------------------ placing

// A local design point turned clockwise from north by the heading.
[[nodiscard]] EastNorth Rotated(const DeckPoint& point, double heading_deg);
// The compass bearing of a direction of the design frame on the turned deck, to a thousandth of a degree.
[[nodiscard]] double BearingOf(const DeckPoint& direction, double heading_deg);

// Brings design points onto the deck, to the millimetre.
class DeckPlacement {
 public:
  // A deck drawn by hand stays as it lies.
  DeckPlacement() = default;
  // A generated deck has the middle of its platform at the origin and is turned by its heading.
  DeckPlacement(const DeckPoint& middle, double heading_deg);

  [[nodiscard]] EastNorth operator()(const DeckPoint& point) const;
  [[nodiscard]] double Bearing(const DeckPoint& direction) const { return BearingOf(direction, heading_deg_); }

 private:
  bool turned_{};
  DeckPoint middle_;
  double heading_deg_{};
};

// The four sides of a deck in its design frame.
struct DeckRectangle {
  double min_x{};
  double max_x{};
  double min_y{};
  double max_y{};

  // From the south-west corner round by the east.
  [[nodiscard]] std::array<DeckPoint, 4> Corners() const;
};

// ------------------------------------------------------------------------------------------------ lounges

// The gate lounge: the room a stand's passengers wait in, built round that stand's stair and lift (its boarding point is that
// core). It runs along the row away from the cabinet and back from the stand, never toward it. Lengths are along the row from
// the corner at the cabinet's end, depths from the front (the stand's side).
struct RoomPoint {
  double along_m{};
  double depth_m{};
};
struct RoomSeat {
  RoomPoint at;
  bool faces_front{};  // toward the stand; else back along the row
};

inline constexpr RoomPoint kLoungeSizeM{9.6, 5.2};
inline constexpr double kLoungeHeightM = 3.6;          // to the top of the lift's overrun; the roof is lower
inline constexpr double kLoungeEdgeM = 0.6;            // kept free round a lounge
inline constexpr RoomPoint kLoungeCoreAtM{2.05, 1.6};  // where the core's centre is
inline constexpr double kLoungeDoorAtM = 6.2;          // the door to the stand: its middle along the front, and its width
inline constexpr double kLoungeDoorWidthM = 1.8;
inline constexpr std::array<RoomPoint, 2> kLoungeStairM{{{3.4, 3.2}, {3.4, 0.55}}};  // head and foot of the flight that shows
inline constexpr double kLoungeStairDropM = 1.9;  // how far below the deck that flight takes a head out of sight
// From inside the door round to the head of the stair.
inline constexpr std::array<RoomPoint, 3> kLoungeAisleM{{{6.2, 0.9}, {5.0, 3.55}, {3.4, 3.55}}};
// The lift in the core: inside its car, at its doors (which face the back of the room), and the way from there round the head
// of the stair to the queue by the door (2026-11-23: passengers come up in it and go down in it).
inline constexpr std::array<RoomPoint, 2> kLoungeLiftM{{{1.15, 2.35}, {1.15, 3.45}}};
inline constexpr std::array<RoomPoint, 3> kLoungeLiftWayM{{{1.15, 3.45}, {3.4, 3.8}, {5.4, 3.65}}};
// Where the stand's ground crew wait when nothing is happening (2026-11-25, user: "시설 내부 외부에 대기하고있다가 걸어가서
// 하게끔"): standing inside the glazed room between the queue and the end bench, facing the stand - the stair hand, the
// marshaller and the charging hand, in that order - and their way out, round the planter and through the stand side of the
// door, to just outside it.
inline constexpr std::array<RoomPoint, 3> kLoungeCrewM{{{7.95, 1.35}, {7.95, 2.15}, {7.95, 2.95}}};
inline constexpr std::array<RoomPoint, 3> kLoungeCrewWayM{{{7.6, 0.85}, {6.75, 0.45}, {6.75, -0.5}}};
inline constexpr std::size_t kLoungeQueuePlaces = 8;
inline constexpr std::size_t kLoungeSeatPlaces = 14;
[[nodiscard]] const std::array<RoomPoint, kLoungeQueuePlaces>& LoungeQueueM();  // where a boarding party stands
[[nodiscard]] const std::array<RoomSeat, kLoungeSeatPlaces>& LoungeSeatsM();

// A lounge in the design frame: where its corner is and which ways the row and the depth run.
struct LoungeDesign {
  DeckPoint corner;
  DeckPoint along;
  DeckPoint back;

  [[nodiscard]] DeckPoint At(const RoomPoint& point) const;
  [[nodiscard]] std::array<DeckPoint, 4> Corners() const;
};

// The lounge as the layout gives it out: every point placed, every direction a compass bearing.
struct LoungeRoom {
  struct Seat {
    EastNorth at;
    double bearing_deg{};
  };

  EastNorth center;
  double bearing_deg{};  // along the row
  std::array<EastNorth, 4> corners;
  EastNorth door;
  EastNorth outside;
  std::array<EastNorth, 3> aisle;
  EastNorth stair_top;
  EastNorth stair_bottom;
  EastNorth lift_inside;
  EastNorth lift_door;
  std::array<EastNorth, 3> lift_way;
  std::array<EastNorth, kLoungeQueuePlaces> queue;
  double queue_bearing_deg{};
  std::array<Seat, kLoungeSeatPlaces> seats;
  std::array<EastNorth, 3> crew_spots;
  std::array<EastNorth, 3> crew_way;
  double crew_bearing_deg{};

  [[nodiscard]] static LoungeRoom Placed(const LoungeDesign& design, const DeckPlacement& place);
  // Throws MissingField for a room of an earlier day that lacks something: flights read those through VertiportLayout.
  [[nodiscard]] static LoungeRoom FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// --------------------------------------------------------------------------------------- cabinets and shelters

// The boarding point at each stand: a small shelter people come out of, beside that stand's charging cabinet so the two read
// as one piece of stand equipment. It stands off the cabinet rather than beyond it, so it never pushes the deck out or reaches
// towards the taxiway.
inline constexpr DeckSize kBoardingSizeM{3.6, 2.6};
inline constexpr double kBoardingHeightM = 2.8;
inline constexpr double kBoardingRadiusM = kBoardingSizeM.x_m / 2;

// A stand with the place of its charging cabinet.
struct StandService {
  std::string gate;
  DeckPoint stand;
  std::string charger;  // "C1"
  DeckPoint cabinet;
};

struct BoardingDesign {
  std::string id;  // "B1"
  std::string gate;
  std::optional<std::string> charger;
  DeckPoint at;
  bool along_x{};  // whether the row, and so its long side, runs along x
  std::optional<LoungeDesign> lounge;

  [[nodiscard]] DeckSize Size() const { return along_x ? kBoardingSizeM : DeckSize{kBoardingSizeM.y_m, kBoardingSizeM.x_m}; }
};

// Where people come out at each stand. Beside the cabinet, not beyond: it already sits as far from the stand as the deck has
// room for, so the shelter steps sideways from it along the row. That keeps it off the stand circle, off the taxi route the
// stand is entered from, and inside the deck the cabinet is already inside.
[[nodiscard]] std::vector<BoardingDesign> BoardingPointsFor(std::span<const StandService> stands,
                                                            const DeckDimensions& dimensions);

// ------------------------------------------------------------------------------------------------ the rail

// Edge protection, right round the deck: how tall, how far in from the edge, and how often it is posted. Low enough to see over
// from inside and to sit under any approach surface, which is why it can go round the whole building, the sides a FATO departs
// over included: an edge people can reach with nothing on it is the thing being avoided.
//
// The edge stands platform_margin_m, 5 m at least, off the safety area of every FATO, so the rail never comes into one and is
// never broken.
inline constexpr double kBarrierHeightM = 1.1;
inline constexpr double kBarrierInsetM = 0.9;
inline constexpr double kBarrierPostPitchM = 3.0;

// The four straight runs. The corners are rounded on the drawn deck, so a run stops short of them and the corner itself is left
// open rather than cutting across it.
[[nodiscard]] std::vector<std::vector<DeckPoint>> StraightRail(const DeckRectangle& deck);
// One closed run on the same circle as the slab of a round deck, whose middle is the origin.
[[nodiscard]] std::vector<std::vector<DeckPoint>> RoundRail(double deck_radius_m);
// The outline of a round deck, or anything drawn on the same circle: 128 corners from the east on.
inline constexpr int kRoundDeckCorners = 128;
[[nodiscard]] std::vector<DeckPoint> RoundOutline(double radius_m);

}  // namespace aerodt::models
