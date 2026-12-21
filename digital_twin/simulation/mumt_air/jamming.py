"""Electronic warfare for the air MUMT run: what jamming does to a radar, a datalink and GNSS, and
the inertial drift that follows a GNSS loss.

A little physics on the sensor side of a visualization-level run. Each formula is the textbook
one; its constants are named here and chosen so the scenarios reproduce the briefing deck's
numbers at their geometry. Everything else in the run (flight, weapons) stays simple.

1. Radar detection under stand-off noise jamming, with burn-through
   Noise jamming adds to the receiver noise and the echo falls as R^-4, so at the detection
   threshold R^4 is inversely proportional to N + J. Against a target of the reference size:

       R(θ) = R0 / (1 + JNR(θ))^(1/4)

   R0 is the clear-sky detection range, JNR(θ) the jamming-to-noise ratio when the beam points
   along bearing θ, summed over the jammers:

       JNR(θ) = Σ JNR_ref · (R_ref / R_j)^2 · G_r(Δθ) · G_t

   - R_j: radar-to-jammer distance. JNR_ref: the JNR at R_ref with the jammer in the main lobe.
   - G_r(Δθ): the radar antenna's normalised gain at the angle Δθ between θ and the bearing of
     the jammer: a Gaussian main lobe of 3° (3 dB) beamwidth, exp(-4 ln2 (Δθ/3°)^2), floored at
     the -25 dB sidelobe level, which it meets at ±4.3°.
   - G_t: the jammer's own antenna toward the radar: 1 inside its beam, -20 dB outside. A
     self-protection jammer radiates all round (G_t = 1).

   A target is detected when its range is at most k · R(θ_target), k = (σ / σ_fighter)^(1/4)
   for its radar cross-section σ, and the terrain leaves a line of sight. Close in, the echo
   wins (burn-through): with the jammer on the target itself, JNR grows as 1/R^2 but the echo as
   1/R^4, and the target is seen inside R_bt^2 = (-a + sqrt(a^2 + 4 R0^4)) / 2, a = JNR_ref R_ref^2.

   Calibration (the deck, slide 10): a type A site's radar sees a KF-21 at R0 = 11 km. The EW UAV jams
   it from R_ref = 25 km in its main lobe and the range toward the jammer falls to 3.3 km:
       (1 + JNR)^(1/4) = 11 / 3.3   =>   JNR_ref = 122.5 (20.9 dB) at 25 km.
   In the sidelobes the same jammer gives 122.5 · 10^-2.5 = 0.39, R = 10.1 km (-8 %): only the
   jammer's direction opens, a corridor. For scale only (not used): that JNR is what about
   -13 dBW of noise per MHz of the radar's band, a 35 dBi antenna at 3.3 cm and a 1000 K
   receiver give at 25 km.
   Self-protection (the intercept scenario): a wingman's radar sees a fighter at R0 = 45 km;
   the bandit's own jammer is set to be burnt through at 18 km, a = (45^4 - 18^4) / 18^2 km^2,
   so JNR_ref = a / 30^2 = 13.7 (11.4 dB) at 30 km. The KF-21's 55 km radar burns through the same
   jammer at 26.5 km.

2. Datalink under jamming
   The lead's uplink at the UAV: SNR(R) = SNR_ref - 20 log10(R / R_ref) dB in free space, R the
   lead-to-UAV distance. A ground jammer adds JNR(R_j) = JNR_ref - 20 log10(R_j / R_ref) dB at
   the UAV's receiver (omnidirectional antennas). SINR = SNR / (1 + Σ JNR), and
       quality = clamp((SINR_dB - lost_dB) / (good_dB - lost_dB), 0, 1).
   The link is lost below lost_dB and comes back 2 dB above it. Terrain does not mask the link
   or its jammer (kept free-space so an episode does not hinge on one ridge).

3. GNSS jamming
   J/S at the receiver = EIRP - FSPL(R_j, 1575.42 MHz) + G_rx - anti-jam - S, with the GNSS
   signal S = -130 dBm (GPS L1 C/A at the Earth's surface) and FSPL = 20 log10(d_km) +
   20 log10(f_MHz) + 32.44. G_rx is the receive antenna toward a ground jammer below the
   aircraft (-10 dBi); anti-jam is what an adaptive (CRPA) antenna nulls, 0 dB on a small
   drone. Above J/S = 40 dB, about a C/A-code receiver's tolerance, the receiver loses lock and
   regains it 2 dB below. A 10 W (40 dBm) jammer denies a small drone out to about 15 km. No
   terrain masking.

4. Inertial drift while GNSS is lost
   Position error e(t) = e0 + 0.5 · b · t^2 from the moment GNSS is lost, in a direction fixed
   then: b = 0.03 m/s^2 for the swarm's MEMS units (57 m after a minute, 490 m after three),
   0.003 m/s^2 for the UAVs' tactical-grade units, 0.0005 m/s^2 for the KF-21's
   navigation-grade unit. It goes back to e0 = 3 m when GNSS returns.
"""
from __future__ import annotations

import math

# 1. Radar
RADAR_BEAMWIDTH_DEG = 3.0
RADAR_SIDELOBE_DB = -25.0
JAMMER_OUTSIDE_BEAM_DB = -20.0
COVERAGE_SAMPLES = 72
# The deck's calibration: R0 11 km -> 3.3 km with the jammer at 25 km in the main lobe.
DECK_R0_M = 11_000.0
DECK_JAMMED_M = 3_300.0
DECK_JAMMER_RANGE_M = 25_000.0
DECK_JNR_REF = (DECK_R0_M / DECK_JAMMED_M) ** 4 - 1.0  # 122.5
DECK_JNR_REF_DB = 10.0 * math.log10(DECK_JNR_REF)      # 20.9 dB

# 2. Datalink
LINK_HYSTERESIS_DB = 2.0

# 3. GNSS
GPS_L1_MHZ = 1575.42
GNSS_SIGNAL_DBM = -130.0
GNSS_LOST_ABOVE_DB = 40.0
GNSS_RX_GAIN_DB = -10.0
GNSS_HYSTERESIS_DB = 2.0

# 4. INS
INS_DRIFT_MPS2 = {'swarm_drone': 0.03, 'lowus': 0.003, 'ew_uav': 0.003, 'kf21': 0.0005, 'bandit_fighter': 0.003}
INS_BASE_ERROR_M = 3.0

_LN2X4 = 4.0 * math.log(2.0)


def db_to_lin(value_db: float) -> float:
    return 10.0 ** (float(value_db) / 10.0)


def lin_to_db(value: float) -> float:
    return 10.0 * math.log10(max(1e-30, float(value)))


def angle_diff_deg(a: float, b: float) -> float:
    """Smallest absolute difference between two bearings in degrees."""
    return abs((float(a) - float(b) + 180.0) % 360.0 - 180.0)


# --------------------------------------------------------------------------------- radar


def radar_gain(delta_deg: float, beamwidth_deg: float = RADAR_BEAMWIDTH_DEG, sidelobe_db: float = RADAR_SIDELOBE_DB) -> float:
    """Normalised radar antenna gain (linear power) at delta_deg off the beam axis."""
    x = float(delta_deg) / float(beamwidth_deg)
    gain = math.exp(-_LN2X4 * x * x)
    floor = 10.0 ** (sidelobe_db / 10.0)
    return gain if gain > floor else floor


def jammer_transmit_gain(off_boresight_deg: float | None, beamwidth_deg: float | None) -> float:
    """The jammer's antenna toward the radar: 1 inside its beam (or all round), -20 dB outside."""
    if off_boresight_deg is None or not beamwidth_deg:
        return 1.0
    return 1.0 if off_boresight_deg <= 0.5 * float(beamwidth_deg) else db_to_lin(JAMMER_OUTSIDE_BEAM_DB)


def main_lobe_jnr(jnr_ref: float, ref_range_m: float, jammer_range_m: float, transmit_gain: float = 1.0) -> float:
    """JNR (linear) of one jammer at its own bearing: JNR_ref (R_ref / R_j)^2 G_t."""
    distance = max(1.0, float(jammer_range_m))
    return float(jnr_ref) * (float(ref_range_m) / distance) ** 2 * float(transmit_gain)


def total_jnr(bearing_deg: float, jams, beamwidth_deg: float = RADAR_BEAMWIDTH_DEG, sidelobe_db: float = RADAR_SIDELOBE_DB) -> float:
    """Σ JNR toward bearing_deg; jams is [(jammer bearing deg, main-lobe JNR linear)]."""
    total = 0.0
    for jam_bearing, jnr in jams:
        total += jnr * radar_gain(angle_diff_deg(bearing_deg, jam_bearing), beamwidth_deg, sidelobe_db)
    return total


def detection_range(r0_m: float, jnr: float) -> float:
    """R = R0 / (1 + JNR)^(1/4)."""
    return float(r0_m) / (1.0 + max(0.0, float(jnr))) ** 0.25


def range_toward(r0_m: float, jams, bearing_deg: float, beamwidth_deg: float = RADAR_BEAMWIDTH_DEG,
                 sidelobe_db: float = RADAR_SIDELOBE_DB) -> float:
    """Detection range against the reference target along bearing_deg with these jammers on."""
    if not jams:
        return float(r0_m)
    return detection_range(r0_m, total_jnr(bearing_deg, jams, beamwidth_deg, sidelobe_db))


def coverage(r0_m: float, jams, samples: int = COVERAGE_SAMPLES, beamwidth_deg: float = RADAR_BEAMWIDTH_DEG,
             sidelobe_db: float = RADAR_SIDELOBE_DB, field=None) -> list[list[float]]:
    """[[bearing deg, range m]] every 360/samples degrees, in increasing bearing.

    The bearings are turned so one falls exactly on the strongest jammer, so the notch shows at
    its true depth however narrow it is. field (centre bearing deg, half-width deg) limits an
    airborne radar to its scan sector: outside it the range is 0."""
    step = 360.0 / samples
    offset = 0.0
    if jams:
        strongest = max(jams, key=lambda jam: jam[1])
        offset = strongest[0] % step
    rows = []
    for index in range(samples):
        bearing = (offset + index * step) % 360.0
        if field is not None and angle_diff_deg(bearing, field[0]) > field[1]:
            rows.append([round(bearing, 2), 0.0])
            continue
        rows.append([round(bearing, 2), round(range_toward(r0_m, jams, bearing, beamwidth_deg, sidelobe_db), 1)])
    rows.sort(key=lambda row: row[0])
    return rows


def self_protection_burn_through_m(r0_m: float, jnr_ref: float, ref_range_m: float) -> float:
    """Range inside which a target carrying its own noise jammer is seen (main lobe)."""
    a = float(jnr_ref) * float(ref_range_m) ** 2
    r0_4 = float(r0_m) ** 4
    return math.sqrt((-a + math.sqrt(a * a + 4.0 * r0_4)) / 2.0)


def jnr_ref_for(r0_m: float, jammed_m: float) -> float:
    """The main-lobe JNR that brings R0 down to jammed_m: (R0 / R)^4 - 1."""
    return (float(r0_m) / float(jammed_m)) ** 4 - 1.0


# ------------------------------------------------------------------------------ datalink


def link_snr_db(lead_distance_m: float, snr_ref_db: float, ref_range_m: float) -> float:
    return float(snr_ref_db) - 20.0 * math.log10(max(1.0, float(lead_distance_m)) / float(ref_range_m))


def link_jnr_db(jammer_distance_m: float, jnr_ref_db: float, ref_range_m: float) -> float:
    return float(jnr_ref_db) - 20.0 * math.log10(max(1.0, float(jammer_distance_m)) / float(ref_range_m))


def link_sinr_db(snr_db: float, jnr_dbs) -> float:
    """SINR = SNR / (1 + Σ JNR), in dB."""
    jnr = sum(db_to_lin(value) for value in jnr_dbs)
    return float(snr_db) - 10.0 * math.log10(1.0 + jnr)


def link_quality(sinr_db: float, lost_db: float, good_db: float) -> float:
    span = max(1e-6, float(good_db) - float(lost_db))
    return max(0.0, min(1.0, (float(sinr_db) - float(lost_db)) / span))


def link_state(sinr_db: float, quality: float, was_lost: bool, lost_db: float) -> str:
    """'lost' below lost_db (back only 2 dB above it), 'degraded' under half quality, 'good'."""
    if sinr_db < lost_db or (was_lost and sinr_db < lost_db + LINK_HYSTERESIS_DB):
        return 'lost'
    return 'degraded' if quality < 0.5 else 'good'


def link_jammer_radius_m(lead_distance_m: float, snr_ref_db: float, ref_range_m: float, jnr_ref_db: float,
                         jam_ref_range_m: float, lost_db: float) -> float:
    """Distance from the jammer inside which a UAV with its lead at lead_distance_m loses the link."""
    margin = link_snr_db(lead_distance_m, snr_ref_db, ref_range_m) - float(lost_db)
    if margin <= 0.0:
        return float('inf')
    needed_db = 10.0 * math.log10(db_to_lin(margin) - 1.0) if margin > 1e-9 else -100.0
    return float(jam_ref_range_m) * 10.0 ** ((float(jnr_ref_db) - needed_db) / 20.0)


# ---------------------------------------------------------------------------------- GNSS


def fspl_db(distance_m: float, freq_mhz: float = GPS_L1_MHZ) -> float:
    """Free-space path loss: 20 log10(d_km) + 20 log10(f_MHz) + 32.44."""
    return 20.0 * math.log10(max(1.0, float(distance_m)) / 1000.0) + 20.0 * math.log10(float(freq_mhz)) + 32.44


def gnss_js_db(eirp_dbm: float, distance_m: float, rx_gain_db: float = GNSS_RX_GAIN_DB, anti_jam_db: float = 0.0,
               signal_dbm: float = GNSS_SIGNAL_DBM) -> float:
    """Jamming-to-signal ratio at the receiver in dB."""
    jam_dbm = float(eirp_dbm) - fspl_db(distance_m) + float(rx_gain_db) - float(anti_jam_db)
    return jam_dbm - float(signal_dbm)


def gnss_js_sum_db(terms) -> float:
    """J/S of several jammers together (powers add); terms is [J/S dB]."""
    terms = list(terms)
    if not terms:
        return -100.0
    return lin_to_db(sum(db_to_lin(value) for value in terms))


def gnss_lost(js_db: float, was_lost: bool, lost_above_db: float = GNSS_LOST_ABOVE_DB) -> bool:
    return js_db > lost_above_db or (was_lost and js_db > lost_above_db - GNSS_HYSTERESIS_DB)


def gnss_denial_radius_m(eirp_dbm: float, rx_gain_db: float = GNSS_RX_GAIN_DB, anti_jam_db: float = 0.0,
                         signal_dbm: float = GNSS_SIGNAL_DBM, lost_above_db: float = GNSS_LOST_ABOVE_DB) -> float:
    """Distance from the jammer inside which J/S exceeds the loss threshold."""
    loss_db = float(eirp_dbm) + float(rx_gain_db) - float(anti_jam_db) - float(signal_dbm) - float(lost_above_db)
    log_km = (loss_db - 32.44 - 20.0 * math.log10(GPS_L1_MHZ)) / 20.0
    return 1000.0 * 10.0 ** log_km


# ----------------------------------------------------------------------------------- INS


def ins_error_m(drift_mps2: float, elapsed_s: float, base_m: float = INS_BASE_ERROR_M) -> float:
    """Position error after elapsed_s on the INS alone: e0 + 0.5 b t^2."""
    t = max(0.0, float(elapsed_s))
    return float(base_m) + 0.5 * float(drift_mps2) * t * t
