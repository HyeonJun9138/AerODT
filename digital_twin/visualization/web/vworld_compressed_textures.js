// Uploads the relay's block-compressed V-World facade atlases (KTX2 holding
// the provider's own BC1/BC3 blocks, codec=bc) as S3TC textures.
//
// A CRN atlas is a crunched DXT texture. The relay unpacks it to its blocks,
// which the GPU samples directly: no image decode on either side, 4 bits per
// texel instead of 32, and the provider's native facade resolution. Cesium
// 1.143 routes every KTX2 image through KTX2Transcoder.transcode, whose worker
// only knows Basis-supercompressed and uncompressed formats. This adapter
// answers the BC formats itself (a header read and a view per level, no copy)
// and hands everything else to Cesium unchanged. The relay only serves BC to a
// page that asked for codec=bc, which it does only after this is installed on
// a context that exposes S3TC.
export const BC_VK_FORMATS={131:'RGB_DXT1',133:'RGBA_DXT1',137:'RGBA_DXT5'};
const IDENTIFIER=[0xab,0x4b,0x54,0x58,0x20,0x32,0x30,0xbb,0x0d,0x0a,0x1a,0x0a];

// {vkFormat,width,height,levels:[{offset,length,width,height}]} or null when
// the bytes are not a plain (unsupercompressed) KTX2 of a BC format.
export function parseBcKtx2(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length<104)return null;
  for(let i=0;i<IDENTIFIER.length;i++)if(bytes[i]!==IDENTIFIER[i])return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const vkFormat=view.getUint32(12,true);
  if(!BC_VK_FORMATS[vkFormat])return null;
  const width=view.getUint32(20,true),height=view.getUint32(24,true);
  const depth=view.getUint32(28,true),layers=view.getUint32(32,true),faces=view.getUint32(36,true);
  const levelCount=Math.max(1,view.getUint32(40,true)),supercompression=view.getUint32(44,true);
  if(!width||!height||depth||layers||faces!==1||supercompression!==0)return null;
  const blockBytes=vkFormat===137?16:8,levels=[];
  if(80+levelCount*24>bytes.length)return null;
  for(let level=0;level<levelCount;level++){
    const base=80+level*24,offset=Number(view.getBigUint64(base,true)),length=Number(view.getBigUint64(base+8,true));
    const w=Math.max(1,width>>level),h=Math.max(1,height>>level);
    if(length!==Math.ceil(w/4)*Math.ceil(h/4)*blockBytes||offset+length>bytes.length)return null;
    levels.push({offset,length,width:w,height:h});
  }
  return {vkFormat,width,height,levels};
}

export function installCompressedTextures(C){
  const transcoder=C?.KTX2Transcoder;
  if(!transcoder||typeof transcoder.transcode!=='function'||!C.CompressedTextureBuffer||!C.PixelFormat||!C.PixelDatatype)return null;
  if(transcoder.aerodtBc)return transcoder.aerodtBc;
  const original=transcoder.transcode;
  const stats={textures:0,bytes:0};
  transcoder.transcode=function(buffer,supported){
    const bytes=buffer instanceof ArrayBuffer?new Uint8Array(buffer):ArrayBuffer.isView(buffer)?new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength):null;
    const parsed=bytes&&parseBcKtx2(bytes);
    if(!parsed)return original.apply(this,arguments);
    if(!supported?.s3tc)return Promise.reject(new (C.RuntimeError??Error)('S3TC textures are not available on this GPU'));
    const format=C.PixelFormat[BC_VK_FORMATS[parsed.vkFormat]];
    const levels=parsed.levels.map(level=>new C.CompressedTextureBuffer(format,C.PixelDatatype.UNSIGNED_BYTE,level.width,level.height,
      bytes.subarray(level.offset,level.offset+level.length)));
    stats.textures++;stats.bytes+=parsed.levels.reduce((sum,level)=>sum+level.length,0);
    return Promise.resolve(levels.length===1?levels[0]:levels);
  };
  const adapter={stats:()=>({...stats}),release(){if(transcoder.transcode!==original)transcoder.transcode=original;delete transcoder.aerodtBc;}};
  transcoder.aerodtBc=adapter;
  return adapter;
}

// codec=bc only where the page can upload what it asks for: an S3TC context
// with the adapter in place. Anything else keeps the WebP relay.
export function facadeTextureCodec(C,scene){
  try{
    if(!scene?.context?.s3tc)return 'webp';
    return installCompressedTextures(C)?'bc':'webp';
  }catch{return 'webp';}
}
