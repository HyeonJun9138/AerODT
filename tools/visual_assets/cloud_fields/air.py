# A cloud field as the air makes it: large-eddy simulation of moist convection over a warm ground.
#   python air.py <fair|broken> <out folder> [nx=768 nz=112 dx=32 dz=32 hours=2.1 every=600 from=3000]
# Boussinesq air, staggered grid, periodic sideways; heat and water conserved through condensation; momentum by a
# fifth-order upwind scheme and Runge-Kutta 3 (Wicker and Skamarock), heat and water by WENO 5; pressure by Fourier
# sideways and a tridiagonal solve upwards. The scheme's own damping stands for the smallest eddies.
import json, math, os, sys, time
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuda_kernels
case, out = sys.argv[1], sys.argv[2]
opt = dict(a.split('=') for a in sys.argv[3:])
NX = int(opt.get('nx', 768)); NY = NX; NZ = int(opt.get('nz', 112)); DX = float(opt.get('dx', 32)); DZ = float(opt.get('dz', 32))
HOURS = float(opt.get('hours', 2.1)); EVERY = float(opt.get('every', 600)); SEED = int(opt.get('seed', 1))
os.makedirs(out, exist_ok=True)
CASES = {
    # height: temperature (liquid water potential, K), water (g/kg), wind along x (m/s); heat and water from the ground
    # Fair weather over land: a dry layer above keeps the heaps apart and short.
    'fair': dict(theta=[(0, 300.2), (100, 299.9), (1150, 299.9), (1300, 300.5), (2600, 306.0), (2900, 310.5), (4200, 316)],
                 water=[(0, 11.9), (1100, 11.3), (1350, 8.8), (2600, 3.8), (2900, 2.2), (4200, 1.4)],
                 wind=[(0, -2.2), (1000, -1.0), (1400, 0), (3000, 5.0), (4200, 6)], heat=.07, vapour=.09),
    # Moister and warmer: towers that grow together and lean over in the wind.
    'broken': dict(theta=[(0, 300.2), (100, 299.9), (1150, 299.9), (1350, 300.5), (2700, 305.4), (3000, 309.5), (4200, 316)],
                   water=[(0, 12.7), (1100, 12.0), (1400, 10.6), (2700, 5.2), (3000, 2.6), (4200, 1.6)],
                   wind=[(0, -2.2), (1000, -1.0), (1400, 0), (3000, 5.5), (4200, 7)], heat=.105, vapour=.135),
}
C = CASES[case]
z = (np.arange(NZ) + .5) * DZ
prof = lambda key: np.interp(z, *zip(*C[key]))
G, TH0, CP, RD, LV = 9.81, 300., 1004.7, 287.04, 2.5e6
# Base state: hydrostatic for the first sounding.
theta, water = prof('theta'), prof('water')
exner = np.empty(NZ); at = 1.0
thv = theta * (1 + .61e-3 * water)
for k in range(NZ):
    step = G * DZ / (CP * thv[k]); exner[k] = at - step * .5; at -= step
pressure = 1e5 * exner ** (CP / RD)
SRC = r'''
#define NX %d
#define NY %d
#define NZ %d
#define NYX (NX*NY)
#define DX %.6ff
#define DZ %.6ff
#define AT(k,j,i) ((long long)(k)*NYX+(j)*NX+(i))
static __device__ inline float ws5(float u,float a,float b,float c,float d,float e,float f){
  return (u*(37.f*(c+d)-8.f*(b+e)+(a+f))-fabsf(u)*(10.f*(d-c)-5.f*(e-b)+(f-a)))*(1.f/60.f);
}
static __device__ inline float weno(float u,float a,float b,float c,float d,float e,float f){
  float q0,q1,q2,q3,q4;
  if(u>0.f){q0=a;q1=b;q2=c;q3=d;q4=e;}else{q0=f;q1=e;q2=d;q3=c;q4=b;}
  float s0=1.0833333f*(q0-2*q1+q2)*(q0-2*q1+q2)+.25f*(q0-4*q1+3*q2)*(q0-4*q1+3*q2);
  float s1=1.0833333f*(q1-2*q2+q3)*(q1-2*q2+q3)+.25f*(q1-q3)*(q1-q3);
  float s2=1.0833333f*(q2-2*q3+q4)*(q2-2*q3+q4)+.25f*(3*q2-4*q3+q4)*(3*q2-4*q3+q4);
  float a0=.1f/((s0+1e-6f)*(s0+1e-6f)),a1=.6f/((s1+1e-6f)*(s1+1e-6f)),a2=.3f/((s2+1e-6f)*(s2+1e-6f));
  float p=a0*(2*q0-7*q1+11*q2)+a1*(-q1+5*q2+2*q3)+a2*(2*q2+5*q3-q4);
  return u*p/(6.f*(a0+a1+a2));
}
#define WX(i) (((i)+NX)%%NX)
#define WY(j) (((j)+NY)%%NY)
static __device__ inline int zc(int k){return k<0?0:k>=NZ?NZ-1:k;}
// Six values along an axis, the face in the middle.
#define ROWX(q,k,j,i,F,s) F(s,q[AT(k,j,WX((i)-3))],q[AT(k,j,WX((i)-2))],q[AT(k,j,WX((i)-1))],q[AT(k,j,WX(i))],q[AT(k,j,WX((i)+1))],q[AT(k,j,WX((i)+2))])
#define ROWY(q,k,j,i,F,s) F(s,q[AT(k,WY((j)-3),i)],q[AT(k,WY((j)-2),i)],q[AT(k,WY((j)-1),i)],q[AT(k,WY(j),i)],q[AT(k,WY((j)+1),i)],q[AT(k,WY((j)+2),i)])
#define ROWZ(q,k,j,i,F,s) F(s,q[AT(zc((k)-3),j,i)],q[AT(zc((k)-2),j,i)],q[AT(zc((k)-1),j,i)],q[AT(zc(k),j,i)],q[AT(zc((k)+1),j,i)],q[AT(zc((k)+2),j,i)])
extern "C" __global__ void thermo(const float*__restrict__ th,const float*__restrict__ qt,const float*__restrict__ ex,const float*__restrict__ pr,float*__restrict__ tv,float*__restrict__ ql){
  long long n=(long long)blockIdx.x*blockDim.x+threadIdx.x;
  if(n>=(long long)NYX*NZ)return;
  int k=n/NYX;
  float e=ex[k],tl=(th[n]+300.f)*e,q=qt[n]*1e-3f,t=tl,l=0.f;
  for(int m=0;m<3;m++){
    float es=610.78f*expf(17.269f*(t-273.16f)/(t-35.86f)),qs=.622f*es/(pr[k]-.378f*es),slope=qs*17.269f*237.3f/((t-35.86f)*(t-35.86f));
    float over=q-l-qs;
    l=fmaxf(0.f,l+over/(1.f+2488.3f*slope));
    t=tl+2488.3f*l;
  }
  tv[n]=(t/e)*(1.f+.61f*(q-l)-l)-300.f;
  if(ql)ql[n]=l*1e3f;
}
// One stage: new = base + dt*F(now).
extern "C" __global__ void stage(const float*__restrict__ u0,const float*__restrict__ v0,const float*__restrict__ w0,const float*__restrict__ t0,const float*__restrict__ q0,
    const float*__restrict__ u,const float*__restrict__ v,const float*__restrict__ w,const float*__restrict__ t,const float*__restrict__ q,const float*__restrict__ tv,
    const float*__restrict__ mean,const float*__restrict__ damp,const float*__restrict__ calm,
    float*__restrict__ u1,float*__restrict__ v1,float*__restrict__ w1,float*__restrict__ t1,float*__restrict__ q1,float dt,float heat,float vapour,float drag){
  long long n=(long long)blockIdx.x*blockDim.x+threadIdx.x;
  if(n>=(long long)NYX*NZ)return;
  int k=n/NYX,j=(n%%NYX)/NX,i=n%%NX;
  const float rx=dt/DX,rz=dt/DZ;
  int im=WX(i-1),ip=WX(i+1),jm=WY(j-1),jp=WY(j+1);
  // heat and water, in the middle of the cell. w sits on its floor.
  float ul=u[n],ur=u[AT(k,j,ip)],vl=v[n],vr=v[AT(k,jp,i)],wl=k?w[n]:0.f,wr=k<NZ-1?w[AT(k+1,j,i)]:0.f;
  float f=rx*(ROWX(t,k,j,i+1,weno,ur)-ROWX(t,k,j,i,weno,ul)+ROWY(t,k,j+1,i,weno,vr)-ROWY(t,k,j,i,weno,vl))+rz*(ROWZ(t,k+1,j,i,weno,wr)-ROWZ(t,k,j,i,weno,wl));
  float g=rx*(ROWX(q,k,j,i+1,weno,ur)-ROWX(q,k,j,i,weno,ul)+ROWY(q,k,j+1,i,weno,vr)-ROWY(q,k,j,i,weno,vl))+rz*(ROWZ(q,k+1,j,i,weno,wr)-ROWZ(q,k,j,i,weno,wl));
  // The air is free of divergence only to rounding: take what is left back out.
  float div=rx*(ur-ul+vr-vl)+rz*(wr-wl);
  t1[n]=t0[n]-f+t[n]*div+(k==0?heat*rz:0.f);
  q1[n]=q0[n]-g+q[n]*div+(k==0?vapour*rz:0.f);
  // wind along x, on the cell's west face
  {
    float cl=.5f*(u[AT(k,j,im)]+u[n]),cr=.5f*(u[n]+ur);
    float yl=.5f*(v[AT(k,j,im)]+v[n]),yr=.5f*(v[AT(k,jp,im)]+v[AT(k,jp,i)]);
    float zl=k?.5f*(w[AT(k,j,im)]+w[n]):0.f,zr=k<NZ-1?.5f*(w[AT(k+1,j,im)]+w[AT(k+1,j,i)]):0.f;
    float a=rx*(ROWX(u,k,j,i+1,ws5,cr)-ROWX(u,k,j,i,ws5,cl)+ROWY(u,k,j+1,i,ws5,yr)-ROWY(u,k,j,i,ws5,yl))+rz*(ROWZ(u,k+1,j,i,ws5,zr)-ROWZ(u,k,j,i,ws5,zl));
    float now=u0[n]-a;
    if(k==0){float s=sqrtf(u[n]*u[n]+.0625f*(vl+vr+v[AT(k,j,im)]+v[AT(k,jp,im)])*(vl+vr+v[AT(k,j,im)]+v[AT(k,jp,im)])+.09f);now-=dt/DZ*drag*s*u[n];}
    u1[n]=now;
  }
  {
    float cl=.5f*(v[AT(k,jm,i)]+v[n]),cr=.5f*(v[n]+vr);
    float xl=.5f*(u[AT(k,jm,i)]+u[n]),xr=.5f*(u[AT(k,jm,ip)]+u[AT(k,j,ip)]);
    float zl=k?.5f*(w[AT(k,jm,i)]+w[n]):0.f,zr=k<NZ-1?.5f*(w[AT(k+1,jm,i)]+w[AT(k+1,j,i)]):0.f;
    float a=rx*(ROWX(v,k,j,i+1,ws5,xr)-ROWX(v,k,j,i,ws5,xl)+ROWY(v,k,j+1,i,ws5,cr)-ROWY(v,k,j,i,ws5,cl))+rz*(ROWZ(v,k+1,j,i,ws5,zr)-ROWZ(v,k,j,i,ws5,zl));
    float now=v0[n]-a;
    if(k==0){float s=sqrtf(v[n]*v[n]+.0625f*(ul+ur+u[AT(k,jm,i)]+u[AT(k,jm,ip)])*(ul+ur+u[AT(k,jm,i)]+u[AT(k,jm,ip)])+.09f);now-=dt/DZ*drag*s*v[n];}
    v1[n]=now;
  }
  if(k==0)w1[n]=0.f;
  else{
    float xl=.5f*(u[AT(k-1,j,i)]+u[n]),xr=.5f*(u[AT(k-1,j,ip)]+u[AT(k,j,ip)]);
    float yl=.5f*(v[AT(k-1,j,i)]+v[n]),yr=.5f*(v[AT(k-1,jp,i)]+v[AT(k,jp,i)]);
    float zl=.5f*(w[AT(k-1,j,i)]+w[n]),zr=.5f*(w[n]+wr);
    float a=rx*(ROWX(w,k,j,i+1,ws5,xr)-ROWX(w,k,j,i,ws5,xl)+ROWY(w,k,j+1,i,ws5,yr)-ROWY(w,k,j,i,ws5,yl))+rz*(ROWZ(w,k+1,j,i,ws5,zr)-ROWZ(w,k,j,i,ws5,zl));
    float lift=9.81f/300.f*.5f*(tv[AT(k-1,j,i)]-mean[k-1]+tv[n]-mean[k]);
    w1[n]=(w0[n]-a+dt*lift)/(1.f+dt*damp[k]);
  }
}
extern "C" __global__ void divergence(const float*__restrict__ u,const float*__restrict__ v,const float*__restrict__ w,float*__restrict__ d,float dt){
  long long n=(long long)blockIdx.x*blockDim.x+threadIdx.x;
  if(n>=(long long)NYX*NZ)return;
  int k=n/NYX,j=(n%%NYX)/NX,i=n%%NX;
  d[n]=((u[AT(k,j,WX(i+1))]-u[n]+v[AT(k,WY(j+1),i)]-v[n])/DX+((k<NZ-1?w[AT(k+1,j,i)]:0.f)-(k?w[n]:0.f))/DZ)/dt;
}
extern "C" __global__ void columns(float2*__restrict__ d,const float*__restrict__ kx,const float*__restrict__ ky){
  const int MX=NX/2+1;
  int m=blockIdx.x*blockDim.x+threadIdx.x;
  if(m>=MX*NY)return;
  int j=m/MX,i=m%%MX;
  float lam=kx[i]+ky[j],r=1.f/(DZ*DZ),c[NZ];
  if(m==0)lam=1e-9f;
  float2 last;float beta;
  beta=-(r+lam);last=d[m];last.x/=beta;last.y/=beta;d[m]=last;
  for(int k=1;k<NZ;k++){
    c[k]=r/beta;
    beta=-((k<NZ-1?2.f:1.f)*r+lam)-r*c[k];
    long long n=(long long)k*MX*NY+m;
    float2 b=d[n];b.x=(b.x-r*last.x)/beta;b.y=(b.y-r*last.y)/beta;d[n]=b;last=b;
  }
  for(int k=NZ-2;k>=0;k--){
    long long n=(long long)k*MX*NY+m;
    float2 b=d[n];b.x-=c[k+1]*last.x;b.y-=c[k+1]*last.y;d[n]=b;last=b;
  }
}
extern "C" __global__ void project(float*__restrict__ u,float*__restrict__ v,float*__restrict__ w,const float*__restrict__ p,float dt){
  long long n=(long long)blockIdx.x*blockDim.x+threadIdx.x;
  if(n>=(long long)NYX*NZ)return;
  int k=n/NYX,j=(n%%NYX)/NX,i=n%%NX;
  u[n]-=dt/DX*(p[n]-p[AT(k,j,WX(i-1))]);
  v[n]-=dt/DX*(p[n]-p[AT(k,WY(j-1),i)]);
  if(k)w[n]-=dt/DZ*(p[n]-p[AT(k-1,j,i)]);
}
''' % (NX, NY, NZ, DX, DZ)
K = cuda_kernels.build(SRC, ['thermo', 'stage', 'divergence', 'columns', 'project'])
dev = 'cuda'; cells = NX * NY * NZ
f32 = lambda a: torch.tensor(np.asarray(a, dtype=np.float32), device=dev)
new = lambda: torch.zeros((NZ, NY, NX), device=dev)
torch.manual_seed(SEED)
now = [new() for _ in range(5)]
wind = f32(prof('wind'))[:, None, None]
now[0] += wind
now[3] += f32(theta - 300)[:, None, None]; now[4] += f32(water)[:, None, None]
low = (torch.arange(NZ, device=dev) * DZ < 900)[:, None, None]
now[3] += (torch.rand((NZ, NY, NX), device=dev) - .5) * .25 * low
now[4] += (torch.rand((NZ, NY, NX), device=dev) - .5) * .10 * low
base = [new() for _ in range(5)]; nxt = [new() for _ in range(5)]
tv = new(); ql = new(); rhs = new()
ex, pr = f32(exner), f32(pressure)
top = NZ * DZ
faces = np.arange(NZ) * DZ
damp = f32(np.where(faces > .82 * top, np.sin(np.pi / 2 * (faces - .82 * top) / (.18 * top)) ** 2 / 60., 0.))
kx = f32((2 - 2 * np.cos(2 * np.pi * np.arange(NX // 2 + 1) / NX)) / DX ** 2); ky = f32((2 - 2 * np.cos(2 * np.pi * np.arange(NY) / NY)) / DX ** 2)
one = (cells, 1, 1)
def pressureStep(f, dt):
    K['divergence'](one, f[0], f[1], f[2], rhs, dt)
    spec = torch.fft.rfft2(rhs)
    K['columns'](((NX // 2 + 1) * NY, 1, 1), spec, kx, ky)
    p = torch.fft.irfft2(spec, s=(NY, NX))
    K['project'](one, f[0], f[1], f[2], p, dt)
clock, dt, nextShot, began, steps, log = 0., 2., 0., time.time(), 0, []
end = HOURS * 3600
def shot():
    K['thermo'](one, now[3], now[4], ex, pr, tv, ql)
    path = ql.sum(0) * DZ * 1.1                      # g/m2
    cover = float((path > 8).float().mean()); has = (ql > .01).flatten(1).any(1)
    where = torch.nonzero(has).flatten()
    low, high = (float(where[0]) * DZ, float(where[-1] + 1) * DZ) if len(where) else (0, 0)
    row = dict(t=round(clock), cover=round(cover, 4), low=low, high=high, qmax=round(float(ql.max()), 3), wmax=round(float(now[2].max()), 2), dt=round(dt, 2), s=round(time.time() - began), steps=steps)
    log.append(row); print(json.dumps(row), flush=True)
    json.dump(dict(case=case, nx=NX, nz=NZ, dx=DX, dz=DZ, rows=log), open(f'{out}/log.json', 'w'))
    return cover
def keep(name):
    np.savez_compressed(f'{out}/{name}.npz', ql=(ql.clamp(0, 4) * 60).round().to(torch.uint8).cpu().numpy(), w=(now[2].clamp(-10, 15) * 10 + 100).round().to(torch.uint8).cpu().numpy(), t=clock)
while clock < end:
    if steps % 4 == 0:
        speed = float((now[0].abs() / DX + now[1].abs() / DX + now[2].abs() / DZ).max())
        dt = min(6., 1.05 / max(speed, 1e-6), dt * 1.1)
        if not math.isfinite(speed): raise SystemExit('blew up')
    for a, b in zip(base, now): a.copy_(b)
    for share in (1 / 3, 1 / 2, 1.):
        K['thermo'](one, now[3], now[4], ex, pr, tv, ql)
        mean = tv.mean((1, 2)).contiguous()
        K['stage'](one, *base, *now, tv, mean, damp, damp, *nxt, dt * share, C['heat'], C['vapour'], .0025)
        pressureStep(nxt, dt * share)
        now, nxt = nxt, now
    clock += dt; steps += 1
    if clock >= nextShot:
        shot(); nextShot += EVERY
        if clock > float(opt.get('from', 3000)): keep(f't{round(clock / 60):03d}')
shot(); keep('last')
