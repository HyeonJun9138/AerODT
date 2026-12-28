// The sky's programs are linked beside the frame, like those of the ground and the buildings
// (parallel_shader_compile.js).
//
// Cesium has one program for each way it can draw the sky: scattering worked out for every pixel or for the corners of
// the dome, its colours shifted or not. The first time another one is asked for it is made and linked in the draw of
// that same frame, and the frame waits for it. It is asked for at the worst moments: a display graded down because its
// frames are slow takes the lighter sky, and the seat of a cockpit shifts the sky's colours. So the sky goes on with
// the program it has until the other one is linked, a few frames later. Colours that come late that way are eased in,
// for the sky they change is in view by then.
//
// The draw does not use the program Cesium makes first but the one it derives from it for the logarithmic depth. The
// other sky is therefore made as a command of its own and derived by the scene, exactly as the scene will do it, and
// the shader cache hands the finished program to the sky when it asks for it. Cesium 1.143 only, and only with
// KHR_parallel_shader_compile; otherwise nothing is touched. Returns what undoes it.
const COLOUR=1,PER_PIXEL=4,GLOBE_THROUGH=8,EASE_MS=240;

export function linkSkyBeside(C,scene,{now=()=>performance.now()}={}) {
  const sky=scene?.skyAtmosphere,context=scene?.context,gl=context?._gl,compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
  const parts=[C._shadersAtmosphereCommon,C._shadersSkyAtmosphereCommon],vertex=C._shadersSkyAtmosphereVS,fragment=C._shadersSkyAtmosphereFS;
  if(!C.VERSION?.startsWith?.('1.143.')||typeof sky?.update!=='function'||!('_flags' in sky)||!compiler?.warm||
      !parts.every(Boolean)||!vertex||!fragment||!C.ShaderSource||!C.ShaderProgram?.fromCache||!C.DrawCommand.shallowClone||
      typeof scene.updateDerivedCommands!=='function'||!gl?.getExtension?.('KHR_parallel_shader_compile'))return ()=>{};
  const shifted=value=>Math.abs(value)>1e-7;
  // What the engine's own update is about to ask for.
  const wanted=(frameState,globe)=>{
    const through=Boolean(frameState.globeTranslucencyState?.translucent);
    return (shifted(sky.hueShift)||shifted(sky.saturationShift)||shifted(sky.brightnessShift)?COLOUR:0)|
      (sky.perFragmentAtmosphere||through||!globe?.show?PER_PIXEL:0)|(through?GLOBE_THROUGH:0);
  };
  let next=null,late=null;
  // The colours are read by the draw itself, from the command's own list of values.
  const values=sky._command?.uniformMap,colours=values?.u_hsbShift;
  if(typeof colours==='function')values.u_hsbShift=function(){
    const shift=colours.apply(this,arguments);
    if(late===null)return shift;
    const t=Math.min(1,Math.max(0,(now()-late)/EASE_MS)),share=t*t*(3-2*t);
    if(t>=1)late=null;
    shift.x*=share;shift.y*=share;shift.z*=share;
    return shift;
  };
  const drop=()=>{if(next&&!next.program.isDestroyed?.())next.program.destroy();next=null;};
  const linked=(flags,frameState)=>{
    if(next?.flags!==flags){
      drop();
      const defines=[...(flags&COLOUR?['COLOR_CORRECT']:[]),...(flags&PER_PIXEL?['PER_FRAGMENT_ATMOSPHERE']:[]),...(flags&GLOBE_THROUGH?['GLOBE_TRANSLUCENT']:[])];
      const source=own=>new C.ShaderSource({defines:[...defines],sources:[...parts,own]});
      const program=C.ShaderProgram.fromCache({context,vertexShaderSource:source(vertex),fragmentShaderSource:source(fragment)});
      const command=C.DrawCommand.shallowClone(sky._command);command.shaderProgram=program;
      next={flags,program,command};
    }
    // Every time, for it depends on the view: the flat map has no logarithmic depth, and its command no program for it.
    scene.updateDerivedCommands(next.command);
    // The same choice as the scene's when it draws a command.
    let drawn=next.command;
    if(frameState.useLogDepth)drawn=drawn.derivedCommands.logDepth?.command??drawn;
    if(scene.highDynamicRange)drawn=drawn.derivedCommands?.hdr?.command??drawn;
    return compiler.warm(gl,drawn.shaderProgram,frameState.frameNumber);
  };
  const own=Object.hasOwn(sky,'update'),update=sky.update;
  sky.update=function(frameState,globe) {
    const has=this._flags;
    // Until the sky has drawn once there is nothing to go on with: that happens behind the loading screen.
    if(has===undefined||!this.show||!frameState?.passes?.render)return update.call(this,frameState,globe);
    let flags=has,ready=true;
    try{
      flags=wanted(frameState,globe);
      if(flags!==has)ready=linked(flags,frameState);
    }catch{ready=true;}
    if(ready){
      if(flags!==has)late=flags&COLOUR&&!(has&COLOUR)&&next?.waited?now():null;
      const command=update.call(this,frameState,globe);
      // The sky holds the program itself now, unless it is not drawn at all (the flat map): it stays ready for it.
      if(this._flags===flags)drop();
      return command;
    }
    next.waited=true;
    this._flags=flags;
    try{return update.call(this,frameState,globe);}finally{this._flags=has;}
  };
  return ()=>{
    drop();
    if(typeof colours==='function')values.u_hsbShift=colours;
    if(own)sky.update=update;else delete sky.update;
  };
}
