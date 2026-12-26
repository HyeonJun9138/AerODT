"""Exercise the production WebGL2 projection offline: two in-line actuator disks, and the open boundary."""
from pathlib import Path
from urllib.parse import urlsplit

import pytest

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / "solutions/aam/aircraft_analysis/ui"
THREE = ROOT / "data/workspace/environment/visual_assets/node_modules/three/build"
PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/three.module.js"}}</script>"""

RUN = """async fitted => {
  const T = await import('three');
  const {VolumeSolver} = await import('/volume_solver.js');
  const {volumeGrid, volumeBounds, voxelHull, volumeInputs, volumeReadings} = await import('/volume_grid.js');
  const {solveDrives, rotorSetup} = await import('/powered_wake.js');
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl?.getExtension('EXT_color_buffer_float')) return null;
  const renderer = new T.WebGLRenderer({canvas, context: gl});
  const stats = {geometry:{extent_m:8, clearance_m:1, motors:[
      {tilt:true,x:2,y:0,z:0,spin:1},{tilt:true,x:-2,y:0,z:0,spin:-1}]},
      rho:1.225, disk_loading:220, thrust_weight:1.65, tunnel:{speed:18}};
  const design = {length_m:6,diameter_m:2,motor_kw:28};
  const pose = {alpha:0,tilt:90};
  const make = target=>solveDrives(rotorSetup(design,stats,90,0,{power:75,interact:true,target}));
  const rear=make('rear'), all=make('all');
  const edge = {role:'wing',pos:[-.08,.065,-.35,.08,.065,-.35,.08,.065,.35,-.08,.065,.35],idx:[0,1,2,0,2,3]};
  const grid=fitted?volumeGrid(48,volumeBounds([edge],stats.geometry,design.diameter_m)):volumeGrid(32);
  async function run(enabled){
    const flow=new VolumeSolver(renderer,grid,voxelHull(grid,[edge]));
    await flow.prepare();
    const values=[];
    try{
      // Equal physical step counts in both experiments, independent of
      // timer-query support, GPU speed and the interactive frame budget.
      const initial=volumeInputs(grid,stats,pose,rear,design).dt;
      const powered=volumeInputs(grid,stats,pose,all,design).dt;
      for(let i=0;i<56;i++){
        const on=i>=24&&enabled;
        for(let k=0;k<3;k++)flow.advance(on?powered:initial,stats,pose,on?all:rear,'overview',false,design);
        if(![23,24,38,55].includes(i))continue;
        const pixels=await renderer.readRenderTargetPixelsAsync(flow.previous,0,0,4,1,new Float32Array(16));
        if(!pixels.every(Number.isFinite))throw Error('invalid GPU flow');
        values.push(volumeReadings(flow.inputs,pixels));
      }
      return values;
    }finally{flow.dispose();}
  }
  async function impulseCentroid(){
    // At zero wind the first provisional axial velocity must be centred
    // on the physical disk, including the half-cell MAC face offset.
    const still={...stats,tunnel:{speed:0}};
    const field=solveDrives(rotorSetup(design,still,90,0,{power:75,target:'front'}));
    const flow=new VolumeSolver(renderer,grid,voxelHull(grid,[]));
    try{
      await flow.prepare();
      flow.advance(.032,still,pose,field,'overview',false,design);
      const [x,y,z]=grid.origin;
      const offset=(z%grid.cols)*grid.nx,row=Math.floor(z/grid.cols)*grid.ny+y;
      const data=await renderer.readRenderTargetPixelsAsync(flow.interim,offset,row,grid.nx,1,
        new Uint16Array(4*grid.nx));
      let sum=0,moment=0;
      for(let i=0;i<grid.nx;i++){
        const v=T.DataUtils.fromHalfFloat(data[4*i]);
        sum+=v;moment+=v*(i+1-x);
      }
      return moment/sum;
    }finally{flow.dispose();}
  }
  try{
    const center=await impulseCentroid();
    const off=await run(false),on=await run(true);
    return {center,off,on,error:gl.getError()};
  }finally{renderer.dispose();}
}"""


# One hovering rotor in still air. Air enters by the top and the sides and leaves below.
# Returns, for every outer cell in the middle of a face, what the boundary holds and what it
# should hold given the flow beside it.
OPEN = """async () => {
  const T = await import('three');
  const {VolumeSolver} = await import('/volume_solver.js');
  const {volumeGrid, voxelHull, volumeInputs} = await import('/volume_grid.js');
  const {solveDrives, rotorSetup} = await import('/powered_wake.js');
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl?.getExtension('EXT_color_buffer_float')) return null;
  const renderer = new T.WebGLRenderer({canvas, context: gl});
  const stats = {geometry:{extent_m:8, clearance_m:1, motors:[{tilt:true,x:0,y:0,z:0,spin:1}]},
      rho:1.225, disk_loading:220, thrust_weight:1.65, tunnel:{speed:0}};
  const design = {length_m:6,diameter_m:2,motor_kw:28};
  const pose = {alpha:0,tilt:0};
  const field = solveDrives(rotorSetup(design,stats,0,0,{power:75,target:'all'}));
  const grid = volumeGrid(32), {nx,ny,nz,cols,width,height} = grid;
  const flow = new VolumeSolver(renderer,grid,voxelHull(grid,[]));
  try{
    await flow.prepare();
    const dt = volumeInputs(grid,stats,pose,field,design).dt;
    for(let i=0;i<90;i++)flow.advance(dt,stats,pose,field,'overview',false,design);
    const read = async target=>{
      const raw = await renderer.readRenderTargetPixelsAsync(target,0,0,width,height,new Uint16Array(4*width*height));
      return Float32Array.from(raw,T.DataUtils.fromHalfFloat);
    };
    // After a step: its result, the state it started from, the advected and the provisional velocity.
    const [now,before,advected,provisional] = [await read(flow.state),await read(flow.next),await read(flow.predictor),await read(flow.interim)];
    const at = (x,y,z)=>4*(x+(z%cols)*nx+width*(y+Math.floor(z/cols)*ny));
    const size = [nx,ny,nz], cells = [];
    for(let axis=0;axis<3;axis++)for(const side of [0,1]){
      const [a,b] = [0,1,2].filter(k=>k!==axis);
      for(let i=1;i<size[a]-1;i++)for(let j=1;j<size[b]-1;j++){
        const p=[0,0,0], q=[0,0,0];
        p[a]=q[a]=i;p[b]=q[b]=j;p[axis]=side?size[axis]-1:0;q[axis]=side?size[axis]-2:1;
        const inward = side?-1:1, outer = at(...p), inner = at(...q);
        const entry = Math.max(0,inward*provisional[inner+axis]);
        cells.push({axis,side,held:now[outer+3],expected:-.5*flow.u.stepH.value*entry*entry,entry,
          entering:inward*before[inner+axis]>0,
          crossflow:Math.hypot(advected[outer+a],advected[outer+b]),inside:Math.hypot(before[inner+a],before[inner+b]),
          normal:advected[outer+axis],copied:before[inner+axis]});
      }
    }
    return {cells,error:gl.getError()};
  }finally{flow.dispose();renderer.dispose();}
}"""


def evaluate(script, arg=None):
    """Run a script against the lab's own modules on a blank page. Skip where that is not possible."""
    pw = pytest.importorskip("playwright.sync_api")
    if not (THREE / "three.module.js").is_file():
        pytest.skip("Requires Three from the visual assets environment")
    sources = {p.name: p for p in LAB.glob("*.js")}
    sources.update({name: THREE / name for name in ("three.module.js", "three.core.js")})

    def serve(route):
        path = urlsplit(route.request.url).path
        if path == "/":
            return route.fulfill(content_type="text/html", body=PAGE)
        if path[1:] not in sources:
            return route.fulfill(status=404, body="")
        return route.fulfill(content_type="text/javascript", path=sources[path[1:]])

    with pw.sync_playwright() as driver:
        try:
            channel = None if Path(driver.chromium.executable_path).is_file() else "chrome"
            browser = driver.chromium.launch(channel=channel)
        except pw.Error as exc:
            pytest.skip(f"Requires a local Chromium browser ({exc})")
        try:
            page = browser.new_page()
            page.route("**/*", serve)
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.goto("http://localhost/")
            result = page.evaluate(script, arg)
            if result is None:
                pytest.skip("Requires floating point WebGL2 render targets")
            assert not errors
        finally:
            browser.close()
    assert result["error"] == 0
    return result


@pytest.mark.parametrize("fitted", [False, True], ids=["uniform", "stretched"])
def test_downstream_disk_responds_after_forward_drive_starts(fitted):
    """Another motor must not receive the steady analytical solution on the first step."""
    result = evaluate(RUN, fitted)
    assert result["center"] == pytest.approx(12 if fitted else 8, abs=0.025)
    on, off = result["on"], result["off"]
    assert on[0] == off[0]
    assert abs(on[1]["through"] - off[1]["through"]) < 0.15
    assert on[-1]["through"] > off[-1]["through"] + 0.4
    assert on[-1]["thrust"] < off[-1]["thrust"] - 3
    assert abs(on[-1]["wing"] - off[-1]["wing"]) > 0.5


def test_air_drawn_in_through_the_open_boundary_gains_no_energy():
    """Entering air arrives below ambient pressure by its dynamic pressure and without the wake's crossflow.

    With ambient pressure and a copy of the inside velocity there, air gains energy on its way in.
    An eddy of the wake that turns back at the outlet then grows until the whole flow breaks up,
    as it did after the rotors stopped or the pitch changed.
    """
    cells = evaluate(OPEN)["cells"]
    drawn = [c for c in cells if c["entry"] > 0.05]
    leaving = [c for c in cells if c["entry"] == 0]
    assert len(drawn) > 200 and len(leaving) > 50
    # Below ambient by the dynamic pressure of the entering air, ambient where it leaves.
    for c in drawn:
        assert c["held"] == pytest.approx(c["expected"], rel=4e-3)
    assert all(c["held"] == 0 for c in leaving)
    # The rotor pushes air down: in by the top, out by the bottom under the disk.
    assert max(c["entry"] for c in cells if c["axis"] == 1 and c["side"] == 1) > 0.05
    assert any(c["entry"] == 0 for c in cells if c["axis"] == 1 and c["side"] == 0)
    # Entering air brings the wind's crossflow, here none, and keeps its own speed through the face.
    entering = [c for c in cells if c["entering"]]
    assert any(c["inside"] > 0.02 for c in entering)
    assert all(c["crossflow"] == 0 and c["normal"] == c["copied"] for c in entering)
