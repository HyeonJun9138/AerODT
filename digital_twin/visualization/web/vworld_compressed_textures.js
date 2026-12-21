// The relay unwraps native BC blocks for S3TC or encodes WebP-sized photos
// as ASTC 4x4 on the server. Both go straight to the GPU as typed array views.
// Leave Basis and every other KTX2 format to Cesium's own transcoder.
export const BC_VK_FORMATS={131:'RGB_DXT1',133:'RGBA_DXT1',137:'RGBA_DXT5'};
const ASTC_4X4=157;
const GPU_FORMATS={...BC_VK_FORMATS,[ASTC_4X4]:'RGBA_ASTC'};
const IDENTIFIER=[0xab,0x4b,0x54,0x58,0x20,0x32,0x30,0xbb,0x0d,0x0a,0x1a,0x0a];

export function facadeQuery(codec){
  if(codec==='astc')return 'v=10&codec=astc';
  return codec==='bc'?'v=9&codec=bc':'v=7';
}

export function parseFacadeKtx2(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length<104)return null;
  for(let i=0;i<IDENTIFIER.length;i++)if(bytes[i]!==IDENTIFIER[i])return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const vkFormat=view.getUint32(12,true);
  if(!GPU_FORMATS[vkFormat]||view.getUint32(16,true)!==1)return null;
  const width=view.getUint32(20,true),height=view.getUint32(24,true);
  const depth=view.getUint32(28,true),layers=view.getUint32(32,true),faces=view.getUint32(36,true);
  const levelCount=Math.max(1,view.getUint32(40,true)),supercompression=view.getUint32(44,true);
  if(!width||!height||depth||layers||faces!==1||supercompression!==0)return null;
  const blockBytes=vkFormat===137||vkFormat===ASTC_4X4?16:8,levels=[];
  const end=80+levelCount*24;
  if(end>bytes.length||levelCount>1+Math.floor(Math.log2(Math.max(width,height))))return null;
  for(let level=0;level<levelCount;level++){
    const base=80+level*24,offset=Number(view.getBigUint64(base,true)),length=Number(view.getBigUint64(base+8,true));
    const w=Math.max(1,width>>>level),h=Math.max(1,height>>>level);
    if(offset<end||offset%blockBytes||length!==Math.ceil(w/4)*Math.ceil(h/4)*blockBytes||
        Number(view.getBigUint64(base+16,true))!==length||offset+length>bytes.length)return null;
    levels.push({offset,length,width:w,height:h});
  }
  return {vkFormat,width,height,levels};
}

export function parseBcKtx2(bytes){
  const parsed=parseFacadeKtx2(bytes);
  return parsed&&BC_VK_FORMATS[parsed.vkFormat]?parsed:null;
}

export function installCompressedTextures(C){
  const transcoder=C?.KTX2Transcoder;
  if(!transcoder||typeof transcoder.transcode!=='function'||!C.CompressedTextureBuffer||!C.PixelFormat||!C.PixelDatatype)return null;
  if(transcoder.aerodtBc)return transcoder.aerodtBc;
  const original=transcoder.transcode;
  const stats={textures:0,bytes:0};
  transcoder.transcode=function(buffer,supported){
    const bytes=buffer instanceof ArrayBuffer?new Uint8Array(buffer):ArrayBuffer.isView(buffer)?new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength):null;
    const parsed=bytes&&parseFacadeKtx2(bytes);
    if(!parsed)return original.apply(this,arguments);
    const astc=parsed.vkFormat===ASTC_4X4;
    const format=C.PixelFormat[GPU_FORMATS[parsed.vkFormat]];
    if(!format||!(astc?supported?.astc:supported?.s3tc)){
      return Promise.reject(new (C.RuntimeError??Error)((astc?'ASTC':'S3TC')+' textures are not available on this GPU'));
    }
    const levels=parsed.levels.map(level=>new C.CompressedTextureBuffer(format,C.PixelDatatype.UNSIGNED_BYTE,level.width,level.height,
      bytes.subarray(level.offset,level.offset+level.length)));
    stats.textures++;stats.bytes+=parsed.levels.reduce((sum,level)=>sum+level.length,0);
    return Promise.resolve(levels.length===1?levels[0]:levels);
  };
  const adapter={stats:()=>({...stats}),release(){if(transcoder.transcode!==original)transcoder.transcode=original;delete transcoder.aerodtBc;}};
  transcoder.aerodtBc=adapter;
  return adapter;
}

// Safari may not expose navigator.connection. At tileset creation only,
// use recent body transfers already timed by the browser. Ignore disk hits,
// server wait and idle gaps. Overlapping requests share one link.
function slowDelivery(timing){
  const entries=timing?.getEntriesByType?.('resource');
  if(!entries?.length)return undefined;
  const cutoff=timing.now()-30000,spans=[];
  let bytes=0;
  for(let i=entries.length-1;i>=Math.max(0,entries.length-96);i--){
    const r=entries[i];
    if(!(r.responseStart>0&&r.responseStart>=cutoff&&r.responseEnd>r.responseStart&&
         r.transferSize>0&&r.encodedBodySize>=16384))continue;
    spans.push(r);bytes+=r.encodedBodySize;
  }
  if(bytes<262144)return undefined;
  spans.sort((a,b)=>a.responseStart-b.responseStart);
  let ms=0,end=0;
  for(const r of spans){
    ms+=Math.max(0,r.responseEnd-Math.max(end,r.responseStart));
    end=Math.max(end,r.responseEnd);
  }
  return ms>=600&&bytes*8<ms*4000;
}

// Check the rendering context itself. An iPhone user agent alone says
// nothing about the formats available to the current WebGL canvas.
export function facadeTextureCodec(C,scene,connection=globalThis.navigator?.connection,timing=globalThis.performance){
  try{
    const context=scene?.context;
    if(context?.s3tc&&C?.PixelFormat?.RGB_DXT1&&C.PixelFormat.RGBA_DXT5)return installCompressedTextures(C)?'bc':'webp';
    if(!context?.astc||C?.PixelFormat?.RGBA_ASTC!==0x93b0)return 'webp';
    // A GPU-ready atlas costs more bytes over the air. Keep WebP on an
    // explicitly metered or slow link. WebKit often has no connection API.
    if(connection?.saveData||['slow-2g','2g','3g'].includes(connection?.effectiveType))return 'webp';
    // A browser's default 4G downlink estimate can be pessimistic even
    // on a LAN. Use real transfers to identify a slow link in that case.
    if(slowDelivery(timing)??(connection?.effectiveType!=='4g'&&connection?.downlink>0&&connection.downlink<4))return 'webp';
    return installCompressedTextures(C)?'astc':'webp';
  }catch{return 'webp';}
}
