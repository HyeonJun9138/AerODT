// Dot products of the optical axis with each OpenGL cubemap face's forward,
// texture-u and texture-v directions, in the same order as samplerCube.
const faceAxes = [
  [1,-3,-2], [-1,3,-2], [2,1,3], [-2,1,-3], [3,1,-2], [-3,-1,-2],
];

export function lensFaceBounds(face, axis, halfAngle, size) {
  const direction = index => Math.sign(index) * axis[Math.abs(index) - 1];
  const [forward, horizontal, vertical] = faceAxes[face].map(direction);
  const cut = Math.cos(Math.min(Math.PI, halfAngle + 4 / size)); // include bilinear taps across neighbouring faces
  const divisions = 8;
  let left = divisions, bottom = divisions, right = 0, top = 0;
  for (let j = 0; j < divisions; j++) {
    const v0 = 2 * j / divisions - 1, v1 = v0 + 2 / divisions;
    const vDot = Math.max(v0 * vertical, v1 * vertical);
    for (let i = 0; i < divisions; i++) {
      const u0 = 2 * i / divisions - 1, u1 = u0 + 2 / divisions;
      // For wide lenses cut is negative. The farthest corner gives the
      // smallest possible right side of dot(axis, faceRay) >= cut * |faceRay|.
      const length = cut < 0 ? Math.hypot(1, Math.max(-u0,u1), Math.max(-v0,v1)) :
        Math.hypot(1, Math.max(0,u0,-u1), Math.max(0,v0,-v1));
      if (forward + vDot + Math.max(u0 * horizontal, u1 * horizontal) < cut * length) continue;
      left = Math.min(left, i); bottom = Math.min(bottom, j);
      right = Math.max(right, i + 1); top = Math.max(top, j + 1);
    }
  }
  if (!right) return null;
  const x = Math.max(0, Math.floor(left * size / divisions) - 1);
  const y = Math.max(0, Math.floor(bottom * size / divisions) - 1);
  return [x, y, Math.min(size, Math.ceil(right * size / divisions) + 1) - x,
    Math.min(size, Math.ceil(top * size / divisions) + 1) - y];
}
