"""Authored facility geometry stays in the operational envelope; PBR stays local."""
import importlib.util
import sys
import json
import struct
import tempfile
import unittest
from pathlib import Path
import numpy as np

ROOT=Path(__file__).resolve().parents[3]
TOOLS=ROOT/'project_support/tools/visual_assets'
sys.path.insert(0,str(TOOLS))
import build_vertiport_facilities as facilities
from build_gate_lounge import lounge

class FacilitySurfaceTests(unittest.TestCase):
 def test_bounds_winding_and_mesh_budget(self):
  for model in [facilities.terminal(),facilities.charger(),lounge()]:
   self.assertLessEqual(len(model.parts),8)
   self.assertLess(sum(len(p[3])//3 for p in model.parts.values()),2000 if model.kind==2 else 1000)
   for v,n,uv,ix in model.parts.values():
    v,n,ix=np.asarray(v),np.asarray(n),np.asarray(ix).reshape(-1,3)
    self.assertTrue(np.isfinite(v).all())
    lower=[-.5,-.5,-.54 if model.kind==2 else -.5]  # only the lounge doormat
    self.assertTrue((v>=np.asarray(lower)-.00001).all() and (v<=.50001).all())
    self.assertTrue(np.allclose(np.linalg.norm(n,axis=1),1))
    self.assertTrue((ix>=0).all() and (ix<len(v)).all())
    normal=np.cross(v[ix[:,1]]-v[ix[:,0]],v[ix[:,2]]-v[ix[:,0]])
    self.assertTrue(((normal*n[ix[:,0]]).sum(1)>0).all(),'backwards or collapsed triangle')
 def test_displays_read_from_the_stand_and_inside_and_panes_are_single_sheets(self):
  for model in [facilities.terminal(),facilities.charger(),lounge()]:
   self.assertEqual('screen' in model.parts,model.kind==0)
   self.assertEqual('wayfinding' in model.parts,model.kind!=0)
   v,n,uv,_=model.parts['screen' if model.kind==0 else 'wayfinding']
   for start in range(0,len(v),4):
    xyz=np.asarray(v[start:start+4]); tex=np.asarray(uv[start:start+4])
    self.assertTrue(np.all(np.sign(xyz[:,0]-xyz[:,0].mean())*n[start][2]==np.sign(tex[:,0]-.5)))
    self.assertTrue(np.all(np.sign(xyz[:,1]-xyz[:,1].mean())==-np.sign(tex[:,1]-tex[:,1].mean())))
   for glass in set(model.parts).intersection(facilities.GLASS):
    self.assertLessEqual(len(model.parts[glass][3])//3,32)
 def test_self_contained_pbr_and_deterministic_asset(self):
  with tempfile.TemporaryDirectory() as temp:
   for kind,build in enumerate([facilities.charger,facilities.terminal,lounge]):
    path=Path(temp)/'facility.glb';first=build().save(path);raw=path.read_bytes()
    second=build().save(path);self.assertEqual(first,second)
    magic,version,length=struct.unpack_from('<III',raw);self.assertEqual(length,len(raw));self.assertEqual(version,2)
    size=struct.unpack_from('<I',raw,12)[0];doc=json.loads(raw[20:20+size])
    self.assertEqual(doc['nodes'][0]['name'],'Facility');self.assertLess(len(raw),950000)
    for image in doc['images']:self.assertNotIn('uri',image);self.assertEqual(image['mimeType'],'image/png')
    for material in doc['materials']:
     self.assertIn('normalTexture',material);self.assertIn('occlusionTexture',material)
     self.assertIn('metallicRoughnessTexture',material['pbrMetallicRoughness'])
    for primitive in doc['meshes'][0]['primitives']:
     attrs=primitive['attributes']
     tags=doc['accessors'][attrs['TEXCOORD_1']]
     self.assertEqual(tags['count'],doc['accessors'][attrs['POSITION']]['count'])
     material=doc['materials'][primitive['material']]
     offset=28+size+doc['bufferViews'][tags['bufferView']]['byteOffset']
     values=np.frombuffer(raw,dtype='<f4',count=2*tags['count'],offset=offset).reshape(-1,2)
     self.assertTrue((values==[facilities.FINISH[material['name']],kind]).all())
     if material['name'] in ('screen','wayfinding'):self.assertIn('emissiveTexture',material)
    for view in doc['bufferViews']:
     self.assertEqual(view['byteOffset']%4,0)
     self.assertLessEqual(view['byteOffset']+view['byteLength'],doc['buffers'][0]['byteLength'])

if __name__=='__main__':unittest.main()
