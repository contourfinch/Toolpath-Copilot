"""Shared source-frame geometry and deterministic planning previews."""
import hashlib
import json
import math
from pathlib import Path
import numpy as np


def load_model(request,base):
    from build123d import import_step
    if request.get('units')!='mm':raise ValueError('Planning requests require units=mm')
    path=(base/request['model_file']).resolve()
    if path.suffix.lower() not in ('.step','.stp'):raise ValueError('model_file must be STEP')
    if hashlib.sha256(path.read_bytes()).hexdigest()!=request['model_sha256']:
        raise ValueError('Model SHA256 does not match request')
    scale=request.get('model_scale',1)
    if not math.isfinite(scale) or scale<=0:raise ValueError('model_scale must be positive')
    solids=import_step(path).solids()
    if len(solids)!=1:raise ValueError('Initial retention planner requires one target solid')
    model=solids[0].scale(scale,about=(0,0,0))
    if not model.is_valid:raise ValueError('Invalid target solid')
    return model,path


def checked_bounds(bounds):
    low,high=np.array(bounds['min'],dtype=float),np.array(bounds['max'],dtype=float)
    if low.shape!=(3,) or high.shape!=(3,) or not np.isfinite([*low,*high]).all() or np.any(high<=low):
        raise ValueError('Bounds require finite min/max XYZ and positive extents')
    return low,high


def box_shape(bounds):
    from build123d import Box,Pos
    low,high=checked_bounds(bounds)
    return Pos(*((low+high)/2))*Box(*(high-low))


def shape_bounds(shape):
    bounds=shape.bounding_box()
    return {'min':list(bounds.min),'max':list(bounds.max)}


def common(a,b):
    from build123d import Compound
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCP.collections import List_TopoDS_Shape as ShapeList
    args,tools=ShapeList(),ShapeList();args.Append(a.wrapped);tools.Append(b.wrapped)
    op=BRepAlgoAPI_Common();op.SetArguments(args);op.SetTools(tools);op.SetNonDestructive(True);op.SetFuzzyValue(1e-5);op.Build()
    if not op.IsDone():raise ValueError('CAD intersection failed')
    return Compound(op.Shape())


def overlap_bounds(a,b,padding=0):
    return all(min(a['max'][i],b['max'][i]+padding)-max(a['min'][i],b['min'][i]-padding)>1e-6 for i in range(3))


def write_json(path,value):
    path.write_text(json.dumps(value,indent=2,ensure_ascii=False),encoding='utf-8')


def preview_grid(grid,frame,path,before=None):
    """Orthographic machined-face view; no browser or native simulation."""
    from PIL import Image,ImageDraw
    images=[]
    for stock,label in ([(before,'Before'),(grid.material,'After')] if before is not None else [(grid.material,'Nominal stock')]):
        rotation=frame['rotation'];axes=[int(np.argmax(abs(rotation[i]))) for i in range(3)]
        volume=stock.transpose(axes)
        for axis in range(3):
            if rotation[axis,axes[axis]]<0:volume=np.flip(volume,axis)
        index=np.arange(1,volume.shape[2]+1)
        height=(volume*index[None,None,:]).max(axis=2)*grid.spacing[axes[2]]
        visible=height>0
        dy=np.gradient(height.T,axis=0) if height.shape[1]>1 else np.zeros_like(height.T)
        dx=np.gradient(height.T,axis=1) if height.shape[0]>1 else np.zeros_like(height.T)
        light=np.clip((1-.3*dx+.5*dy)/np.sqrt(1+dx*dx+dy*dy),.25,1)
        rgb=np.stack([light*.77,light*.6,light*.33],axis=2)
        rgb[~visible.T]=[.91,.93,.94]
        image=Image.fromarray(np.uint8(rgb[::-1]*255)).convert('RGB')
        image.thumbnail((600,600));canvas=Image.new('RGB',(image.width,image.height+28),'white')
        canvas.paste(image,(0,28));ImageDraw.Draw(canvas).text((8,6),label,fill='black');images.append(canvas)
    combined=Image.new('RGB',(sum(i.width for i in images),max(i.height for i in images)), 'white')
    offset=0
    for image in images:combined.paste(image,(offset,0));offset+=image.width
    combined.save(path)
