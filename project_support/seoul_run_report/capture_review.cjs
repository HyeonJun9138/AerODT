// Capture the task-owned, read-only Cesium page in an isolated browser.
const {chromium}=require('playwright');
const fs=require('fs');
const path=require('path');
const out=path.resolve(__dirname,'../../data/workspace/documents/20261009_seoul_run_report');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
 const page=await browser.newPage({viewport:{width:1600,height:1050},deviceScaleFactor:1});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 try{
  await page.goto('http://127.0.0.1:18843/',{waitUntil:'networkidle',timeout:60000});
  await page.locator('#rows tr').first().waitFor({timeout:30000});
  await page.waitForFunction(()=>viewer.scene.globe.tilesLoaded);
  await page.screenshot({path:path.join(out,'figures/cesium_final.png'),fullPage:true});
  const finalRows=await page.locator('#rows tr').count();
  const finalTitle=await page.locator('#title').innerText();
  await page.locator('#near').click();
  await page.waitForFunction(()=>viewer.scene.globe.tilesLoaded);
  await page.screenshot({path:path.join(out,'qa/cesium_minimum.png'),fullPage:true});
  const result={status:errors.length?'review_errors':'passed',final_rows:finalRows,final_title:finalTitle,
   cesium_version:await page.evaluate(()=>Cesium.VERSION),webgl:await page.evaluate(()=>!!viewer.scene.context._gl),
   errors,scope:'Read-only historical state; no operational server controls; separate isolated browser.'};
  fs.writeFileSync(path.join(out,'qa/web_visual_review.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
