"""Prepare the actual branches, bark and needle distribution of Poly Haven Pine Tree 01 A.

The source directory contains the official 1k glTF, three diffuse JPEGs, the twig alpha
PNG and two slices of pine_tree_01.bin. --fetch downloads the verified inputs and stops
reading after the first tree's needle positions when a server ignores HTTP Range.
The derivative fits the source to the compact pines seen on the photographed terrace.
"""
import argparse
import hashlib
import io
import json
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

from aircraft_surfaces import Mesh, Surface, unit

ROOT = "https://dl.polyhaven.org/file/ph-assets/Models/"
BASE = "pine_tree_01"
FILES = {
    "pine_tree_01_1k.gltf": ("gltf/1k", "c81e8eebbda722313f07bed37b8b9156ce520f7fa95488d83a694d02fffdb469"),
    "pine_tree_01_trunk_a_diff_1k.jpg": ("jpg/1k", "cfb646cbc4b6cb2db410eb4342174ebe7812a4ae03520491e788722cf1867286"),
    "pine_tree_01_bark_diff_1k.jpg": ("jpg/1k", "5c76836b01c3536fa0e24207b67bf4f3315b53ebe2b4ecc6f08dfcf3f8d74929"),
    "pine_tree_01_twig_diff_1k.jpg": ("jpg/1k", "e649f0f9bc74d1af5f1a45eaf2fe7a29adaaddfab251f746b983da301e4b80e1"),
    "pine_tree_01_twig_alpha_1k.png": ("png/1k", "6f91aa99f2c27108d6f817f874954aa7df8bfbb4dea2673e9322555a6ae79d99"),
}
SLICES = {
    "pine_tree_01_branches.bin": (0, 3175876, "c0a8add714423d6959d217929b5d774bd03ab16ab242f262a4906d21ce66eece"),
    "pine_tree_01_needles.bin": (3175876, 81416952, "fec4a9352d1a6320be2e7b4de35fdaac5dc7094144e1c7f08d3f70ddc2f74e01"),
}


def checked(data, name, expected):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected Pine Tree 01 input {name}")
    return data


def fetch(directory):
    directory.mkdir(parents=True, exist_ok=True)
    for name, (subdir, digest) in FILES.items():
        with urllib.request.urlopen(f"{ROOT}{subdir}/{BASE}/{name}", timeout=90) as r:
            (directory/name).write_bytes(checked(r.read(), name, digest))
    url = f"{ROOT}gltf/8k/{BASE}/{BASE}.bin"
    for name, (offset, size, digest) in SLICES.items():
        req = urllib.request.Request(url, headers={"Range": f"bytes={offset}-{offset+size-1}"})
        with urllib.request.urlopen(req, timeout=90) as r:
            if r.status == 200:
                r.read(offset)
            elif not r.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                raise ValueError("Unexpected model byte range")
            (directory/name).write_bytes(checked(r.read(size), name, digest))


def read(directory, name):
    return checked((directory/name).read_bytes(), name, (FILES.get(name) or SLICES[name])[-1])


def compact(points, normals, uv, faces):
    # Cluster in metric space, preserving seams in the manufacturer's UV charts.
    keys = np.c_[np.floor(points/.050), np.floor(uv*5)]
    _, group = np.unique(keys.astype(np.int32), axis=0, return_inverse=True)
    group = group.ravel()
    count = np.bincount(group)
    def average(values):
        return np.stack([np.bincount(group, weights=v)/count for v in values.T], axis=1)
    tri = group[faces]
    tri = tri[(tri[:,0]!=tri[:,1]) & (tri[:,0]!=tri[:,2]) & (tri[:,1]!=tri[:,2])]
    return Surface(average(points), average(normals), average(uv), tri)


def shaped(points):
    out = points * np.array([.57, .27, .57])
    out[:,0] += .14*np.sin(points[:,1]*.30)
    out[:,1] = np.interp(points[:,1], [-.081,5.74,12,16.8,20.30], [0,1.86,3.48,4.60,5.4])
    return out


def needle_texture(directory):
    raw = np.asarray(Image.open(io.BytesIO(read(directory,"pine_tree_01_twig_diff_1k.jpg"))).convert("RGB"))
    alpha = np.asarray(Image.open(io.BytesIO(read(directory,"pine_tree_01_twig_alpha_1k.png"))).convert("L"))
    # This tile is one upward-pointing needle sprig. Neighbouring UV islands
    # carry cones and bare bark and must not appear between its needles.
    outer = Image.new("L", (1024,1024))
    ImageDraw.Draw(outer).polygon([(101,25),(136,36),(167,58),(207,76),(224,107),(223,166),(194,237),
                                  (163,290),(143,368),(148,439),(143,451),(127,451),(128,368),
                                  (102,299),(73,263),(67,237),(34,211),(24,144),(35,72),(70,42)], fill=255)
    mask = np.minimum(np.asarray(outer),alpha)[21:455,21:229]
    colors = raw[21:455,21:229]
    indices = ndimage.distance_transform_edt(mask<75,return_distances=False,return_indices=True)
    image = Image.fromarray(np.dstack([colors[tuple(indices)],mask]))
    stream=io.BytesIO()
    image.save(stream,"PNG",optimize=True)
    return stream.getvalue()


def needle_mesh(source):
    # Sample the original 6.78 million needle vertices by occupied volume. The
    # positions, gaps between boughs and crown heights stay tied to the original.
    samples = shaped(np.frombuffer(source,"<f4").reshape(-1,3)[::16])
    rng = np.random.default_rng(17062011)
    bins, ids = np.unique(np.floor(samples/.225).astype(np.int32), axis=0, return_inverse=True)
    ids = ids.ravel()
    count = np.bincount(ids)
    centres = np.stack([np.bincount(ids,weights=a)/count for a in samples.T],axis=1)
    groups = np.repeat(np.arange(len(bins)),np.clip(np.ceil(count/39).astype(int),2,6))
    base = centres[groups] + rng.uniform(-.105,.105,(len(groups),3))
    angles = np.arctan2(base[:,0],base[:,2])+rng.normal(0,.70,len(base))
    axis = unit(np.c_[np.sin(angles),rng.uniform(-.30,1.05,len(base)),np.cos(angles)])
    shoulder = unit(np.cross(axis,[0,1,0]))
    normal = unit(np.cross(shoulder,axis))
    roll = rng.uniform(-1.06,1.06,(len(base),1))
    across = shoulder*np.cos(roll)+normal*np.sin(roll)
    up = unit(np.cross(across,axis))
    length = rng.uniform(.26,.49,(len(base),1))
    width = length*rng.uniform(.21,.31,(len(base),1))
    pts=[];uv=[]
    for along,arch in [(0,0),(.47,.07),(1,.018)]:
        for sign in (-1,1):
            pts.append(base+axis*length*along+up*length*arch+across*width*sign)
            uv.append([(sign+1)/2,1-along])
    p=np.stack(pts,axis=1)
    faces=(np.arange(len(p))[:,None,None]*6+np.array([[0,2,1],[1,2,3],[2,4,3],[3,4,5]])).reshape(-1,3)
    return Surface(p, np.repeat(up[:,None,:],6,axis=1), np.tile(uv,(len(p),1)), faces)


def add_pines(doc, materials, directory, centre_x, centre_z):
    source = json.loads(read(directory,"pine_tree_01_1k.gltf"))
    stems = read(directory,"pine_tree_01_branches.bin")
    def values(index, width):
        a=source["accessors"][index]
        b=source["bufferViews"][a["bufferView"]]
        dtype={5123:"<u2",5126:"<f4"}[a["componentType"]]
        return np.frombuffer(stems,dtype,count=a["count"]*width,offset=b.get("byteOffset",0)).reshape(-1,width)
    tree=Mesh()
    for part, name, file in zip(source["meshes"][0]["primitives"][:2],["Pine bough bark","Pine trunk bark"],
                                ["pine_tree_01_bark_diff_1k.jpg","pine_tree_01_trunk_a_diff_1k.jpg"]):
        a=part["attributes"]
        points=shaped(values(a["POSITION"],3))
        tree.add(name, compact(points,unit(values(a["NORMAL"],3)/[.57,.27,.57]),
                               values(a["TEXCOORD_0"],2), values(part["indices"],1).reshape(-1,3)))
        materials[name]={"color":(1,1,1), "roughness":.90, "textures":{"base":(read(directory,file),"image/jpeg")}}
    tree.add("Pine needle sprays",needle_mesh(read(directory,"pine_tree_01_needles.bin")))
    materials["Pine needle sprays"]={"color":(1,1,1),"roughness":.84,"double":True,
                                     "textures":{"base":(needle_texture(directory),"image/png")}}
    prototype=doc.mesh("Pruned forecourt pine",tree,materials,extras={"campusLabel":4})
    doc.doc["materials"][doc.material_index["Pine needle sprays"]].update(alphaMode="MASK",alphaCutoff=.32)
    for i,(x,z,h,yaw) in enumerate([(-4.8,-3.2,5.1,-.6),(-1.7,-4.3,5.9,.85),
                                     (1.9,-4.0,6.15,-1.51),(4.8,-2.8,4.9,1.97)]):
        if i:
            doc.doc["nodes"][0]["children"].append(len(doc.doc["nodes"]))
            doc.doc["nodes"].append({"name":f"Pruned forecourt pine {i+1}",
                                     "mesh":doc.doc["nodes"][prototype]["mesh"],"extras":{"campusLabel":4}})
        doc.doc["nodes"][-1].update(translation=[centre_x+x,2.72,centre_z+z],scale=[h/5.4]*3,
                                    rotation=[0,float(np.sin(yaw/2)),0,float(np.cos(yaw/2))])


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch",required=True,type=Path,metavar="DIRECTORY")
    fetch(parser.parse_args().fetch)

