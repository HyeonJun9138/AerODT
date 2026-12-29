// Makes what the painted sky needs beside the page: the noise clouds are carved from (about a second,
// once a visit) and the colour of the open sky for a look (some 50 ms each).
import {shapeNoise,detailNoise,cloudMap} from './cloud_noise.js';
import {skyTable} from './sky_radiance.js';

self.onmessage=({data:{id,noise,table}})=>{
  if(table){
    const made=skyTable(table);
    self.postMessage({id,...made},[made.pixels.buffer]);
    return;
  }
  const shape=shapeNoise(noise.shape),detail=detailNoise(noise.detail),map=cloudMap(noise.map);
  self.postMessage({id,size:noise,shape,detail,map},[shape.buffer,detail.buffer,map.buffer]);
};
