// Usage: node prepare_campus_traffic.mjs <directory of pinned input GLBs> <asset directory>
import {NodeIO} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/core/dist/index.modern.js';
import {ALL_EXTENSIONS} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/extensions/dist/index.modern.js';
import {dequantize, dedup, flatten, join, prune} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/functions/dist/functions.modern.js';
import {MeshoptDecoder} from '../../data/workspace/environment/visual_assets/node_modules/meshoptimizer/index.module.js';
import {createHash} from 'node:crypto';
import {copyFileSync,mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [source,out,group]=process.argv.slice(2);
if(!source||!out)throw Error('Pass the source and output directories.');
const root=fileURLToPath(new URL('../../../',import.meta.url));
const basisDir=path.join(root,'data/workspace/environment/visual_assets/node_modules/three/examples/jsm/libs/basis');
const python=process.env.PYTHON??path.join(root,'data/workspace/environment/web_venv/Scripts/python.exe');
const inputs=group==='parking'?[
  ['family-sedan-lod1','parked_sedan_near','888340c9d14c2076639f40a339c4fe10913bd6afa5897538cdb6f6d58c314681'],
  ['family-sedan-lod2','parked_sedan_far','5bc150a22f9363ab1551c773282bd5da286cad2534304e2b24f12fbbca1e9d38'],
  ['hatchback-lod1','parked_hatchback_near','51816627382232b5d7f0582e2aaff6c5f63c482bd6c859e05022fa129ebdfce0'],
  ['hatchback-lod2','parked_hatchback_far','a313acc6600f7b0085875695ee477c39bbf8fa78c9c2d5127759a5ffc3252600'],
  ['suv-lod1','parked_suv_near','25b58b42925eb7b97cfdd6189b364573c6b951d35caed5ed925c7c02979ccbbc'],
  ['suv-lod2','parked_suv_far','58e1dd78021bd9d10c21980ae447b686d8a79cf9b01a0735bac79a8354b395e4'],
]:[
  ['delivery-van','delivery_van','1d76ab54664f2762964e80972229297078a1a3756e3d202e6b7cc020af08afab'],
  ['city-bus','city_bus','179db489f1b35c6413f08a676385f86d37478ae4089f204ece1c3fbfd009841c'],
  ['city-bicycle','city_bicycle','12c5a9caca320da7032fc7a76c3fec44cb116a1be3cccd116ee7bb8b4367530f'],
];
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.decoder':MeshoptDecoder});
const dir=mkdtempSync(path.join(tmpdir(),'aerodt-campus-basis-')),wrapper=path.join(dir,'transcoder.cjs');
// The bundled transcoder is a CommonJS module distributed with a .js suffix.
copyFileSync(path.join(basisDir,'basis_transcoder.js'),wrapper);
try {
  const basis=await createRequire(import.meta.url)(wrapper)({wasmBinary:readFileSync(path.join(basisDir,'basis_transcoder.wasm'))});
  basis.initializeBasis();await MeshoptDecoder.ready;
  for(const [file,name,sha] of inputs){
    const asset=readFileSync(path.join(source,file+'.glb'));
    if(createHash('sha256').update(asset).digest('hex')!==sha)throw Error('Source checksum mismatch: '+file);
    const doc=await io.readBinary(asset);
    for(const tex of doc.getRoot().listTextures()){
      const ktx=new basis.KTX2File(tex.getImage());
      try{
        if(!ktx.isValid()||!ktx.startTranscoding())throw Error('Invalid KTX2 image: '+tex.getName());
        const rgba=new Uint8Array(ktx.getImageTranscodedSizeInBytes(0,0,0,13));
        if(!ktx.transcodeImage(rgba,0,0,0,13,0,-1,-1))throw Error('KTX2 decode failed');
        const conversion=spawnSync(python,['-c',[
          'from PIL import Image','import sys',
          'image=Image.frombytes("RGBA",tuple(map(int,sys.argv[1:])),sys.stdin.buffer.read()).convert("RGB")',
          'image.thumbnail((1024,1024),Image.Resampling.LANCZOS)','image.save(sys.stdout.buffer,format="PNG")',
        ].join('\n'),String(ktx.getWidth()),String(ktx.getHeight())],{input:rgba,maxBuffer:16*1024*1024});
        if(conversion.status!==0)throw Error(conversion.stderr.toString());
        tex.setImage(new Uint8Array(conversion.stdout)).setMimeType('image/png');
      }finally{ktx.close();ktx.delete();}
    }
    for(const ext of doc.getRoot().listExtensionsUsed())
      if(['EXT_meshopt_compression','KHR_texture_basisu'].includes(ext.extensionName))ext.dispose();
    if(group==='parking')await doc.transform(dequantize(),flatten(),dedup(),join(),prune());
    await io.write(path.join(out,name+'.glb'),doc);
  }
} finally {unlinkSync(wrapper);rmdirSync(dir);}
