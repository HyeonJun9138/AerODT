// Read-only Cesium visual regression for the active KP-2A GLB. Start
// kp2a_refined_preview.py first; this never opens the operator dashboard.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('../../environment/visual_assets/node_modules/playwright');

const root = path.resolve(__dirname, '../../..');
const output = path.resolve(root, process.argv[3] || 'data/workspace/visual_assets/kp2a/qa');
const base = process.argv[2] || 'http://127.0.0.1:8920';

async function measure(page) {
  return page.evaluate(() => new Promise(resolve => {
    const frames = [];let last = performance.now();
    const remove = window.qa.viewer.scene.postRender.addEventListener(() => {
      const now = performance.now();frames.push(now-last);last=now;
      if (frames.length < 125) return;
      remove();const sorted=frames.slice(5).sort((a,b)=>a-b);
      resolve({p50_ms:+sorted[60].toFixed(2),p95_ms:+sorted[114].toFixed(2),
        commands:window.qa.viewer.scene._frameState.commandList.length,
        hidden:document.hidden,canvas:[window.qa.viewer.canvas.width,window.qa.viewer.canvas.height]});
    });
  }));
}

async function main() {
  fs.mkdirSync(output,{recursive:true});
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  const report={renderer:'Cesium 1.143 via local read-only preview',scenes:[],pageErrors:[]};
  try {
    for (const variant of ['before','refined']) {
      const page=await browser.newPage({viewport:{width:1280,height:720}});
      page.on('pageerror',error=>report.pageErrors.push(error.message));
      await page.goto(base+'/?view=overview&tilt=0&rpm=0&chrome=0'+(variant==='before'?'&before=1':''));
      await page.waitForFunction(()=>window.ready,{timeout:60000});
      const capture=async (name, action, wide=false)=>{
        if (wide) await page.setViewportSize({width:1920,height:1080});
        if (action) await page.evaluate(action);
        await page.waitForTimeout(400);
        const state=await page.evaluate(()=>window.qa.state);
        if (state.errors.length || !state.ready) throw Error(name+': Cesium render failed '+state.errors);
        await page.screenshot({path:path.join(output,variant+'_'+name+'.png')});
        report.scenes.push({variant,name,state,viewport:wide?[1920,1080]:[1280,720]});
        return state;
      };
      const still=await capture('overview_stopped');
      if (variant==='refined' && (still.blur.some(Boolean)||still.links.some(v=>!v)))
        throw Error('KP-2A stationary blur or linkage nodes invalid');
      await capture('motor_stopped',()=>window.qa.setView('motor'));
      await capture('motor_port_stopped',()=>window.qa.setView('motor_port'));
      await capture('rear_motor_stopped',()=>window.qa.setView('rear_motor'));
      await capture('rear_port_stopped',()=>window.qa.setView('rear_port'));
      await capture('motor_base_stopped',()=>window.qa.setView('motor_base'));
      await page.evaluate(()=>window.qa.setView('motor'));
      const transitioning=await capture('motor_45_high',()=>{window.qa.setTilt(45);window.qa.setRpm(300)});
      if (variant==='refined' && transitioning.blur.some(v=>v!==true))
        throw Error('KP-2A high-speed blur not present at 45 degrees');
      const cruise=await capture('side_90_high',()=>{window.qa.setView('side');window.qa.setTilt(90);window.qa.setRpm(300)},true);
      if (variant==='refined' && (cruise.blur[2]!==false||cruise.blur[3]!==false))
        throw Error('KP-2A rear blur did not stop in fixed-wing mode');
      await capture('motor_90_stopped',()=>{window.qa.setView('motor');window.qa.setRpm(0)},true);
      await page.setViewportSize({width:1280,height:720});
      await capture('door_closed',()=>{window.qa.setRpm(0);window.qa.setTilt(0);window.qa.setView('door')});
      await capture('door_open',()=>window.qa.setDoor(true));
      await capture('underside',()=>{window.qa.setDoor(false);window.qa.setView('underside')});
      await page.setViewportSize({width:1920,height:1080});
      await page.evaluate(()=>{window.qa.setView('side');window.qa.setTilt(0);window.qa.setRpm(0)});
      await page.waitForTimeout(250);
      report[variant+'_frame_sample']=await measure(page);
      await page.close();
    }
    if(report.pageErrors.length)throw Error(report.pageErrors.join('; '));
    fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify({scenes:report.scenes.length,before:report.before_frame_sample,
      refined:report.refined_frame_sample,pageErrors:report.pageErrors.length}));
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
