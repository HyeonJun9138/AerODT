"""Small deterministic PBR surfaces, embedded in the authored facility GLBs.

No remote assets. Linear ORM/normal maps and sRGB base colour use one UV set.
"""
import io
import numpy as np
from PIL import Image, ImageDraw, ImageFont


def display_art(name):
    # Draw in the physical aspect of the signs. The lounge and its boarding
    # information screen use separate rows of one small atlas.
    ink, aqua, dim = '#e9f8f7', '#65d6c5', '#507185'
    def sign(width, height):
        image=Image.new('RGBA',(width,height),'#10232f')
        return image,ImageDraw.Draw(image)
    def label(draw,x,y,text,size,fill=ink):
        draw.text((x,y),text,font=ImageFont.load_default(size=size),fill=fill,anchor='lm')
    if name=='screen':
        image,d=sign(512,288)
        d.rounded_rectangle((2,2,509,285),18,outline=dim,width=3)
        d.polygon([(86,43),(39,134),(74,134),(55,213),(116,105),(78,105)],fill=aqua)
        label(d,144,87,'DC CHARGER',45)
        label(d,146,157,'GROUND POWER',26,aqua)
        d.line((40,240,472,240),fill=dim,width=3)
        for x in range(360,460,24):d.rectangle((x,206,x+14,218),fill=aqua)
        return image.resize((256,256),Image.Resampling.LANCZOS)
    image,d=sign(256,256)
    header,head=sign(600,145)
    head.line([(88,35),(49,73),(88,111)],fill=aqua,width=12,joint='curve')
    head.line([(50,73),(140,73)],fill=aqua,width=12)
    label(head,185,73,'LOUNGE',78)
    image.paste(header.resize((256,74),Image.Resampling.LANCZOS),(0,3))
    board,b=sign(360,246)
    label(b,22,40,'DEPARTURES',32)
    b.rectangle((22,71,337,74),fill=aqua)
    # Wayfinding only. The operational board owns flight times and gates.
    for i,(title,arrow) in enumerate([('BOARDING','>'),('LIFT','<'),('STAIRS','<')]):
        label(b,24,105+i*50,title,23)
        label(b,302,105+i*50,arrow,28,aqua)
    image.paste(board.resize((256,169),Image.Resampling.LANCZOS),(0,82))
    return image

def surface(name, color, rough, metal, size=256):
    rng=np.random.default_rng(90210+sum(map(ord,name)))
    fine=rng.random((size,size)).astype(np.float32)
    seed=Image.fromarray((rng.random((16,16))*255).astype('uint8'))
    broad=np.asarray(seed.resize((size,size),Image.Resampling.BICUBIC),dtype=float)/255
    y,x=np.mgrid[0:size,0:size]/size
    grain=(fine-.5)*.035+(broad-.5)*.05
    height=(fine-.5)*.015
    if name=='limestone':
        aggregate=(fine>.954)*.075-(fine<.075)*.12
        grain=(fine-.5)*.09+(broad-.5)*.087+aggregate
        height=(fine-.5)*.036+(broad-.5)*.03+aggregate*.16
    elif name=='timber':
        rings=x*154+2.7*broad+1.6*np.sin(y*6.28)
        grain+=.073*np.sin(rings)+.039*np.sin(rings*3.12)+.09*(broad-.5)
        height+=np.sin(rings)*.015
    elif name in ('anodized','cladding'):
        grain+=(rng.random((size,1))-.5)*(.073 if name=='anodized' else .021)
        height=(fine-.5)*.007
    elif name in ('glass','clear'):
        # Faint laminated-glass tint, not a painted photograph of windows.
        grain=(1-y)*.13+np.exp(-((x-.27)/.23)**2)*.06-.045
        height*=.025
    base=np.clip(np.asarray(color[:3])[None,None,:]*(1+grain[:,:,None]),0,1)
    rgba=np.concatenate([base,np.full((size,size,1),color[3])],axis=2)
    base_image=Image.fromarray((rgba*255).astype('uint8'))
    if name in ('screen','wayfinding'):
        base_image=display_art(name)
        height.fill(0)
    dx=(np.roll(height,-1,1)-np.roll(height,1,1))*1.8
    dy=(np.roll(height,-1,0)-np.roll(height,1,0))*1.8
    normal=np.stack([-dx,-dy,np.ones_like(dx)],axis=2)
    normal/=np.linalg.norm(normal,axis=2,keepdims=True)
    # Subtle perimeter recess darkening. Physical cast shadows stay separate.
    edge=np.minimum.reduce([x,1-x,y,1-y])
    ao=.83+.17*np.clip(edge/.07,0,1)
    scatter=0 if name in ('screen','wayfinding') else .045
    orm=np.stack([ao,np.clip(rough+(fine-.5)*scatter,0,1),np.full_like(x,metal)],axis=2)
    def png(image):
        out=io.BytesIO();image.save(out,format='PNG',optimize=True);return out.getvalue()
    return [png(base_image),png(Image.fromarray((orm*255).astype('uint8'))),
            png(Image.fromarray(((normal*.5+.5)*255).astype('uint8')))]
