"""Read captured native dexel columns; derive display meshes without predicting cuts."""
import gzip
import hashlib
import json
import math
from pathlib import Path
import numpy as np
from .access import StockGrid, surface_mesh

STUDIO_SHA256='976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae'
DEXEL_SHA256='45c0a5f13e6fe26befd4c33e7780de6df0caf84845facd65389f7f3551693bfb'
MAX_NATIVE_STOCK_BYTES=4*1024*1024*1024
COLUMN_DTYPE=np.dtype({'names':['count','segments'],'formats':['<i4',('<f4',(20,2))],'itemsize':164})


INDEPENDENT_STAGES='independent_stage_intersection'


def attach_native_stock(plan,stages,base,check_rigid):
    spec=plan['native_stock']
    rows=spec['results']
    if [r['after_step'] for r in rows]!=[s['id'] for s in plan['steps']]:
        raise ValueError('Native stock results must match every physical setup in order')
    independent=independent_stage_results(plan,base) if spec.get('combination')==INDEPENDENT_STAGES else None
    current='native-initial'
    prior=None
    audit=[]
    verified={}
    for index,(step,row) in enumerate(zip(plan['steps'],rows)):
        if independent:
            record,columns,checkpoints=independent['stages'][index]
        else:
            record,columns,checkpoints=read_snapshot_chain(base,row,step,prior,plan['source_sha256'])
        snapshot_file=checkpoints[-1]['snapshot_file']
        bounds=record.get('engine_bounds_mm',spec.get('engine_bounds_mm'))
        transform=record.get('engine_to_source_column_major',spec.get('engine_to_source_column_major'))
        check_rigid(transform)
        grid=StockGrid(bounds['min'],bounds['max'],spec.get('display_pitch_mm',0.2))
        if prior is None and independent:
            blank=physical_blank_points(independent['blank'],grid_source_points(grid,transform)).reshape(grid.shape)
            stages['states'][current]={**transform_mesh(surface_mesh(blank,grid.low,grid.spacing),transform),
                'classification':'native_simulation_stock','scope':'Physical blank of the named blank stage, before simulated cuts'}
        elif prior is None:
            stages['states'][current]={**transform_mesh(grid.mesh(),transform),
                'classification':'native_simulation_stock','scope':'Initial rectangular stock bounds, before simulated cuts'}
        meta=record['meta']
        if not np.allclose(meta['xy_bounds'],[bounds['min'][0],bounds['min'][1],bounds['max'][0],bounds['max'][1]],atol=1e-5,rtol=0):
            raise ValueError('Native snapshot and declared engine XY bounds differ')
        material=sample_columns(columns,meta,grid)
        if independent:
            material&=independent_prefix_mask(independent,index,grid,transform)
        if not material.any():
            raise ValueError('Native result has no remaining displayable stock')
        mesh=transform_mesh(surface_mesh(material,grid.low,grid.spacing),transform)
        name='native-after-'+step['id']
        scope='Exported completed native simulation stock; display surface resampled at '+str(spec.get('display_pitch_mm',0.2))+' mm'
        if independent:
            scope+='; independent stage results intersected with earlier stages and the physical blank'
        stages['states'][name]={**mesh,'classification':'native_simulation_stock',
            'previous_state':current,'operation_ids':step['operation_ids'],'scope':scope,
            'native_source':{'snapshot_file':snapshot_file,'columns_sha256':record['sha256'],
                'columns_file':str(Path(snapshot_file).parent/record['columns_file']),
                'reload_adjustment':(record.get('seed') or {}).get('reload_adjustment'),
                'seed_sha256':(record.get('seed') or {}).get('source_sha256'),'native_pitch_mm':meta['pitch_mm'],
                'checkpoints':checkpoints}}
        step.update(stock=name,placement_only=False,expected_scope=scope,
            expected_limitations=['Native stock evidence, not a physical machining or fixture certificate. Display meshing is sampled; saved native intervals are unchanged.'])
        audit.append({'setup':step['id'],'native_columns':int(columns.size),'volume_mm3':column_volume(columns,meta['pitch_mm']),
            'reload_adjustment':(record.get('seed') or {}).get('reload_adjustment'),
            'columns_sha256':record['sha256'],'seed_sha256':(record.get('seed') or {}).get('source_sha256'),
            'checkpoints':checkpoints})
        verified[step['id']]={'operation_ids':step['operation_ids'],'snapshot_path':(base/snapshot_file).resolve(),
            'completion':record['completion'],'checkpoint_count':len(checkpoints)}
        current=name;prior=record
    stages.update(representation='native_simulation_stock',native_stock_audit=audit,
        **({'stage_combination':{'kind':INDEPENDENT_STAGES,'blank_stage':spec['blank_stage']}} if independent else {}))
    return verified


def independent_stage_results(plan,base):
    """Unseeded per-stage results for mixed rotary/3-axis processes, plus the physical blank stage.

    Removal is subtractive: when every preview blank encloses the physical blank,
    the stock after a stage is the physical blank intersected with every result so far.
    """
    spec=plan['native_stock'];ids=[s['id'] for s in plan['steps']]
    if len(ids)<2 or spec.get('blank_stage') not in ids:
        raise ValueError('Independent native stages need at least two setups and a named blank_stage')
    results=[]
    for step,row in zip(plan['steps'],spec['results']):
        record,columns,checkpoints=read_snapshot_chain(base,row,step,None,plan['source_sha256'])
        if record.get('seed'):
            raise ValueError('Independent native stages must each start from an unseeded preview blank')
        results.append((record,columns,checkpoints))
    blank=results[ids.index(spec['blank_stage'])][0]
    blank_low,blank_high=source_box(blank)
    for record,_,_ in results:
        low,high=source_box(record);slack=float(record['meta']['pitch_mm'])+1e-4
        if np.any(low>blank_low+slack) or np.any(high<blank_high-slack):
            raise ValueError('Every independent stage preview blank must enclose the physical blank')
    return {'stages':results,'blank':blank,'blank_index':ids.index(spec['blank_stage'])}


def independent_prefix_mask(independent,index,grid,transform):
    points=grid_source_points(grid,transform)
    mask=np.ones(len(points),dtype=bool)
    for record,columns,_ in independent['stages'][:index]:
        mask&=sample_native_points(columns,record,points)
    if independent['blank_index']>index:
        mask&=physical_blank_points(independent['blank'],points)
    return mask.reshape(grid.shape)


def grid_source_points(grid,transform):
    points=np.stack(np.meshgrid(*grid.centres,indexing='ij'),axis=-1).reshape(-1,3)
    matrix=np.array(transform,dtype=float).reshape(4,4).T
    return points@matrix[:3,:3].T+matrix[:3,3]


def engine_points(record,source_points):
    matrix=np.linalg.inv(np.array(record['engine_to_source_column_major'],dtype=float).reshape(4,4).T)
    return np.asarray(source_points)@matrix[:3,:3].T+matrix[:3,3]


def sample_native_points(columns,record,source_points):
    """Native material at source-frame points, using the nearest column and native Z intervals."""
    local=engine_points(record,source_points)
    meta=record['meta'];pitch=float(meta['pitch_mm']);x0,y0=meta['xy_bounds'][:2]
    ny,nx=columns.shape
    ix=np.floor((local[:,0]-x0)/pitch).astype(np.int64);iy=np.floor((local[:,1]-y0)/pitch).astype(np.int64)
    inside=(ix>=0)&(ix<nx)&(iy>=0)&(iy<ny)
    column=columns[iy[inside],ix[inside]];z=local[inside,2]
    found=np.zeros(len(z),dtype=bool)
    for k in range(int(column['count'].max(initial=0))):
        pair=column['segments'][:,k]
        found|=(column['count']>k)&(z>=pair[:,0])&(z<pair[:,1])
    result=np.zeros(len(local),dtype=bool);result[inside]=found
    return result


def physical_blank_points(record,source_points):
    """Initial blank of a stage: its rotary cylinder when recorded, otherwise its engine box."""
    local=engine_points(record,source_points);bounds=record['engine_bounds_mm']
    inside=np.all((local>=np.array(bounds['min']))&(local<=np.array(bounds['max'])),axis=1)
    rotary=record.get('rotary_stock')
    if rotary:
        if rotary.get('axis')!='engine_x':
            raise ValueError('Unsupported rotary stock axis')
        cy,cz=rotary['axis_engine_yz_mm']
        inside&=(local[:,1]-cy)**2+(local[:,2]-cz)**2<=(rotary['diameter_mm']/2)**2
    return inside


def source_box(record):
    bounds=record['engine_bounds_mm']
    corners=np.array([[x,y,z] for x in (bounds['min'][0],bounds['max'][0]) for y in (bounds['min'][1],bounds['max'][1])
        for z in (bounds['min'][2],bounds['max'][2])],dtype=float)
    matrix=np.array(record['engine_to_source_column_major'],dtype=float).reshape(4,4).T
    points=corners@matrix[:3,:3].T+matrix[:3,3]
    return points.min(axis=0),points.max(axis=0)


def read_snapshot_chain(base,row,step,prior,source_sha256):
    files=snapshot_files(row)
    expected=step['operation_ids']
    if not expected or len(set(expected))!=len(expected):
        raise ValueError('Native setup operation IDs must be nonempty and distinct')
    completed=[];audit=[];frame=None
    for name in files:
        record,columns=read_snapshot(base/name)
        if record.get('source_sha256')!=source_sha256:
            raise ValueError('Native stock source STEP hash differs from the guide target')
        actual=record['completion']['path_ids']
        if not actual or actual!=expected[len(completed):len(completed)+len(actual)]:
            raise ValueError('Native checkpoints must cover the exact ordered setup operations without gaps or repeats')
        validate_snapshot_step(record,{'operation_ids':actual},prior)
        current_frame={key:record.get(key) for key in ('source_to_world_column_major','engine_to_source_column_major','engine_bounds_mm','meta')}
        current_frame['meta']={k:v for k,v in record['meta'].items() if k not in ('progress','version')}
        if frame is not None and current_frame!=frame:
            raise ValueError('Native checkpoint frame or grid changed within one setup')
        frame=current_frame
        audit.append({'snapshot_file':name,'manifest_sha256':hashlib.sha256((base/name).read_bytes()).hexdigest(),
            'columns_sha256':record['sha256'],'simulated_path_ids':actual,
            'seed_sha256':(record.get('seed') or {}).get('source_sha256'),
            'reload_adjustment':(record.get('seed') or {}).get('reload_adjustment')})
        completed.extend(actual);prior=record
    if completed!=expected:
        raise ValueError('Native checkpoints do not complete the setup operation sequence')
    return record,columns,audit


def snapshot_files(row):
    if ('snapshot_file' in row)==('snapshot_files' in row):
        raise ValueError('Specify either snapshot_file or ordered snapshot_files for each native result')
    files=row.get('snapshot_files',[row.get('snapshot_file')])
    if not isinstance(files,list) or not 1<=len(files)<=100 or any(not isinstance(p,str) or not p for p in files) or len(set(files))!=len(files):
        raise ValueError('Native snapshot_files must contain 1–100 distinct file paths')
    return files


def read_snapshot(path):
    record=json.loads(path.read_text(encoding='utf-8'))
    if record.get('studio_sha256')!=STUDIO_SHA256 or record.get('dexel_sha256')!=DEXEL_SHA256:
        raise ValueError('Native snapshot build identity is missing or unsupported')
    meta=record['meta'];nx,ny=meta['nx'],meta['ny']
    if any(type(n) is not int or n<1 for n in (nx,ny)) or nx*ny*164>MAX_NATIVE_STOCK_BYTES:
        raise ValueError('Native snapshot dimensions exceed the supported bound')
    if not math.isfinite(meta['pitch_mm']) or meta['pitch_mm']<=0:
        raise ValueError('Native snapshot pitch must be positive')
    xy=np.array(meta['xy_bounds'],dtype=float)
    if xy.shape!=(4,) or not np.isfinite(xy).all() or not np.allclose(xy[2:]-xy[:2],np.array([nx,ny])*meta['pitch_mm'],atol=1e-4,rtol=0):
        raise ValueError('Native XY bounds must match column counts and pitch')
    length=nx*ny*164
    if meta['column_stride']!=164 or meta['max_intervals']!=20 or meta['byte_length']!=length:
        raise ValueError('Unsupported native column layout')
    with gzip.open(path.parent/record['columns_file'],'rb') as stream:
        data=stream.read(length+1)
    if len(data)!=length or hashlib.sha256(data).hexdigest()!=record['sha256']:
        raise ValueError('Native snapshot payload length/hash mismatch')
    columns=np.frombuffer(data,COLUMN_DTYPE).reshape(ny,nx)
    count=columns['count'];segments=columns['segments']
    bounds=record.get('engine_bounds_mm')
    if bounds:
        low=np.array(bounds['min'],dtype=float);high=np.array(bounds['max'],dtype=float)
        if low.shape!=(3,) or high.shape!=(3,) or not np.isfinite([low,high]).all() or np.any(high<=low) or abs(low[2])>1e-5:
            raise ValueError('Native engine bounds must be finite with positive extents and zero Z base')
        if not np.allclose([low[0],low[1],high[0],high[1]],xy,atol=1e-5,rtol=0):raise ValueError('Native engine bounds differ from column layout')
    if np.any((count<0)|(count>20)):
        raise ValueError('Native column interval count is invalid')
    for k in range(int(count.max())):
        active=count>k;pair=segments[:,:,k,:][active]
        if not np.isfinite(pair).all() or np.any(pair[:,1]<pair[:,0]):
            raise ValueError('Native material intervals must be finite and ordered')
        if bounds and (np.any(pair[:,0]<low[2]-1e-5) or np.any(pair[:,1]>high[2]+1e-5)):
            raise ValueError('Native material extends outside the engine Z bounds')
        if k and np.any(segments[:,:,k,0][active]<segments[:,:,k-1,1][active]):
            raise ValueError('Native column intervals overlap or are unsorted')
    return record,columns


def validate_snapshot_step(record,step,prior):
    validate_snapshot_endpoint(record,step['operation_ids'])
    seed=record.get('seed') or {}
    if prior and (seed.get('applied')!=1 or seed.get('readback_sha256')!=seed.get('prepared_sha256',prior['sha256']) or seed.get('source_sha256')!=prior['sha256'] or seed.get('error')):
        raise ValueError('Cumulative native stock requires verified loading of the preceding snapshot')
    if not prior and seed:
        raise ValueError('First native result must identify an unseeded initial blank')


def validate_snapshot_endpoint(record,expected):
    state=record['completion']
    engine=state.get('engine',{});playback=state.get('playback',{})
    observed=state.get('completion_evidence',{}).get('native_finished_observation',{})
    if not expected or state.get('path_ids')!=expected or observed.get('path_ids')!=expected or observed.get('finished') is not True:
        raise ValueError('Native stock requires matching operation IDs and witnessed completion')
    if engine.get('pending_load') is not False or engine.get('pending_seek') is not False or playback.get('maximum',0)<=0 or playback.get('value')!=playback.get('maximum'):
        raise ValueError('Native stock snapshot is not a settled completed endpoint')


def sample_columns(columns,meta,grid):
    lo=meta['xy_bounds'][:2];pitch=meta['pitch_mm']
    ix=np.floor((grid.centres[0]-lo[0])/pitch).astype(int)
    iy=np.floor((grid.centres[1]-lo[1])/pitch).astype(int)
    if ix.min()<0 or iy.min()<0 or ix.max()>=meta['nx'] or iy.max()>=meta['ny']:
        raise ValueError('Display samples lie outside the native XY grid')
    selected=columns[np.ix_(iy,ix)].T
    material=np.zeros(grid.shape,dtype=bool);z=grid.centres[2][None,None,:]
    for k in range(int(selected['count'].max())):
        pair=selected['segments'][:,:,k,:]
        active=selected['count']>k
        if np.any(pair[:,:,0][active]<grid.low[2]-1e-5) or np.any(pair[:,:,1][active]>grid.low[2]+grid.spacing[2]*grid.shape[2]+1e-5):
            raise ValueError('Native intervals extend outside the declared Z bounds')
        material|=(selected['count'][:,:,None]>k)&(z>=pair[:,:,0,None])&(z<pair[:,:,1,None])
    return material


def column_volume(columns,pitch):
    total=0.0
    for k in range(int(columns['count'].max())):
        pair=columns['segments'][:,:,k,:]
        total+=np.where(columns['count']>k,pair[:,:,1]-pair[:,:,0],0).sum(dtype=np.float64)
    return float(total*pitch*pitch)


def transform_mesh(mesh,matrix):
    rotation=np.array(matrix).reshape(4,4).T
    positions=np.array(mesh['positions'])
    return {**mesh,'positions':(positions@rotation[:3,:3].T+rotation[:3,3]).tolist(),
        'representation':'native_dexel_display_mesh'}


def prepare_native_reload(record,columns,target):
    """Reorient captured material only; this does not predict cutter accessibility."""
    pitch=record['meta']['pitch_mm']
    old_to_source=np.array(record['engine_to_source_column_major']).reshape(4,4).T
    source_to_new=np.array(target['source_to_engine_column_major']).reshape(4,4).T
    transform=source_to_new@old_to_source
    rotation=np.rint(transform[:3,:3]).astype(int)
    if not np.allclose(transform[:3,:3],rotation,atol=1e-5,rtol=0) or not np.array_equal(rotation@rotation.T,np.eye(3)) or round(np.linalg.det(rotation))!=1:
        raise ValueError('Native stock reload supports rigid cardinal reorientation only')
    old_bounds=record['engine_bounds_mm'];old_low=np.array(old_bounds['min']);old_high=np.array(old_bounds['max'])
    dimensions=np.array([target['stock_mm'][k] for k in ('length','width','height')])
    if not np.isfinite(dimensions).all() or np.any(dimensions<=0):raise ValueError('Invalid target stock dimensions')
    corners=np.array([[x,y,z] for x in [old_low[0],old_high[0]] for y in [old_low[1],old_high[1]] for z in [old_low[2],old_high[2]]])
    moved=corners@rotation.T+transform[:3,3]
    if not np.allclose(moved.min(axis=0),0,atol=1e-4,rtol=0) or not np.allclose(moved.max(axis=0),dimensions,atol=1e-4,rtol=0):
        raise ValueError('Reload requires the same physical blank in the new pose; transformed bounds differ')
    shape=np.ceil(dimensions/pitch).astype(int)
    adjustment=None
    if abs(rotation[2,2])==1:
        result=transform_parallel_columns(columns,record['meta'],rotation,transform[:3,3],shape,pitch)
        sampling='Exact native intervals; column reindexing and optional Z reversal only'
    else:
        grid=StockGrid(old_low,old_high,pitch)
        if tuple(grid.shape[:2])!=(record['meta']['nx'],record['meta']['ny']):raise ValueError('Source grid geometry differs from native columns')
        material=conservative_native_cells(columns,grid)
        order=np.argmax(abs(rotation),axis=1).tolist()
        material=material.transpose(order)
        for axis in range(3):
            if rotation[axis,order[axis]]<0:material=np.flip(material,axis=axis)
        if tuple(material.shape)!=tuple(shape):raise ValueError('Rotated grid does not match target stock sampling')
        adjustment=fit_native_interval_limit(material,dimensions,target.get('max_reorientation_gap_mm'))
        result=encode_native_columns(material,dimensions)
        sampling='Cardinal axis change; native material conservatively resampled at '+str(pitch)+' mm'
        if adjustment['filled_cells']:
            sampling+='; filled '+str(adjustment['added_volume_mm3'])+' mm3 of small air gaps to fit the native interval limit'
    meta={'nx':int(shape[0]),'ny':int(shape[1]),'pitch_mm':pitch,'xy_bounds':[0,0,float(dimensions[0]),float(dimensions[1])],
        'column_stride':164,'max_intervals':20,'byte_length':int(shape[0]*shape[1]*164)}
    if adjustment:meta['reload_adjustment']=adjustment
    return result,meta,sampling


def transform_parallel_columns(columns,meta,rotation,translation,shape,pitch):
    if np.array_equal(rotation,np.eye(3)) and np.allclose(translation,0,atol=1e-5,rtol=0):
        return columns.copy()
    x,y=np.meshgrid((np.arange(shape[0])+.5)*pitch,(np.arange(shape[1])+.5)*pitch,indexing='xy')
    inv=rotation.T;offset=-inv@translation
    sx=inv[0,0]*x+inv[0,1]*y+offset[0];sy=inv[1,0]*x+inv[1,1]*y+offset[1]
    ix=np.floor((sx-meta['xy_bounds'][0])/pitch).astype(int);iy=np.floor((sy-meta['xy_bounds'][1])/pitch).astype(int)
    if ix.min()<0 or iy.min()<0 or ix.max()>=meta['nx'] or iy.max()>=meta['ny']:raise ValueError('Reindexed native columns lie outside source stock')
    source=columns[iy,ix];result=np.zeros(source.shape,dtype=COLUMN_DTYPE);result['count']=source['count']
    for k in range(int(source['count'].max())):
        active=source['count']>k
        index=np.where(active,source['count']-1-k,0) if rotation[2,2]<0 else np.full(source.shape,k)
        pair=np.take_along_axis(source['segments'],index[:,:,None,None],axis=2)[:,:,0,:]
        pair=pair*rotation[2,2]+translation[2]
        if rotation[2,2]<0:pair=pair[:,:,::-1]
        result['segments'][:,:,k,:][active]=pair[active]
    return result


def conservative_native_cells(columns,grid):
    material=np.zeros(grid.shape,dtype=bool);selected=columns.T
    low=(grid.centres[2]-grid.spacing[2]/2)[None,None,:]
    high=(grid.centres[2]+grid.spacing[2]/2)[None,None,:]
    for k in range(int(selected['count'].max())):
        pair=selected['segments'][:,:,k,:]
        material|=(selected['count'][:,:,None]>k)&(high>pair[:,:,0,None]+1e-6)&(low<pair[:,:,1,None]-1e-6)
    return material


def encode_native_columns(material,dimensions):
    nx,ny,nz=material.shape
    flat=material.transpose(1,0,2).reshape(nx*ny,nz)
    change=np.diff(flat.astype(np.int8),axis=1,prepend=np.int8(0),append=np.int8(0))
    rows,starts=np.nonzero(change==1);end_rows,ends=np.nonzero(change==-1)
    if not np.array_equal(rows,end_rows):raise ValueError('Unbalanced material intervals')
    counts=np.bincount(rows,minlength=nx*ny)
    if counts.max()>20:raise ValueError('Reoriented stock exceeds the native twenty-interval limit')
    result=np.zeros(nx*ny,dtype=COLUMN_DTYPE);result['count']=counts
    slots=np.arange(len(rows))-np.repeat(np.cumsum(counts)-counts,counts)
    result['segments'][rows,slots,0]=starts*(dimensions[2]/nz)
    result['segments'][rows,slots,1]=ends*(dimensions[2]/nz)
    return result.reshape(ny,nx)


def fit_native_interval_limit(material,dimensions,max_gap_mm=None):
    """Only add stock: bound gap filling when a column exceeds 20 native bands."""
    nx,ny,nz=material.shape
    spacing=dimensions[2]/nz
    max_gap_mm=2*spacing if max_gap_mm is None else max_gap_mm
    if not math.isfinite(max_gap_mm) or max_gap_mm<0:raise ValueError('Air-gap bound must be finite and nonnegative')
    counts=np.count_nonzero(np.diff(material.astype(np.int8),axis=2,prepend=np.int8(0))==1,axis=2)
    edits=[];largest=0
    for x,y in np.argwhere(counts>20):
        change=np.diff(material[x,y].astype(np.int8),prepend=np.int8(0),append=np.int8(0))
        starts=np.flatnonzero(change==1);ends=np.flatnonzero(change==-1)
        gaps=starts[1:]-ends[:-1]
        chosen=np.argsort(gaps,kind='stable')[:int(counts[x,y])-20]
        required=float(gaps[chosen].max()*spacing)
        if required>max_gap_mm+1e-6:
            raise ValueError(f'Reoriented stock exceeds twenty native intervals; required air gap {required:g} mm exceeds allowed {max_gap_mm:g} mm. No stock loaded; review conversion tolerance before increasing max_reorientation_gap_mm')
        for i in chosen:edits.append((int(x),int(y),int(ends[i]),int(starts[i+1])))
        largest=max(largest,int(gaps[chosen].max()))
    filled=sum(end-start for _,_,start,end in edits)
    for x,y,start,end in edits:material[x,y,start:end]=True
    return {'columns_adjusted':int(np.count_nonzero(counts>20)),'filled_cells':filled,
        'max_gap_cells':largest,'max_gap_mm':float(largest*dimensions[2]/nz),
        'added_volume_mm3':round(float(filled*np.prod(dimensions/np.array(material.shape))),9),
        'allowed_gap_mm':float(max_gap_mm),
        'method':'Conservative filling of smallest air gaps within the declared bound; no solid material removed'}
