import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBcKtx2,installCompressedTextures,facadeTextureCodec,BC_VK_FORMATS} from '../../../../digital_twin/visualization/web/vworld_compressed_textures.js';
import {loadVWorldBuildings} from '../../../../digital_twin/visualization/web/building_streaming.js';

// Written by communication/external/vworld_texture.py ktx2_bc(): an 8x4 BC1
// texture and a 4x4 BC3 one. They pin the Python writer to this reader.
const BC1_8x4='q0tUWCAyMLsNChoKgwAAAAEAAAAIAAAABAAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAaAAAACwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACYAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAsAAAAAAAAAAIAKACAAQEAAwMAAAgAAAAAAAAAAAA/AAAAAAAAAAAA/////wAAAAALMFV6n8TpDjNYfaLH7BE2';
const BC3_4x4='q0tUWCAyMLsNChoKiQAAAAEAAAAEAAAABAAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAaAAAADwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACwAAAAAAAAABAAAAAAAAAAEAAAAAAAAAA8AAAAAAAAAAIAOACCAQEAAwMAABAAAAAAAAAAAAA/DwAAAAAAAAAA/////0AAPwAAAAAAAAAAAP////8AAAAAAAAAAAAAAAAFEh8sOUZTYG16h5ShrrvI';
const bytes=b64=>new Uint8Array(Buffer.from(b64,'base64'));
const hex=view=>Buffer.from(view.buffer,view.byteOffset,view.byteLength).toString('hex');

function cesium({original=async()=>'basis-result'}={}){
  class CompressedTextureBuffer{constructor(internalFormat,datatype,width,height,bufferView){Object.assign(this,{internalFormat,datatype,width,height,bufferView});}}
  const transcoder={calls:[],transcode(...a){this.calls.push(a);return original(...a);}};
  return {KTX2Transcoder:transcoder,CompressedTextureBuffer,RuntimeError:class extends Error{},
    PixelFormat:{RGB_DXT1:0x83f0,RGBA_DXT1:0x83f1,RGBA_DXT5:0x83f3},PixelDatatype:{UNSIGNED_BYTE:0x1401}};
}

test('the Python KTX2 writer and this reader agree on BC1 and BC3 layouts',()=>{
  const bc1=parseBcKtx2(bytes(BC1_8x4));
  assert.deepEqual({...bc1,levels:undefined},{vkFormat:131,width:8,height:4,levels:undefined});
  assert.equal(bc1.levels.length,1);
  assert.equal(hex(bytes(BC1_8x4).subarray(bc1.levels[0].offset,bc1.levels[0].offset+bc1.levels[0].length)),'0b30557a9fc4e90e33587da2c7ec1136');
  const bc3=parseBcKtx2(bytes(BC3_4x4));
  assert.equal(bc3.vkFormat,137);assert.equal(bc3.levels[0].length,16);assert.equal(bc3.levels[0].offset%16,0);
  assert.equal(BC_VK_FORMATS[bc1.vkFormat],'RGB_DXT1');assert.equal(BC_VK_FORMATS[bc3.vkFormat],'RGBA_DXT5');
});

test('anything that is not a plain BC KTX2 is left to Cesium',()=>{
  const good=bytes(BC1_8x4),view=()=>new DataView(copy.buffer),copy=new Uint8Array(good);
  assert.equal(parseBcKtx2(new Uint8Array([1,2,3])),null);
  const identifier=new Uint8Array(good);identifier[1]=0;assert.equal(parseBcKtx2(identifier),null);
  view().setUint32(12,0,true);assert.equal(parseBcKtx2(copy),null,'vkFormat 0 is Basis: Cesium transcodes it');
  copy.set(good);view().setUint32(44,1,true);assert.equal(parseBcKtx2(copy),null,'supercompressed');
  copy.set(good);view().setUint32(36,6,true);assert.equal(parseBcKtx2(copy),null,'cube map');
  assert.equal(parseBcKtx2(good.subarray(0,good.length-1)),null,'truncated level');
  copy.set(good);view().setUint32(20,12,true);assert.equal(parseBcKtx2(copy),null,'level size must match the blocks');
});

test('BC KTX2 images become S3TC CompressedTextureBuffers without copying; others reach Cesium untouched',async()=>{
  const C=cesium(),original=C.KTX2Transcoder.transcode;
  const adapter=installCompressedTextures(C);
  assert.ok(adapter);assert.equal(installCompressedTextures(C),adapter,'installed once');
  const data=bytes(BC1_8x4),buffer=await C.KTX2Transcoder.transcode(data,{s3tc:true});
  assert.ok(buffer instanceof C.CompressedTextureBuffer);
  assert.deepEqual([buffer.internalFormat,buffer.datatype,buffer.width,buffer.height],[0x83f0,0x1401,8,4]);
  assert.equal(buffer.bufferView.buffer,data.buffer,'a view of the fetched bytes');
  assert.equal(hex(buffer.bufferView),'0b30557a9fc4e90e33587da2c7ec1136');
  assert.equal((await C.KTX2Transcoder.transcode(bytes(BC3_4x4).buffer,{s3tc:true})).internalFormat,0x83f3);
  await assert.rejects(C.KTX2Transcoder.transcode(bytes(BC1_8x4),{s3tc:false}),/S3TC/);
  const other=new Uint8Array(200);
  assert.equal(await C.KTX2Transcoder.transcode(other,{astc:true}),'basis-result');
  assert.equal(C.KTX2Transcoder.calls.length,1);assert.equal(C.KTX2Transcoder.calls[0][0],other);
  assert.deepEqual(adapter.stats(),{textures:2,bytes:32});
  adapter.release();assert.equal(C.KTX2Transcoder.transcode,original);
});

test('pages ask for BC only on an S3TC context with the adapter in place',()=>{
  assert.equal(facadeTextureCodec(cesium(),{context:{s3tc:false}}),'webp');
  assert.equal(facadeTextureCodec(cesium(),{}),'webp');
  assert.equal(facadeTextureCodec({},{context:{s3tc:true}}),'webp');
  const C=cesium();assert.equal(facadeTextureCodec(C,{context:{s3tc:true}}),'bc');assert.ok(C.KTX2Transcoder.aerodtBc);
});

test('the tileset asks for BC but trusts only what the relay says it served',async()=>{
  const load=async extras=>{
    let url;const C={...cesium(),Resource:class{constructor(o){Object.assign(this,o);}},Credit:class{},
      ShadowMode:{DISABLED:0},Cesium3DTileset:{fromUrl:async resource=>{url=resource.url;return {extras};}}};
    const tiles=await loadVWorldBuildings(C,{scene:{context:{s3tc:true}}});
    return {url,codec:tiles.aerodtTextureCodec};
  };
  assert.deepEqual(await load({aerodtTextureCodec:'bc'}),{url:'/api/visualization/vworld/3d/vworld_3d_facility.json?v=8&codec=bc&lift=32',codec:'bc'});
  assert.deepEqual(await load(undefined),{url:'/api/visualization/vworld/3d/vworld_3d_facility.json?v=8&codec=bc&lift=32',codec:'webp'},
    'an older relay ignores codec and serves WebP');
  let url;const C={...cesium(),Resource:class{constructor(o){Object.assign(this,o);}},Credit:class{},ShadowMode:{DISABLED:0},
    Cesium3DTileset:{fromUrl:async resource=>{url=resource.url;return {};}}};
  assert.equal((await loadVWorldBuildings(C,{scene:{context:{s3tc:false}}})).aerodtTextureCodec,'webp');
  assert.equal(url,'/api/visualization/vworld/3d/vworld_3d_facility.json?v=6&lift=32');
});
