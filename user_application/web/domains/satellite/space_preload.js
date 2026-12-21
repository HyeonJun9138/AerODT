// Preload the shared star catalogue and the first Earth images while the satellite
// domain's loading screen is open. Resolves how many assets were requested.
export async function preloadSpaceAssets({loadScene,fetch=(...args)=>globalThis.fetch(...args),date=new Date(),levels=2}={}){
  const scene=await loadScene();
  const stars=scene.loadStarCatalog(fetch).then(()=>1,()=>0);
  const manifest=await scene.loadSpaceManifest(fetch);
  if(!manifest)return stars;
  const paths=[manifest.lights?.image,manifest.clouds?.image];
  const month=scene.nearestMonth(Object.keys(manifest.day?.months??{}),scene.monthOf(date));
  const day=month?manifest.day.months[month]:null;
  if(day?.water)paths.push(day.water);
  if(typeof day?.tiles==='string'){
    const [columns,rows]=Array.isArray(manifest.day.root)?manifest.day.root:[2,1];
    for(let level=0;level<Math.min(levels,manifest.day.levels??5);level++)
      for(let x=0;x<columns*2**level;x++)for(let y=0;y<rows*2**level;y++)
        paths.push(day.tiles.replace('{z}',level).replace('{x}',x).replace('{y}',y));
  }
  const urls=paths.filter(path=>typeof path==='string'&&path).map(path=>scene.builtAssetUrl(manifest,path));
  // The body is read so the cache holds the whole file, not a cut-off answer.
  await Promise.allSettled(urls.map(url=>fetch(url).then(response=>response.ok?response.arrayBuffer():null)));
  return urls.length+await stars;
}
