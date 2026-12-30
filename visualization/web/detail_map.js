// One small picture of natural structure that repeats without a seam, read by everything that needs
// more than an aerial photograph holds: the tilt of the river's waves, the grain of open ground, the
// crowns of a wood seen from above. Made by tools/visual_assets/build_surface_detail.py. Reading it
// costs one texture read where a pattern worked out in the shader cost dozens of sums, and its own
// smaller sizes keep it from shimmering far away.
//
//   u_detailMap.r, .g   tilt of wind waves along and across the wind (.5 is level)
//   u_detailMap.b       grain of open ground (mean .5)
//   u_detailMap.a       tree crowns from above, bright on top
import {handheld} from './memory_class.js';

export const DETAIL_MAP_URL='/visual-assets/environment/surface_detail/detail.bin';
export const DETAIL_MAP_SIZE=512;
export const DETAIL_GLSL=`
uniform sampler2D u_detailMap;
// Below a branch the level has to be given: how many metres one pixel covers against the metres
// one repeat of the picture covers.
vec4 detailAt(vec2 metres,float repeatM,float pixelM){
  return textureLod(u_detailMap,metres/repeatM,log2(max(1.,pixelM*${DETAIL_MAP_SIZE}./repeatM)));
}
`;

// One texture for a drawing context, shared by whatever asks and let go with the last of them.
const shared=new WeakMap();
export class DetailMap{
  constructor(C,scene,{read=url=>fetch(url)}={}){
    Object.assign(this,{C,scene,read});
    this.uniforms={u_detailMap:()=>this.texture??scene.context?.defaultTexture};
  }
  get texture(){return this.held?.texture??null;}
  load(){
    if(this.held||!this.C.Texture||!this.scene.context)return;
    let entry=shared.get(this.scene.context);
    if(!entry){
      entry={users:0,texture:null,gone:false};shared.set(this.scene.context,entry);
      this.read(DETAIL_MAP_URL).then(response=>response.ok?response.arrayBuffer():null).then(buffer=>{
        const pixels=buffer&&new Uint8Array(buffer);
        if(entry.gone||pixels?.length!==DETAIL_MAP_SIZE*DETAIL_MAP_SIZE*4)return;
        entry.texture=this.upload(pixels);this.scene.requestRender?.();
      }).catch(()=>{});   // without it the surfaces are the photograph alone
    }
    entry.users++;this.held=entry;
  }
  upload(pixels){
    const {C}=this,repeat=C.TextureWrap.REPEAT;
    const texture=new C.Texture({context:this.scene.context,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false,
      source:{width:DETAIL_MAP_SIZE,height:DETAIL_MAP_SIZE,arrayBufferView:pixels},
      sampler:new C.Sampler({wrapS:repeat,wrapT:repeat,minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
        magnificationFilter:C.TextureMagnificationFilter.LINEAR,
        // For what is read over a long pixel (water_surface.js); a level that is named is read as before.
        maximumAnisotropy:handheld()?1:Math.max(1,Math.min(8,C.ContextLimits?.maximumTextureFilterAnisotropy??1))})});
    texture.generateMipmap();
    return texture;
  }
  clear(){
    const entry=this.held;this.held=null;
    if(!entry||--entry.users>0)return;
    entry.gone=true;shared.delete(this.scene.context);
    if(entry.texture&&!entry.texture.isDestroyed?.())entry.texture.destroy();
  }
}
