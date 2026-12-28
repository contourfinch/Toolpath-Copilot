"""Read completed native material for local diagnostics; never predict machining."""
import hashlib
import json
import math
from pathlib import Path
import numpy as np
import shapely
from scipy.ndimage import label

from .inspection_geometry import (MAX_JOB_SAMPLES,MAX_MAP_CELLS,MAX_VOLUME_CELLS,box_mask,checked_box,consume_budget,
    frame_json,frame_points,grid_axes,plane_frame,plane_grid,positive,select_planar_faces)
from .native_stock import engine_points,read_snapshot,sample_native_points,validate_snapshot_endpoint
from .stock_accuracy import validate_captured_frame
from .stock_voxelization import Lattice,load_step_meshes,voxelize_solids

LIMITATIONS=[
    'Completed simulated material only; no physical tolerance, cutter-access or workholding-strength certificate.',
    'Nearest native XY column and recorded Z intervals are sampled in the source STEP frame. Finer inspection spacing does not improve native resolution.',
    'Results apply only to the stated faces, search window or corridor, not the entire part. Native stock may include recorded seed-transfer approximations.',
    'One exported snapshot is inspected. Independent rotary/3-axis stages are not combined, and the full preceding setup chain is not independently verified here.'
]


def inspect_stock(kind,request):
    dispatch={'planar':inspect_faces,'connection':inspect_connections,'sections':inspect_sections,'passages':inspect_passages}
    if kind not in dispatch:raise ValueError('Unknown stock inspection kind')
    context=load_context(request)
    queries=request[{'planar':'faces','connection':'connections','sections':'sections','passages':'passages'}[kind]]
    if not isinstance(queries,list) or not 1<=len(queries)<=8:raise ValueError('Supply one to eight inspection queries')
    output=Path(request['output_directory'])
    if not output.is_absolute() or not output.is_dir() or any(p.name!='request.tmp.json' for p in output.iterdir()):
        raise ValueError('Use an empty reserved output directory without prior inspection artifacts')
    reports=dispatch[kind](context,queries,output,request)
    if kind=='planar':
        pitches={q['pitch_mm'] for q in reports}
        context['provenance']['inspection_pitch_mm']=next(iter(pitches)) if len(pitches)==1 else None
    verify_unchanged(context)
    report={'schema_version':1,'kind':kind,'units':'mm','coordinate_frame':'immutable source STEP',
        'provenance':context['provenance'],'queries':reports,'limitations':LIMITATIONS}
    if context['provenance'].get('adaptive_planar_sampling'):
        report['limitations']=[*LIMITATIONS,'One or more overview maps use coarser sampling. Check each pitch_mm and inspect smaller windows for fine details.']
    with (output/'report.json').open('x',encoding='utf-8') as stream:
        json.dump(report,stream,indent=2,allow_nan=False);stream.write('\n')
    return report


def load_context(request):
    snapshot,source=(Path(request[k]) for k in ('snapshot_path','source_step_path'))
    if not snapshot.is_absolute() or not source.is_absolute():raise ValueError('Snapshot and source STEP paths must be absolute')
    source_hash=file_hash(source);snapshot_hash=file_hash(snapshot)
    record=json.loads(snapshot.read_text(encoding='utf-8-sig'))
    if record.get('source_sha256')!=source_hash:raise ValueError('Snapshot and source STEP identity differ')
    validate_snapshot_endpoint(record,record.get('completion',{}).get('path_ids'))
    validate_captured_frame(record,source_hash)
    filename=record['columns_file']
    if not isinstance(filename,str) or not filename or '/' in filename or '\\' in filename:
        raise ValueError('Native column companion must stay beside its snapshot')
    companion=snapshot.parent/filename
    if companion.resolve().parent!=snapshot.resolve().parent:raise ValueError('Native column companion must stay beside its snapshot')
    seed=record.get('seed')
    if seed and (seed.get('applied')!=1 or seed.get('error') or not seed.get('prepared_sha256')
                 or seed.get('prepared_sha256')!=seed.get('readback_sha256') or seed.get('source_frame_sha256')!=source_hash):
        raise ValueError('Snapshot seed application/readback is unverified')
    record,columns=read_snapshot(snapshot)
    pitch=positive(request.get('pitch_mm',record['meta']['pitch_mm']),'pitch_mm')
    return {'record':record,'columns':columns,'source':source,'snapshot':snapshot,'pitch':pitch,'budget':{'samples':0},
        'stamps':[(source,source_hash),(snapshot,snapshot_hash),(companion,file_hash(companion))],
        'provenance':{'snapshot_file':str(snapshot),'snapshot_sha256':snapshot_hash,
            'columns_sha256':record['sha256'],'source_step_file':str(source),'source_step_sha256':source_hash,
            'source_to_world_column_major':record['source_to_world_column_major'],
            'engine_to_source_column_major':record['engine_to_source_column_major'],
            'native_pitch_mm':record['meta']['pitch_mm'],'inspection_pitch_mm':pitch,
            'completed_path_ids':record['completion']['path_ids'],'seed':seed}}


def file_hash(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def verify_unchanged(context):
    for path,digest in context['stamps']:
        if file_hash(path)!=digest:raise ValueError('Inspection input changed while measuring: '+str(path))


def planar_pitch(bounds, pitch, ray_count, budget, explicit):
    """Use whole native-cell multiples for an oversized overview. Never change explicit spacing."""
    width,height=np.subtract(bounds[2:],bounds[:2])
    # For explicit pitch, apply the ray budget to actual masked samples in consume_budget.
    cap=MAX_MAP_CELLS if explicit else min(MAX_MAP_CELLS,budget//ray_count)
    if cap<1:
        raise ValueError('Inspection job exceeds the sampling budget. Split the requested faces into separate calls.')
    counts=lambda step: math.floor(width/step+1e-8)*math.floor(height/step+1e-8)
    if counts(pitch)<=cap:
        return pitch
    factor=max(2,math.ceil(math.sqrt(width*height/cap)/pitch))
    while counts(factor*pitch)>cap:
        factor+=1
    suggested=factor*pitch
    if explicit or suggested>min(width,height):
        hint=f' or use pitch_mm >= {math.ceil(suggested*1000)/1000:g}' if suggested<=min(width,height) else ''
        raise ValueError(f'Inspection grid exceeds the sample limit ({counts(pitch)} cells, budget {cap}). '
                         f'Restrict uv_bounds_mm{hint}.')
    return suggested


def inspect_faces(context,queries,output,request):
    from build123d import import_step
    model=import_step(context['source'])
    if not model.is_valid or not model.solids():raise ValueError('Source STEP must contain valid solid geometry')
    reports=[]
    for index,query in enumerate(queries,1):
        frame,mask,indices=select_planar_faces(model,query)
        offsets=ray_offsets(query,context['record']['meta']['pitch_mm'])
        available=MAX_JOB_SAMPLES-context['budget']['samples']
        budget=available if 'pitch_mm' in request else available//(len(queries)-index+1)
        pitch=planar_pitch(mask.bounds,context['pitch'],len(offsets),budget,'pitch_mm' in request)
        u,v=plane_grid(mask.bounds,pitch)
        uu,vv=np.meshgrid(u,v,indexing='ij')
        valid=shapely.contains_xy(mask,uu,vv)
        if not valid.any():raise ValueError('No face samples remain; reduce pitch or edge margin')
        nominal=frame_points(frame,u,v)[valid.ravel()]
        consume_budget(context['budget'],len(nominal)*len(offsets))
        hits,status,runs=measure_rays(context,nominal,frame[:3,2],offsets)
        stats=face_statistics(hits,status,runs,nominal,frame[:3,2],query.get('reporting_distance_mm',.1))
        field=np.full(valid.shape,np.nan);field[valid]=hits
        states=np.full(valid.shape,-1,dtype=np.int8);states[valid]=status
        run_field=np.zeros(valid.shape,dtype=np.int16);run_field[valid]=runs
        report={'label':query['label'],'query':query,'source_face_indices':indices,'frame':frame_json(frame),
            'pitch_mm':pitch,'ray_depth_step_mm':float(abs(offsets[1]-offsets[0])),
            'grid_shape_uv':[len(u),len(v)],'sampled_bounds_uv_mm':sampled_bounds([u,v],pitch),
            'search_offset_bounds_mm':[float(offsets[-1]),float(offsets[0])],
            'status_codes':{'0':'measured_first_hit','1':'material_at_outer_search_limit','2':'no_material_in_search_window','3':'nominal_point_outside_snapshot_blank'},
            'statistics':stats,'method':'First sampled material hit along the selected outward CAD normal; only coplanar CAD-face interiors are evaluated.',
            'limitations':['A deeper wall can supply a first hit; multiple material runs and censoring are reported, not silently accepted as the intended face.']}
        if pitch!=context['pitch']:
            report['limitations'].append(f'Overview sampled at {pitch:g} mm to fit the inspection budget. '
                'Use smaller uv_bounds_mm at native pitch to resolve local defects.')
            context['provenance']['adaptive_planar_sampling']=True
        artifacts(output,index,report,{'u_mm':u,'v_mm':v,'offset_mm':field,'status':states,'material_runs':run_field},'planar')
        reports.append(report)
    return reports


def ray_offsets(query,native_pitch):
    outward=positive(query.get('search_outward_mm',1),'search_outward_mm')
    inward=positive(query.get('search_inward_mm',1),'search_inward_mm')
    step=positive(query.get('depth_step_mm',native_pitch/4),'depth_step_mm')
    count=math.ceil((outward+inward)/step)+1
    if count>10001:raise ValueError('Ray search exceeds 10,001 depth samples')
    return np.linspace(outward,-inward,count)


def measure_rays(context,nominal,normal,offsets):
    hits=np.full(len(nominal),np.nan);status=np.full(len(nominal),2,dtype=np.int8)
    runs=np.zeros(len(nominal),dtype=np.int16)
    chunk=max(1,100_000//len(offsets))
    for start in range(0,len(nominal),chunk):
        base=nominal[start:start+chunk]
        points=base[:,None,:]+offsets[None,:,None]*normal
        solid=sample(context,points.reshape(-1,3)).reshape(len(base),-1)
        first=np.argmax(solid,axis=1);found=solid.any(axis=1)
        values=offsets[first];values[~found]=np.nan
        local=np.where(found,0,2).astype(np.int8);local[solid[:,0]]=1
        native=engine_points(context['record'],base)
        bounds=context['record']['engine_bounds_mm']
        outside=np.any((native<np.array(bounds['min'])-1e-4)|(native>np.array(bounds['max'])+1e-4),axis=1)
        local[outside]=3;values[local!=0]=np.nan
        hits[start:start+len(base)]=values;status[start:start+len(base)]=local
        runs[start:start+len(base)]=solid[:,0]+np.count_nonzero(solid[:,1:]&~solid[:,:-1],axis=1)
    return hits,status,runs


def sample(context,points):
    return np.concatenate([sample_native_points(context['columns'],context['record'],points[i:i+100_000])
                           for i in range(0,len(points),100_000)]) if len(points) else np.array([],dtype=bool)


def face_statistics(hits,status,runs,nominal,normal,distance):
    if not math.isfinite(distance) or distance<0:raise ValueError('reporting_distance_mm must be nonnegative')
    selected=np.flatnonzero(status==0);finite=hits[selected]
    stats={'sample_count':len(hits),'measured_count':len(finite),
        'outer_limit_censored_count':int(np.count_nonzero(status==1)),
        'no_material_censored_count':int(np.count_nonzero(status==2)),
        'outside_snapshot_blank_count':int(np.count_nonzero(status==3)),
        'multiple_material_runs_count':int(np.count_nonzero(runs>1)),
        'reporting_distance_mm':distance,'excess_beyond_reporting_distance_count':int(np.count_nonzero(finite>distance)),
        'missing_beyond_reporting_distance_count':int(np.count_nonzero(finite< -distance)),
        'min_offset_mm':None,'max_offset_mm':None,'p05_offset_mm':None,'p95_offset_mm':None}
    if len(finite):
        stats.update(min_offset_mm=float(finite.min()),max_offset_mm=float(finite.max()),
                     p05_offset_mm=float(np.percentile(finite,5)),p95_offset_mm=float(np.percentile(finite,95)))
        for key,local in [('minimum',np.argmin(finite)),('maximum',np.argmax(finite))]:
            i=selected[local];stats[key+'_location_source_mm']=(nominal[i]+normal*hits[i]).tolist()
    return stats


def inspect_connections(context,queries,output,request):
    reports=[]
    for index,query in enumerate(queries,1):
        low,high=checked_box(query['roi_bounds_mm'],'ROI')
        axes=grid_axes(low,high,context['pitch'],MAX_VOLUME_CELLS)
        shape=tuple(len(a) for a in axes);consume_budget(context['budget'],math.prod(shape))
        points=np.stack(np.meshgrid(*axes,indexing='ij'),axis=-1).reshape(-1,3)
        allowed=connection_corridor(points,query)
        root,waste=connection_anchors(points,allowed,query,low,high)
        material=(sample(context,points)&allowed).reshape(shape)
        components,count=label(material)
        root_labels=np.unique(components.ravel()[root]);root_labels=root_labels[root_labels!=0]
        waste_labels=np.unique(components.ravel()[waste]);waste_labels=waste_labels[waste_labels!=0]
        shared=np.intersect1d(root_labels,waste_labels)
        measured=bool(len(root_labels) and len(waste_labels))
        connected=bool(len(shared)) if measured else None
        status=('connected_at_sampling_pitch' if connected else 'disconnected_at_sampling_pitch') if measured else 'anchor_has_no_sampled_material'
        report={'label':query['label'],'query':query,'pitch_mm':context['pitch'],'grid_shape_xyz':list(shape),
            'sampled_bounds_xyz_mm':sampled_bounds(axes,context['pitch']),
            'connected':connected,'connection_status':status,'component_count':int(count),
            'root_component_labels':root_labels.tolist(),'waste_component_labels':waste_labels.tolist(),
            'shared_component_labels':shared.tolist(),'root_sample_count':int(root.sum()),'waste_sample_count':int(waste.sum()),
            'root_material_sample_count':int(np.count_nonzero(material.ravel()[root])),
            'waste_material_sample_count':int(np.count_nonzero(material.ravel()[waste])),
            'shared_component_touches_roi_boundary':boundary_contact(components,shared),
            'method':'Six-neighbour 3D connectivity, restricted to the explicit ROI/corridor; any occupied root-anchor cell to any occupied waste-anchor cell.',
            'limitations':['A route through another bridge inside the corridor still counts. Isolate the intended connection. Sub-pitch ligaments/air gaps may be missed; connectivity does not establish strength or nominal tab thickness.']}
        arrays={f'axis_{i}_mm':a for i,a in enumerate(axes)}
        arrays.update(material=material,components=components,root_mask=root.reshape(shape),waste_mask=waste.reshape(shape),allowed=allowed.reshape(shape))
        artifacts(output,index,report,arrays,'connection');reports.append(report)
    return reports


def connection_corridor(points,query):
    allowed=np.ones(len(points),dtype=bool)
    if query.get('allowed_boxes_mm'):
        allowed=np.zeros(len(points),dtype=bool)
        for bounds in query['allowed_boxes_mm']:allowed|=box_mask(points,bounds)
    for bounds in query.get('exclude_boxes_mm',[]):allowed&=~box_mask(points,bounds)
    return allowed


def connection_anchors(points,allowed,query,low,high):
    anchors=[]
    for key in ('root_bounds_mm','waste_bounds_mm'):
        a,b=checked_box(query[key],key)
        if np.any(a<low) or np.any(b>high):raise ValueError('Anchor regions must lie inside the ROI')
        mask=box_mask(points,query[key])&allowed
        if not mask.any():raise ValueError('Anchor region has no allowed samples; reduce pitch or revise the corridor')
        anchors.append(mask)
    if np.any(anchors[0]&anchors[1]):raise ValueError('Root and waste anchor samples must be disjoint')
    return anchors


def boundary_contact(components,shared):
    if not len(shared):return False
    return any(np.isin(np.take(components,i,axis=axis),shared).any() for axis in range(3) for i in (0,-1))


def inspect_passages(context,queries,output,request):
    """Probe a requested cylindrical void in the immutable STEP frame, then draw its axial slice."""
    meshes=load_step_meshes(context['source'],context['record']['source_sha256'],deflection=.015)
    reports=[]
    for index,q in enumerate(queries,1):
        axis='xyz'.index(q['axis'])
        a,b=[i for i in range(3) if i!=axis]
        start,end=q['interval_mm']
        c,d=q['center_mm'];r=positive(q['diameter_mm'],'diameter_mm')/2
        origin=np.zeros(3);origin[a]=c;origin[b]=d
        frame=plane_frame(origin,np.cross(np.eye(3)[axis],np.eye(3)[a]),np.eye(3)[axis])
        pitch=context['pitch']
        u,v,w=grid_axes([start,-r,-r],[end,r,r],pitch,MAX_VOLUME_CELLS)
        if len(u)*len(v)>MAX_MAP_CELLS:raise ValueError('Reduce the passage window')
        consume_budget(context['budget'],len(u)*len(v)*len(w))
        grid=Lattice(np.array([start,-r,-r]),pitch,(len(u),len(v),len(w)))
        target=voxelize_solids(meshes,grid,frame,require_containment=False)
        inside=v[:,None]**2+w[None,:]**2<r*r
        if inside.sum()<4:raise ValueError('Not enough samples across this passage at native pitch')
        stock=np.zeros_like(target,dtype=bool)
        for k,z in enumerate(w):
            points=frame_points(frame,u,v)+z*frame[:3,2]
            native=engine_points(context['record'],points)
            bounds=context['record']['engine_bounds_mm']
            if np.any((native<np.array(bounds['min'])-1e-4)|(native>np.array(bounds['max'])+1e-4)):
                raise ValueError('Passage window exceeds the snapshot blank')
            stock[:,:,k]=sample(context,points).reshape(len(u),len(v))
        result=passage_result(target[:,inside],stock[:,inside],u,pitch)
        j=int(np.argmin(abs(w)))
        frame[:3,3]+=w[j]*frame[:3,2]
        classes=stock[:,:,j].astype(np.uint8)+target[:,:,j].astype(np.uint8)*2
        report=dict(label=q['label'],query=q,frame=frame_json(frame),pitch_mm=pitch,**result,
                    sample_counts=dict(excess_stock=int((classes==1).sum()),missing_cad_material=int((classes==2).sum())),
                    grid_shape_uv=[len(u),len(v)],sampled_bounds_uv_mm=sampled_bounds([u,v],pitch),
                    method='Volume samples in requested disk. Image shows one near-axis slice only.')
        artifacts(output,index,report,{'u_mm':u,'v_mm':v,'classes':classes},'sections')
        reports.append(report)
    return reports


def passage_result(target,stock,u,pitch):
    blocked=stock.all(axis=1)
    state='intersects_target' if target.any() else 'blocked' if blocked.any() else 'partial_stock' if stock.any() else 'sampled_clear'
    return dict(status=state,requires_review=state!='sampled_clear',samples_per_disk=int(stock.shape[1]),
                stock_samples=int(stock.sum()),cad_samples=int(target.sum()),solid_planes=int(blocked.sum()),
                blocked_mm=float(blocked.sum()*pitch),first_blocked_center_mm=float(u[blocked][0]) if blocked.any() else None)


def inspect_sections(context,queries,output,request):
    meshes=load_step_meshes(context['source'],context['record']['source_sha256'],deflection=request.get('deflection_mm',.015))
    reports=[];pitch=context['pitch']
    for index,query in enumerate(queries,1):
        frame=plane_frame(query['plane']['origin_mm'],query['plane']['normal'],query.get('u_direction'))
        u,v=plane_grid(query['uv_bounds_mm'],pitch);consume_budget(context['budget'],len(u)*len(v))
        grid=Lattice(np.array([u[0]-pitch/2,v[0]-pitch/2,-pitch/2]),pitch,(len(u),len(v),1))
        target=voxelize_solids(meshes,grid,frame,require_containment=False)[:,:,0]
        material=sample(context,frame_points(frame,u,v)).reshape(len(u),len(v))
        classes=material.astype(np.uint8)+target.astype(np.uint8)*2
        counts={'air':int(np.count_nonzero(classes==0)),'excess_stock':int(np.count_nonzero(classes==1)),
                'missing_cad_material':int(np.count_nonzero(classes==2)),'matching_material':int(np.count_nonzero(classes==3))}
        report={'label':query['label'],'query':query,'frame':frame_json(frame),'pitch_mm':pitch,
            'grid_shape_uv':[len(u),len(v)],'sampled_bounds_uv_mm':sampled_bounds([u,v],pitch),
            'sample_class_codes':{'0':'air','1':'excess_stock','2':'missing_cad_material','3':'matching_material'},
            'sample_counts':counts,'sampled_area_mm2':{k:float(n*pitch*pitch) for k,n in counts.items()},
            'deflection_mm':request.get('deflection_mm',.015),
            'method':'Zero-thickness source-frame section. Closed STEP triangle parity and native occupancy at the same plane-grid centres.',
            'limitations':['Section areas are sampled planar areas, not error volumes. Boundaries and thin/curved features depend on native pitch and STEP tessellation.']}
        artifacts(output,index,report,{'u_mm':u,'v_mm':v,'classes':classes},'sections');reports.append(report)
    return reports


def sampled_bounds(axes,pitch):
    return {'min':[float(a[0]-pitch/2) for a in axes],'max':[float(a[-1]+pitch/2) for a in axes]}


def artifacts(output,index,report,arrays,kind):
    from .inspection_plots import plot_inspection
    stem=f'{index:02d}';samples=output/(stem+'.samples.npz');figure=output/(stem+'.png')
    with samples.open('xb') as stream:np.savez_compressed(stream,**arrays)
    plot_inspection(kind,report,arrays,figure)
    report['samples']={'path':samples.name,'sha256':file_hash(samples),'format':'NumPy compressed arrays; allow_pickle=False'}
    report['figure']={'path':figure.name,'sha256':file_hash(figure)}
