"""Bounded source-frame grids and CAD masks shared by stock inspections."""
import math
import numpy as np
import shapely
from shapely.geometry import Polygon, box

MAX_MAP_CELLS=250_000
MAX_VOLUME_CELLS=2_000_000
MAX_JOB_SAMPLES=20_000_000


def plane_frame(origin,normal,u_direction=None):
    origin=finite_vector(origin,'plane origin')
    normal=unit_vector(normal,'plane normal')
    if u_direction is None:
        candidate=np.eye(3)[np.argmin(np.abs(normal))]
        u=unit_vector(candidate-normal*np.dot(candidate,normal),'plane U')
    else:
        u=unit_vector(u_direction,'plane U')
        if abs(np.dot(u,normal))>1e-6:
            raise ValueError('u_direction must be perpendicular to the plane normal')
    v=np.cross(normal,u)
    frame=np.eye(4);frame[:3,:3]=np.column_stack([u,v,normal]);frame[:3,3]=origin
    return frame


def finite_vector(value,name):
    result=np.asarray(value,dtype=float)
    if result.shape!=(3,) or not np.isfinite(result).all():
        raise ValueError(name+' must contain three finite numbers')
    return result


def unit_vector(value,name):
    result=finite_vector(value,name);length=np.linalg.norm(result)
    if length<1e-10:raise ValueError(name+' must be nonzero')
    return result/length


def positive(value,name):
    if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value<=0:
        raise ValueError(name+' must be finite and positive')
    return float(value)


def checked_box(value,name='bounds'):
    low,high=finite_vector(value['min'],name),finite_vector(value['max'],name)
    if np.any(high<=low):raise ValueError(name+' must have positive extents')
    return low,high


def grid_axes(low,high,pitch,cap):
    low,high=np.asarray(low,dtype=float),np.asarray(high,dtype=float)
    if low.shape!=high.shape or not np.isfinite([low,high]).all() or np.any(high<=low):
        raise ValueError('Invalid grid bounds')
    counts=np.floor((high-low)/positive(pitch,'pitch_mm')+1e-8)
    if np.any(counts<1):raise ValueError('Inspection region is narrower than its sampling pitch')
    if np.prod(counts)>cap:raise ValueError('Inspection grid exceeds the sample limit; restrict the region or increase pitch_mm')
    return [a+(np.arange(int(n))+.5)*pitch for a,n in zip(low,counts)]


def plane_grid(bounds,pitch):
    bounds=uv_limits(bounds)
    return grid_axes(bounds[:2],bounds[2:],pitch,MAX_MAP_CELLS)


def uv_limits(bounds):
    bounds=np.asarray(bounds,dtype=float)
    if bounds.shape!=(4,) or not np.isfinite(bounds).all() or np.any(bounds[2:]<=bounds[:2]):
        raise ValueError('uv_bounds_mm must be finite [umin,vmin,umax,vmax] with positive extents')
    return bounds


def frame_points(frame,u,v,w=0):
    coordinates=np.stack(np.meshgrid(u,v,np.atleast_1d(w),indexing='ij'),axis=-1)
    flat=coordinates.reshape(-1,3)
    return flat@frame[:3,:3].T+frame[:3,3]


def frame_json(frame):
    return {'origin_mm':frame[:3,3].tolist(),'u_direction':frame[:3,0].tolist(),
            'v_direction':frame[:3,1].tolist(),'normal':frame[:3,2].tolist(),
            'plane_to_source_column_major':frame.T.ravel().tolist()}


def select_planar_faces(model,query):
    from build123d import GeomType
    all_faces=list(model.faces());indices=query.get('source_face_indices');plane=query.get('plane')
    if bool(indices)==bool(plane):raise ValueError('Select exactly one of source_face_indices or plane')
    if indices:
        if len(set(indices))!=len(indices) or any(type(i) is not int or not 1<=i<=len(all_faces) for i in indices):
            raise ValueError('source_face_indices must be distinct one-based BRep face indices, not Studio IDs')
        chosen=[(i,all_faces[i-1]) for i in indices]
        if any(f.geom_type!=GeomType.PLANE for _,f in chosen):raise ValueError('Selected CAD faces must be planar')
        first=chosen[0][1]
        frame=plane_frame(tuple(first.center()),tuple(first.normal_at()),query.get('u_direction'))
    else:
        frame=plane_frame(plane['origin_mm'],plane['normal'],query.get('u_direction'))
        chosen=[(i,f) for i,f in enumerate(all_faces,1) if f.geom_type==GeomType.PLANE and face_in_plane(f,frame)]
    if not chosen or any(not face_in_plane(f,frame) for _,f in chosen):
        raise ValueError('No matching coplanar outward-facing CAD faces; split different planes into separate queries')
    polygons=[]
    for _,face in chosen:
        vertices,triangles=face.tessellate(.01)
        projected=(np.array([tuple(v) for v in vertices])-frame[:3,3])@frame[:3,:2]
        polygons.extend(Polygon(projected[list(t)]) for t in triangles)
    mask=shapely.union_all(polygons)
    margin=float(query.get('edge_margin_mm',0))
    if not math.isfinite(margin) or margin<0:raise ValueError('edge_margin_mm must be nonnegative')
    mask=mask.buffer(-margin)
    if 'uv_bounds_mm' in query:mask=mask.intersection(box(*uv_limits(query['uv_bounds_mm'])))
    if mask.is_empty or not mask.is_valid:raise ValueError('Face mask is empty or invalid after margins/ROI')
    return frame,mask,[i for i,_ in chosen]


def face_in_plane(face,frame):
    normal=np.array(tuple(face.normal_at()))
    distance=np.dot(np.array(tuple(face.center()))-frame[:3,3],frame[:3,2])
    return abs(distance)<1e-5 and np.dot(normal,frame[:3,2])>1-1e-6


def box_mask(points,bounds):
    low,high=checked_box(bounds)
    return np.all((points>=low)&(points<=high),axis=-1)


def consume_budget(budget,count):
    budget['samples']+=int(count)
    if budget['samples']>MAX_JOB_SAMPLES:
        raise ValueError('Inspection job exceeds the sampling budget; use smaller regions or coarser spacing')
