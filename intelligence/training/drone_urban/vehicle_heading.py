"""Estimate the directed vehicle body axis from one calibrated RGB crop."""
import numpy as np

from .street_range_geometry import level_vectors

SIDE = 48
VEHICLES = (2, 11, 12)
grid = (np.arange(SIDE, dtype=np.float32) + .5) / SIDE * 2 - 1
grid_x, grid_y = np.meshgrid(grid, grid)


def upright_crop(rgb, box, mount, hfov_deg, pitch, roll):
    """Return a gravity-aligned view, its horizontal bearing and sine of depression.

    Bounding coordinates are lens fractions. Only local lens calibration and
    attitude are required. No world position, travel vector or actor state is used.
    """
    x0, y0, x1, y1 = box
    if min((x1-x0)*rgb.shape[1], (y1-y0)*rgb.shape[0]) < 5:
        return None
    forward, up = level_vectors(np.array([mount["direction_frd"], mount["image_up_frd"]]), pitch, roll)
    right = np.cross(forward, up)
    half = np.deg2rad(hfov_deg/2)
    uv = np.array([[(x0+x1)/2, (y0+y1)/2], [x0,y0], [x1,y0], [x0,y1], [x1,y1]])*2-1
    r = np.linalg.norm(uv, axis=1)
    if r[0] >= 1:
        return None
    angles = r*half
    rays = (np.cos(angles)[:,None]*forward +
            (np.sin(angles)/np.maximum(r, 1e-8))[:,None]*(uv[:,0,None]*right-uv[:,1,None]*up))
    centre = rays[0]
    bearing = np.arctan2(centre[1], centre[0])
    tangent = np.array([-np.sin(bearing), np.cos(bearing), 0.])
    down = np.cross(centre, tangent)
    denom = rays[1:] @ centre
    if min(denom) <= .1:
        return None
    extent = 1.07 * np.array([max(abs(rays[1:] @ a / denom)) for a in (tangent, down)])
    directions = centre + grid_x[:,:,None]*extent[0]*tangent + grid_y[:,:,None]*extent[1]*down
    along = directions @ forward
    dx, dy = directions @ right, -(directions @ up)
    length = np.hypot(dx, dy)
    scale = np.arctan2(length, along)/(half*np.maximum(length,1e-8))
    u = ((1+dx*scale)*rgb.shape[1]-1)/2
    v = ((1+dy*scale)*rgb.shape[0]-1)/2
    # Match the training sampler's 1/32-pixel bilinear weights and black border.
    u = np.rint(u*32)/32
    v = np.rint(v*32)/32
    left, top = np.floor(u).astype(int), np.floor(v).astype(int)
    patch = np.zeros((SIDE,SIDE,3),dtype=np.float32)
    for x, wx in ((left,1-(u-left)),(left+1,u-left)):
        for y, wy in ((top,1-(v-top)),(top+1,v-top)):
            valid = (x>=0)&(x<rgb.shape[1])&(y>=0)&(y<rgb.shape[0])
            patch[valid] += ((wx*wy)[valid,None]*rgb[y[valid],x[valid]]).astype(np.float32)
    patch = np.floor(patch+.5).astype(np.uint8)
    return patch, bearing, float(centre[2])
