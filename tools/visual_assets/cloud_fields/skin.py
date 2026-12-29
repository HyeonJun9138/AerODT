# From the computed water to what the painter reads: how far a place is inside the skin of a cloud, and how fresh that
# skin is. Written as one file for the page (visualization/web/cloud_field_worker.js unpacks it).
#   python skin.py <snapshot.npz> <out.bin>
import json, os, struct, sys, time, zlib
import numpy as np, torch, torch.nn.functional as F
from scipy.ndimage import distance_transform_edt
src, out = sys.argv[1], sys.argv[2]
N, LZ, LDZ = 512, 64, 48.                                 # worked out twice as fine as it is kept
REACH, STEP, UP = 384., 4, 2                              # metres red can tell; how much coarser freshness is kept
f = np.load(src); log = json.load(open(os.path.join(os.path.dirname(src), 'log.json')))
DX, DZ = log['dx'], log['dz']; ql = f['ql'].astype(np.float32) / 60; w = (f['w'].astype(np.float32) - 100) / 10
NZ, NY, NX = ql.shape; side = NX * DX; t0 = time.time()
THR = .02                                                # g/kg of droplets that count as cloud
levels = np.nonzero((ql > THR).reshape(NZ, -1).mean(1) > 2e-4)[0]
floor = float(levels[0] * DZ)                            # where the first droplets stand
high = int(levels[-1]) + 1
print('floor', floor, 'top', high * DZ, 'cover', round(float((ql.sum(0) * DZ * 1.1 > 8).mean()), 3))
dev = 'cuda'
def blur(a, sigma):                                      # sideways round the edge, upwards with a mirror
    r = max(1, int(3 * sigma + .5)); x = torch.arange(-r, r + 1, device=a.device, dtype=torch.float32); k = torch.exp(-x * x / (2 * sigma * sigma)); k /= k.sum()
    a = a[None, None]
    a = F.conv3d(F.pad(a, (r, r, 0, 0, 0, 0), mode='circular'), k.view(1, 1, 1, 1, -1))
    a = F.conv3d(F.pad(a, (0, 0, r, r, 0, 0), mode='circular'), k.view(1, 1, 1, -1, 1))
    a = F.conv3d(F.pad(a, (0, 0, 0, 0, r, r), mode='replicate'), k.view(1, 1, -1, 1, 1))
    return a[0, 0]
q = torch.tensor(ql, device=dev); vz = torch.tensor(w, device=dev)
soft = blur(q, .7)
P = 20                                                   # cells borrowed from the other side of the field
inside = (soft > THR * .8).cpu().numpy()
pad = np.pad(inside, ((3, 3), (P, P), (P, P)), mode='wrap'); pad[:3] = False; pad[-3:] = False
away, where = distance_transform_edt(~pad, sampling=(DZ, DX, DX), return_indices=True)
deep = distance_transform_edt(pad, sampling=(DZ, DX, DX))
cut = (slice(3, -3), slice(P, -P), slice(P, -P))
sdf = torch.tensor((np.where(pad, deep - DX * .5, -(away - DX * .5)))[cut].astype(np.float32), device=dev)
sdf = blur(sdf, .85)
# Fresh where the air under and in the skin still rises; what sinks is dissolving.
rise = blur(vz, 1.5); body = torch.tensor(pad[cut].astype(np.float32), device=dev)
up = (blur(rise * body, 2.) / blur(body, 2.).clamp(min=1e-3)).clamp(-3, 6)
up = up.cpu().numpy(); upp = np.pad(up, ((3, 3), (P, P), (P, P)), mode='wrap')
near = upp[tuple(where)][cut]
fresh = blur(torch.tensor(near.astype(np.float32), device=dev), 1.2)
fresh = ((fresh + 1.2) / 4.).clamp(0, 1)
print('distances', round(time.time() - t0, 1), 's')
# Onto the grid of the painter: cell centres, the floor at a fixed place.
def resample(a, n, nz, dz, base):
    zz = (torch.arange(nz, device=dev) + .5) * dz + base          # height of the new layers
    kz = (zz / DZ - .5).clamp(0, NZ - 1.001); k0 = kz.floor().long(); fz = (kz - k0)[:, None, None]
    layer = a[k0] * (1 - fz) + a[k0 + 1] * fz
    grid = (torch.arange(n, device=dev) + .5) * (NX / n) - .5
    i0 = grid.floor().long(); fx = grid - i0; i1 = (i0 + 1) % NX; i0 = i0 % NX
    layer = layer[:, :, i0] * (1 - fx) + layer[:, :, i1] * fx
    return layer[:, i0] * (1 - fx)[None, :, None] + layer[:, i1] * fx[None, :, None]
base = floor - 1.5 * LDZ                                          # the floor lies one and a half layers up
S = resample(sdf, N, LZ, LDZ, base); FR = resample(fresh, N, LZ, LDZ, base)
enc = ((S / REACH * .5 + .5) * 255).round().clamp(0, 255).cpu().numpy(); encf = (FR * 255).round().clamp(0, 255).cpu().numpy()
half = lambda v, x, z: v.reshape(v.shape[0] // z, z, v.shape[1] // x, x, v.shape[2] // x, x).mean((1, 3, 5))
skin = half(enc, 2, 2); fresh = half(half(encf, 2, 2), STEP, UP).round().astype(np.uint8); skin = skin.round().astype(np.uint8)
def foretell(v):                                          # the difference to what west, south and south-west foretell
    v = v.astype(np.int16); w, s, sw = np.zeros_like(v), np.zeros_like(v), np.zeros_like(v)
    w[:, :, 1:] = v[:, :, :-1]; s[:, 1:] = v[:, :-1]; sw[:, 1:, 1:] = v[:, :-1, :-1]
    g = np.clip(w + s - sw, 0, 255); g[:, 0] = w[:, 0]; g[:, :, 0] = s[:, :, 0]; g[:, 0, 0] = 0
    return ((v - g) & 255).astype(np.uint8)
metres = (skin.astype(np.float32) / 255 * 2 - 1) * REACH
# What share of the ground has cloud over it when the skins are moved out by so many metres, and how high all but the
# last towers reach above the floor.
rims = [[m, round(float((metres + m > 0).any(0).mean()), 4)] for m in range(-240, 241, 20)]
inside = (metres > 0).mean((1, 2)); tall = 2 * LDZ
tops = float((np.nonzero(np.cumsum(inside) > .98 * inside.sum())[0][0] + 1) * tall - 1.5 * LDZ)
head = json.dumps(dict(n=N // 2, layers=LZ // 2, step=STEP, up=UP, tops=tops, rims=rims), separators=(',', ':')).encode()
head += b' ' * (-len(head) % 4)
body = zlib.compress(foretell(skin).tobytes() + foretell(fresh).tobytes(), 9)
open(out, 'wb').write(b'CFLD' + struct.pack('<I', len(head)) + head + body)
print(out, len(body) // 1024, 'KB, tops', tops, 'm, share', rims[12][1], round(time.time() - t0), 's')
