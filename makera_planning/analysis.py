"""Preview potential material removal before native toolpaths are selected."""
import math
from pathlib import Path
import numpy as np
from .access import StockGrid,cardinal_frame,write_stl
from .geometry import load_model,checked_bounds,box_shape,preview_grid,write_json

DIRECTIONS={
    '+z':[[1,0,0],[0,1,0],[0,0,1]], '-z':[[-1,0,0],[0,1,0],[0,0,-1]],
    '+x':[[0,0,-1],[0,1,0],[1,0,0]], '-x':[[0,0,1],[0,1,0],[-1,0,0]],
    '+y':[[1,0,0],[0,0,-1],[0,1,0]], '-y':[[1,0,0],[0,0,1],[0,-1,0]]}


def analyze_setup(request,output_directory,base=None):
    base=Path(base or '.').resolve();output=Path(output_directory).resolve()
    model,_=load_model(request,base)
    low,high=checked_bounds(request['stock_bounds_mm'])
    bounds=model.bounding_box()
    if np.any(np.array(list(bounds.min))<low-1e-5) or np.any(np.array(list(bounds.max))>high+1e-5):
        raise ValueError('Target does not fit the requested physical blank')
    grid=StockGrid(low,high,request['pitch_mm'])
    if request.get('incoming_state_file'):load_incoming(grid,base/request['incoming_state_file'])
    frame,top=setup_frame(request,low,high)
    cutter=request['cutter'];reach=cutter['flute_length_mm']
    if not math.isfinite(reach) or reach<=0:raise ValueError('Known positive flute length is required')
    requested=request.get('end_depth_mm',float(high[frame['axis']]-low[frame['axis']]))
    end=min(requested,reach)
    if end<=request.get('start_depth_mm',0):raise ValueError('No supported depth interval')
    output.mkdir(parents=True,exist_ok=False)
    reference=reference_mesh(request,model,base)
    key=('planning-reference',1,frame['axis'],frame['sign'])
    from .access import project_height
    height=project_height(*reference,grid,frame['axis'],frame['sign'])
    corners=np.array([[x,y,z] for x in [low[0],high[0]] for y in [low[1],high[1]] for z in [low[2],high[2]]])
    cam=corners@frame['rotation'].T+frame['offset']
    regions=request.get('regions_cam_xy',[{'kind':'rectangle','min':cam[:,:2].min(axis=0).tolist(),'max':cam[:,:2].max(axis=0).tolist()}])
    op={'kind':'surface','reference_step_file':'planning-reference','regions':regions,
        'start_depth_mm':request.get('start_depth_mm',0),'end_depth_mm':end,'cutter':cutter,'allowance_mm':request.get('allowance_mm',0)}
    before=grid.material.copy();removed=grid.apply(op,frame,top,base,{key:height})
    connectivity=stock_components(grid)
    write_stl(grid.mesh(),output/'remaining.stl')
    np.savez_compressed(output/'remaining.npz',bits=np.packbits(grid.material),shape=grid.shape,low=grid.low,spacing=grid.spacing)
    preview_grid(grid,frame,output/'preview.png',before)
    report={'version':'0.1.0','units':'mm','coordinate_frame':'scaled_source','model_sha256':request['model_sha256'],
        'direction':request.get('direction'),'pitch_mm':grid.spacing.tolist(),'candidate_removed_mm3':removed*grid.cell_volume,
        'remaining_stock_mm3':int(grid.material.sum())*grid.cell_volume,'requested_depth_mm':requested,'bounded_depth_mm':end,
        'depth_limited_by_flute':end<requested,'fixture_boxes_supplied':len(request.get('fixture_boxes',[])),
        'connectivity':connectivity,
        'part_to_cam_column_major':np.vstack([np.column_stack([frame['rotation'],frame['offset']]),[0,0,0,1]]).T.ravel().tolist(),
        'artifacts':{'stock_mesh':str(output/'remaining.stl'),'stock_state':str(output/'remaining.npz'),'preview':str(output/'preview.png')},
        'limits':['Potential removal from a bounded raster intent, not generated toolpaths or a time estimate.',
                  'Remaining stock includes final part, protected material and directionally blocked material.',
                  'Flute depth is bounded; shank/holder collision and fixture strength are not certified.']}
    write_json(output/'analysis.json',report)
    return report


def load_incoming(grid,path):
    data=np.load(path,allow_pickle=False)
    if tuple(data['shape'])!=grid.shape or not np.allclose(data['low'],grid.low) or not np.allclose(data['spacing'],grid.spacing):
        raise ValueError('Incoming stock uses a different blank, scale or grid')
    grid.material=np.unpackbits(data['bits'])[:math.prod(grid.shape)].reshape(grid.shape).astype(bool)


def setup_frame(request,low,high):
    if request.get('part_to_cam_column_major'):
        matrix=np.array(request['part_to_cam_column_major'],dtype=float).reshape(4,4).T
    else:
        rotation=np.array(DIRECTIONS[request['direction']]);offset=-rotation@((low+high)/2)
        matrix=np.vstack([np.column_stack([rotation,offset]),[0,0,0,1]])
    frame=cardinal_frame(matrix)
    top=max((frame['sign']*low[frame['axis']],frame['sign']*high[frame['axis']]))+frame['offset'][2]
    return frame,float(top)


def reference_mesh(request,model,base):
    from build123d import Compound,import_step
    shapes=[model]
    for key in ['protected_boxes','fixture_boxes']:
        shapes.extend(box_shape(bounds) for bounds in request.get(key,[]))
    for name in request.get('protected_step_files',[]):
        shape=import_step(base/name)
        if not shape.solids() or not shape.is_valid:raise ValueError('Invalid protected STEP material')
        shapes.extend(shape.solids())
    vertices,triangles=Compound(children=shapes).tessellate(.04)
    return np.array([list(v) for v in vertices]),np.array(triangles)


def stock_components(grid):
    """Report six-neighbour connectivity; never silently remove loose material."""
    from scipy import ndimage
    labels,count=ndimage.label(grid.material)
    sizes=np.bincount(labels.ravel());sizes[0]=0
    boxes=ndimage.find_objects(labels)
    largest=np.argsort(sizes[1:])[::-1][:20]+1
    components=[]
    for label in largest:
        slices=boxes[label-1]
        components.append({'volume_mm3':int(sizes[label])*grid.cell_volume,
            'bounds_mm':{'min':(grid.low+np.array([s.start for s in slices])*grid.spacing).tolist(),
                         'max':(grid.low+np.array([s.stop for s in slices])*grid.spacing).tolist()}})
    return {'connected_components':int(count),'requires_review':count!=1,'largest_components':components,
        'scope':'Grid connectivity only. Locate loose waste versus lost retention; coarse pitch can miss thin connections. No component was discarded.'}
