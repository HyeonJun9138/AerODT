"""Use the same padded patch for training and live road-user classification."""
import numpy as np
from PIL import Image

LABELS=(1,9,10,15)
SIDE=48
MARGIN=.19


def rider_region(image, box, *, jitter=(0.,0.,1.)):
    w,h=image.size
    l,t,r,b=box
    width,height=(r-l)*w,(b-t)*h
    cx=(l+r)*w/2+jitter[0]*width
    cy=(t+b)*h/2+jitter[1]*height
    dx=(.5+MARGIN)*width*jitter[2]
    dy=(.5+MARGIN)*height*jitter[2]
    return np.asarray(image.transform((SIDE,SIDE),Image.Transform.EXTENT,
                                      (cx-dx,cy-dy,cx+dx,cy+dy),Image.Resampling.BILINEAR))
