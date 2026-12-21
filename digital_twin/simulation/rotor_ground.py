"""Local rotor clearance and quasi-steady, constant-power ground effect (SI, FRD)."""

from math import cos, pi, sin


def thrust_gain(height, radius, up, crossflow_sq, thrust, rho):
    """Cheeseman & Bennett, ARC R&M 3021. Limit extrapolation close to a flat pad.

    Keep the isolated-disk result down to one radius, fade the final radius
    smoothly to free air. Only the part of the wake aimed at the pad couples
    back to the disk. The angular weighting is an AeroDT approximation.
    """
    if height >= 3. * radius or up <= 0. or thrust <= 0. or rho <= 0. or radius <= 0.:
        return 1.
    ratio = max(1., height / radius)
    fade = min(1., 3. - ratio)
    induced_sq = thrust / (2. * rho * pi * radius * radius)
    image = (up / (4. * ratio)) ** 2 * induced_sq / (induced_sq + max(0., crossflow_sq))
    return 1. + fade * fade * (3. - 2. * fade) * image / (1. - image)


def disk_height(cg_agl, roll, pitch, arm):
    x, y, z = arm
    return cg_agl + x * sin(pitch) - cos(pitch) * (y * sin(roll) + z * cos(roll))


def disk_gain(cg_agl, roll, pitch, arm, radius, forward, up, air, rates, thrust, rho):
    height = disk_height(cg_agl, roll, pitch, arm)
    if height >= 3. * radius or thrust <= 0.:
        return 1.
    x, y, z = arm
    p, q, r = rates
    in_plane = (air[0] + q*z - r*y) * up + (air[2] + p*y - q*x) * forward
    lateral = air[1] + r*x - p*z
    vertical = sin(pitch) * forward + cos(pitch) * cos(roll) * up
    return thrust_gain(height, radius, vertical, in_plane**2 + lateral**2, thrust, rho)
