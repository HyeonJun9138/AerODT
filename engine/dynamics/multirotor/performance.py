"""Range on the battery, from the powers the plant draws.

A published range is the still-air distance at cruise speed between a vertical take-off and a vertical landing,
keeping a reserve. `energy_range` flies that mission on the aircraft's battery model with powers measured in the
simulation (hover power for the vertical segments, cruise power for the rest), at the package's `range` policy:

    take-off           `vertical_segment_s` at hover power
    cruise             at cruise power, for as long as the rest of the mission still fits
    landing            `vertical_segment_s` at hover power
    final reserve      `final_reserve_s` at cruise power: energy kept on landing, not flown
    and the state of charge never below `minimum_soc`.

The battery is the plant's (`battery.Battery`): the current a power needs grows as the voltage falls, so the last
part of the charge flies a shorter distance than the first.
"""

from .battery import Battery


def _fly(battery, segments, step_s):
    b = battery.copy()
    b.reset(1.0)
    for seconds, power in segments:
        left = seconds
        while left > 1e-9:
            dt = min(step_s, left)
            b.draw(power, dt)
            left -= dt
    return b


def energy_range(airframe, hover_power_w, cruise_power_w, *, policy=None, step_s=1.0):
    """Range (km) and what it is made of, for measured hover and cruise powers at the battery terminals (W)."""
    policy = dict(airframe.profile["range"], **(policy or {}))
    battery = Battery(**airframe.data["battery"])
    vertical, reserve, floor = policy["vertical_segment_s"], policy["final_reserve_s"], policy["minimum_soc"]

    def landing_soc(cruise_s, keep):
        return _fly(battery, ((vertical, hover_power_w), (cruise_s, cruise_power_w), (vertical, hover_power_w),
                              (keep, cruise_power_w)), step_s).soc

    def longest(keep):
        if landing_soc(0.0, keep) < floor:
            return 0.0
        low, high = 0.0, 4.0 * 3600.0
        while high - low > 0.5:
            middle = 0.5 * (low + high)
            low, high = (middle, high) if landing_soc(middle, keep) >= floor else (low, middle)
        return low

    cruise_s = longest(reserve)
    flown = _fly(battery, ((vertical, hover_power_w), (cruise_s, cruise_power_w), (vertical, hover_power_w)), step_s)
    return dict(
        range_km=policy["cruise_mps"] * cruise_s / 1000.0,
        range_without_reserve_km=policy["cruise_mps"] * longest(0.0) / 1000.0,
        cruise_s=cruise_s, flight_s=cruise_s + 2.0 * vertical, landing_soc=flown.soc,
        energy_flown_kwh=flown.energy_wh / 1000.0, battery_kwh=battery.nominal_kwh(),
        hover_power_kw=hover_power_w / 1000.0, cruise_power_kw=cruise_power_w / 1000.0, policy=policy)
