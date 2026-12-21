"""Bounded weighted least squares for many actuators: the rotor thrusts of a multirotor.

    minimise  |Wu (u - u_preferred)|^2 + gamma |Wv (B u - v)|^2   subject to  lower <= u <= upper

The second term asks for the wrench v (gamma large: first of all); the first picks, among the many ways an
array of rotors can give it, the one nearest the preferred thrusts (an equal share). When v cannot be had within
the bounds, Wv says which components give way first (yaw, for a multirotor). This is the active-set method of
Haerkegaard (2002, "Efficient active set algorithms for solving constrained least squares problems in aircraft
control allocation"), on the normal equations: with Wu > 0 they are positive definite, and an 18-rotor solve is a
few small linear solves. The bounded solver of SimpleFlight (`bounded_wrench.hpp`, exported for seven actuators)
solves the plain least squares of the same request; this one adds the preferred thrusts, which an array of
eighteen rotors needs to have a single answer.

A rotor whose thrust can only be zero (a failed rotor) is held at its bound from the start and never enters a solve.
"""

import numpy as np


def allocate(effect, request, lower, upper, preferred, *, wrench_weights, thrust_weights=None, gamma=1.0e4,
             start=None, working=None, iterations=60, tolerance=1e-9):
    """Thrusts `u` (and the active set, for the next call's warm start) for the wrench `request`.

    effect: (m, n) wrench per unit of each actuator. request: (m,). lower, upper, preferred: (n,).
    wrench_weights: (m,) Wv. thrust_weights: (n,) Wu (ones). start, working: a previous answer to start from.
    Returns (u, working, converged).
    """
    effect = np.asarray(effect, float)
    m, n = effect.shape
    wv2 = gamma * np.square(np.asarray(wrench_weights, float))
    wu2 = np.ones(n) if thrust_weights is None else np.square(np.asarray(thrust_weights, float))
    weighted = effect.T * wv2  # B^T Wv^2 gamma
    hessian = weighted @ effect
    hessian[np.diag_indices(n)] += wu2
    linear = weighted @ np.asarray(request, float) + wu2 * preferred
    fixed = upper - lower <= tolerance
    u = np.clip(preferred if start is None else start, lower, upper)
    active = np.zeros(n, dtype=np.int8) if working is None else np.array(working, dtype=np.int8)
    active[fixed] = -1
    u = np.where(active < 0, lower, np.where(active > 0, upper, u))
    for _ in range(iterations):
        free = active == 0
        gradient = linear - hessian @ u  # the objective's descent direction, -grad / 2
        step = np.zeros(n)
        if free.any():
            step[free] = np.linalg.solve(hessian[np.ix_(free, free)], gradient[free])
        target = u + step
        outside = free & ((target < lower - tolerance) | (target > upper + tolerance))
        if not outside.any():
            u = np.clip(target, lower, upper)
            multipliers = active * (linear - hessian @ u)
            multipliers[fixed] = 0.0
            worst = int(np.argmin(multipliers))
            if multipliers[worst] >= -tolerance:
                return u, active, True
            active[worst] = 0
            continue
        # Go as far as the first bound met, then hold that actuator there.
        room = np.full(n, np.inf)
        up, down = outside & (step > 0), outside & (step < 0)
        room[up] = (upper[up] - u[up]) / step[up]
        room[down] = (lower[down] - u[down]) / step[down]
        hit = int(np.argmin(room))
        u = np.clip(u + max(0.0, room[hit]) * step, lower, upper)
        active[hit] = 1 if step[hit] > 0 else -1
    return u, active, False
