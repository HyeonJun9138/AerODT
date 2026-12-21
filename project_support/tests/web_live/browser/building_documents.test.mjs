import test from 'node:test';
import assert from 'node:assert/strict';
import {retainBuildingDocuments} from '../../../../digital_twin/visualization/web/building_documents.js';

function event(){
 const listeners=new Set();
 return {get size(){return listeners.size;},addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
   emit(...args){for(const fn of listeners)fn(...args);}};
}
const node=(props={})=>({
 children:[],_touchedFrame:1,_visitedFrame:1,_selectedFrame:1,
 contentUnloaded:true,contentReady:false,hasRenderableContent:true,
 ...props,
});
const documentTile=(...children)=>node({children,contentReady:true,contentUnloaded:false,
 hasTilesetContent:true,hasRenderableContent:false,
 _contentResource:{url:'/api/visualization/vworld/3d/Seoul/A/tileset.json?codec=bc'},
 unloadContent(){
   if(!this.hasRenderableContent)return;
   assert.equal(this.hasTilesetContent,false);
   this.contentUnloaded=true;this.contentReady=false;
   this.unloaded=(this.unloaded??0)+1;
 }});
function scene({version='1.143',codec='bc',total=13000}={}){
 const world={frameState:{frameNumber:1000},postRender:event()};
 const tileset={tileLoad:event(),aerodtTextureCodec:codec,statistics:{numberOfTilesTotal:total},isDestroyed:()=>false};
 const watch=retainBuildingDocuments({VERSION:version},world,tileset);
 const tick=(count=10)=>{for(let i=0;i<count;++i){++world.frameState.frameNumber;world.postRender.emit();}};
 return {watch,world,tileset,tick,push:tile=>tileset.tileLoad.emit(tile)};
}
test('a wholly cold external V-World document can request its unchanged URL again, without discharging resident siblings',()=>{
 const {watch,tileset,world,tick,push}=scene(),leaf=node(),nested=documentTile(leaf);
 const sector=documentTile(node({children:[nested,node()],hasEmptyContent:true,hasRenderableContent:false,contentReady:true,contentUnloaded:false}));
 const sibling=documentTile(node({contentReady:true,contentUnloaded:false,cacheNode:{}}));
 const url=sector._contentResource;
 push(sector);push(nested);push(sibling);
 assert.equal(sector.contentReady,true,'the tileLoad callback does not edit a traversal');
 tick();
 assert.equal(tileset.statistics.numberOfTilesTotal,12996);
 assert.equal(sector.contentUnloaded,true);assert.equal(sector.unloaded,1);
 assert.deepEqual(sector.children,[]);
 assert.equal(sector._contentResource,url);
 assert.equal(nested.unloaded,undefined,'orphan watchers go away with their parent');
 assert.equal(sibling.contentReady,true);
 Object.assign(sector,documentTile(node({_visitedFrame:world.frameState.frameNumber})));
 push(sector);tick();assert.equal(sector.contentReady,true);
 assert.equal(watch.stats.restored,1);
 watch.destroy();watch.destroy();
 assert.equal(tileset.tileLoad.size,0);assert.equal(world.postRender.size,0);
});
test('no member of a hot, loading, failing, expiring, debug or unknown tree is released',()=>{
 for(const props of [
   {_visitedFrame:999},{_touchedFrame:999},{_selectedFrame:999},{_visitedFrame:undefined},
   {contentUnloaded:false,contentReady:false},{cacheNode:{}},{contentReady:true,contentUnloaded:false},
   {_expiredContent:{}},{hasImplicitContent:true},{_debugBoundingVolume:{}},
   {hasMultipleContents:true},{contentFailed:true},
 ]){
   const {tick,push,tileset}=scene(),root=documentTile(node({children:[node(props)]}));
   push(root);tick(50);
   assert.equal(root.contentUnloaded,false,JSON.stringify(props));
   assert.equal(tileset.statistics.numberOfTilesTotal,13000);
 }
});
test('pins the adapter to its validated engine and source and yields after a small batch',()=>{
 for(const config of [{version:'1.144'},{codec:'webp'},{total:1400}]){
   const {tick,push}=scene(config),root=documentTile(node());
   push(root);tick(24);
   assert.equal(root.contentUnloaded,false);
 }
 const {tick,push}=scene();
 const other=documentTile(node());other._contentResource.url='https://example.org/other.json';
 push(other);tick(24);assert.equal(other.contentUnloaded,false);
 const many=Array.from({length:70},()=>documentTile(node()));
 for(const tile of many)push(tile);
 tick(1);
 assert.ok(many.filter(tile=>tile.contentUnloaded).length<=2);
 tick(500);
 assert.ok(many.every(tile=>tile.contentUnloaded));
});
