"""Direction-limited nominal stock evolution, independent of Studio simulation."""
import json
import hashlib
import math
import struct
from pathlib import Path
import numpy as np
from scipy import ndimage


def attach_access_stock(plan, stages, base, directory):
    validate_access_stock(plan)
    spec=plan['access_stock']
    grid=StockGrid(spec['bounds_mm']['min'],spec['bounds_mm']['max'],spec['pitch_mm'])
    target=np.array(stages['states'][plan['target_state']]['positions'])
    if np.any(target.min(axis=0)<grid.low-1e-5) or np.any(target.max(axis=0)>grid.low+grid.spacing*grid.shape+1e-5):
        raise ValueError('Initial access-grid blank does not contain the scaled target bounds')
    for row in spec['results']:
        for op in row['operations']:
            if (op['kind']=='surface' or 'approach_start_depth_mm' in op) and hashlib.sha256((base/op['reference_step_file']).read_bytes()).hexdigest()!=op.get('reference_sha256'):
                raise ValueError('Stock reference SHA256 does not match the saved plan')
    directory.mkdir(parents=True,exist_ok=False)
    current='expected-initial'
    stages['states'][current]=grid.mesh()
    stages['representation']='directional_access_grid'
    stages['resolution_mm']=grid.spacing.tolist()
    rows={r['after_step']:r for r in spec['results']}
    if len(rows)!=len(spec['results']) or list(rows)!=[s['id'] for s in plan['steps']]:
        raise ValueError('Access results must match every physical setup in order')
    audit=[];cache={}
    for step in plan['steps']:
        row=rows[step['id']]
        if [op['id'] for op in row['operations']]!=step.get('operation_ids'):
            raise ValueError('Access operations must match actual setup operation order')
        matrix=np.array(step['part_to_cam_column_major']).reshape(4,4).T
        frame=cardinal_frame(matrix)
        before=grid.material.copy();operations=[]
        for op in row['operations']:
            count=grid.apply(op,frame,step['stock_mm']['height']/2,base,cache)
            operations.append({'id':op['id'],'kind':op['kind'],'removed_mm3':count*grid.cell_volume,
                **({'native_tab_count':len(op['tabs']),'scope':'Declared contour and native triangular-ramp sweep, approximated at grid resolution'} if op['kind']=='contour' else {}),
                **({'cut_start_depth_mm':op['start_depth_mm'],'approach_start_depth_mm':op['approach_start_depth_mm']} if 'approach_start_depth_mm' in op else {})})
        removed=before & ~grid.material
        count=int(removed.sum())
        if not count and not row.get('unchanged_reason'):
            raise ValueError('Machining result removes no stock: '+step['id'])
        labels,components=ndimage.label(grid.material)
        del labels
        if components!=1:
            from .analysis import stock_components
            diagnostic=directory/(step['id']+'-connectivity.json')
            diagnostic.write_text(json.dumps(stock_components(grid),indent=2),encoding='utf-8')
            if not row.get('disconnected_stock_reason'):
                np.savez_compressed(directory/(step['id']+'-disconnected.npz'),bits=np.packbits(grid.material),shape=grid.shape,low=grid.low,spacing=grid.spacing)
                raise ValueError(f'{step["id"]}: nominal stock split into {components} components; inspect {diagnostic}')
        name='expected-after-'+step['id']
        mesh=grid.mesh()
        path=directory/(step['id']+'.stl')
        write_stl(mesh,path)
        np.savez_compressed(directory/(step['id']+'.npz'),bits=np.packbits(grid.material),shape=grid.shape,low=grid.low,spacing=grid.spacing)
        scope=row.get('scope','Scheduled directional surface, pocket and drill removals')
        limitations=['Nominal access-grid geometry, not native cutter-swept stock or a surface-tolerance check.',
            'Cardinal 3-axis approaches; finite cutter profiles and saved boundaries/depths are approximated at the stated grid resolution.']
        if components!=1:
            limitations.append('Disconnected stock requires review: '+row['disconnected_stock_reason'])
        stages['states'][name]={**mesh,'previous_state':current,'operation_ids':step['operation_ids'],
            'scope':scope,'limitations':limitations,'mesh_file':str(path.relative_to(base).as_posix())}
        step.update(stock=name,placement_only=False,expected_scope=scope,expected_limitations=limitations)
        audit.append({'setup':step['id'],'removed_mm3':count*grid.cell_volume,
            'remaining_mm3':int(grid.material.sum())*grid.cell_volume,'connected_components':components,
            **({'disconnected_stock_reason':row['disconnected_stock_reason']} if components!=1 else {}),
            'operations':operations})
        print(f'{step["id"]}: removed {count*grid.cell_volume:.2f} mm3; {len(mesh["triangles"])} triangles',flush=True)
        current=name
    stages['access_audit']=audit
    plan['expected_stock_validation']={'scope':'Monotone directional grid removals and connectivity; not an exact CAD or machining certificate',
        'checked_results':len(audit),'resolution_mm':grid.spacing.tolist(),
        'requires_review':any(row['connected_components']!=1 for row in audit)}
    (directory/'audit.json').write_text(json.dumps(audit,indent=2),encoding='utf-8')


def validate_access_stock(plan):
    """Reject incomplete operation intents before allocating a grid or exporting assets."""
    spec=plan.get('access_stock')
    if not isinstance(spec,dict):
        raise ValueError('access_stock must be an object; read references/access-stock.md')
    bounds=spec.get('bounds_mm',{})
    if not isinstance(bounds,dict):bounds={}
    low,high=bounds.get('min'),bounds.get('max')
    if not finite_vector(low,3) or not finite_vector(high,3) or any(b<=a for a,b in zip(low,high)):
        raise ValueError('access_stock.bounds_mm needs min/max XYZ triplets (not stock_bounds_mm)')
    if not finite_number(spec.get('pitch_mm')) or spec['pitch_mm']<=0:
        raise ValueError('access_stock.pitch_mm must be positive and finite')
    results=spec.get('results')
    if not isinstance(results,list) or not results or any(not isinstance(row,dict) for row in results):
        raise ValueError('access_stock.results requires one {after_step, operations} result per physical setup; read references/access-stock.md')
    steps=plan.get('steps',[])
    if [row.get('after_step') for row in results]!=[step.get('id') for step in steps]:
        raise ValueError('access_stock.results[].after_step must match every physical setup ID in order (not step_id or setups)')
    for row,step in zip(results,steps):
        label=f'access_stock.results[{row["after_step"]}]'
        if 'disconnected_stock_reason' in row and (not isinstance(row['disconnected_stock_reason'],str) or not row['disconnected_stock_reason'].strip()):
            raise ValueError(label+'.disconnected_stock_reason must explain why all disconnected material is retained for review')
        operations=row.get('operations')
        if not isinstance(operations,list) or any(not isinstance(op,dict) for op in operations):
            raise ValueError(label+'.operations must list the actual ordered removal intents')
        if [op.get('id') for op in operations]!=step.get('operation_ids'):
            raise ValueError(label+'.operations IDs must match step.operation_ids in order; IDs alone do not describe a cut')
        if not operations and not row.get('unchanged_reason'):
            raise ValueError(label+'.operations is empty; provide removal intents or an explicit unchanged_reason')
        for op in operations:
            validate_access_operation(op,label+'.operations')


def validate_access_operation(op,label):
    label+=f'[{op.get("id","missing id")}]'
    if not isinstance(op.get('id'),str) or not op['id'] or op.get('kind') not in ('surface','pocket','drill','contour'):
        raise ValueError(label+' needs an id and kind surface/pocket/drill/contour')
    start,end=op.get('start_depth_mm'),op.get('end_depth_mm')
    if not finite_number(start) or not finite_number(end) or not 0<=start<end:
        raise ValueError(label+' needs finite 0 <= start_depth_mm < end_depth_mm')
    regions=op.get('regions')
    if not isinstance(regions,list) or not regions:
        raise ValueError(label+'.regions must contain explicit CAM-XY removal regions')
    for region in regions:
        validate_access_region(region,label+'.regions')
    if op['kind']=='contour':
        points=op.get('centerline_mm')
        cutter=op.get('cutter',{})
        if not isinstance(points,list) or len(points)<4 or not all(finite_vector(p,2) for p in points) or points[0]!=points[-1]:
            raise ValueError(label+'.centerline_mm needs a closed CAM-XY cutter-centre polyline')
        if not isinstance(cutter,dict) or cutter.get('shape')!='flat' or not finite_number(cutter.get('diameter_mm')) or cutter['diameter_mm']<=0:
            raise ValueError(label+' contour needs a positive flat cutter')
        if not isinstance(op.get('tabs'),list):raise ValueError(label+'.tabs must list actual read-back placements, or []')
        for tab in op['tabs']:
            if not isinstance(tab,dict) or not finite_vector(tab.get('center_mm'),2) or not finite_number(tab.get('width_mm')) or tab['width_mm']<=0 or not finite_number(tab.get('height_mm')) or not 0<tab['height_mm']<end-start:
                raise ValueError(label+' tabs need center_mm, positive width_mm and 0 < height_mm < cut span')
        contour_profile(op,0)
    if op['kind']=='surface' or 'approach_start_depth_mm' in op:
        digest=op.get('reference_sha256')
        if not isinstance(op.get('reference_step_file'),str) or not op['reference_step_file'] or not isinstance(digest,str) or len(digest)!=64 or any(c not in '0123456789abcdef' for c in digest.lower()):
            raise ValueError(label+' needs reference_step_file and its reference_sha256')
    if op['kind']=='surface':
        cutter=op.get('cutter',{})
        if not isinstance(cutter,dict) or cutter.get('shape') not in ('flat','ball') or not finite_number(cutter.get('diameter_mm')) or cutter['diameter_mm']<=0:
            raise ValueError(label+'.cutter needs shape flat/ball and positive diameter_mm')
    if op['kind']=='drill' and (any(r['kind']!='circle' for r in regions) or not finite_number(op.get('point_angle_deg')) or not 0<op['point_angle_deg']<180):
        raise ValueError(label+' drilling needs circular regions and 0 < point_angle_deg < 180')


def validate_access_region(region,label):
    if not isinstance(region,dict):
        raise ValueError(label+' must contain region objects')
    kind=region.get('kind')
    if kind=='rectangle':
        if finite_vector(region.get('min'),2) and finite_vector(region.get('max'),2) and all(b>a for a,b in zip(region['min'],region['max'])):return
    elif kind=='circle':
        if finite_vector(region.get('center'),2) and finite_number(region.get('radius')) and region['radius']>0:return
    elif kind=='polygon':
        rings=[region.get('points')]
        if not isinstance(region.get('holes',[]),list):raise ValueError(label+'.holes must contain polygon rings')
        rings+=region.get('holes',[])
        if all(isinstance(ring,list) and len(ring)>=3 and all(finite_vector(p,2) for p in ring) for ring in rings):return
    raise ValueError(label+' needs a valid rectangle, circle or polygon in CAM XY')


def finite_number(value):
    return type(value) in (int,float) and math.isfinite(value)


def finite_vector(value,size):
    return isinstance(value,(list,tuple)) and len(value)==size and all(finite_number(v) for v in value)


def cardinal_frame(matrix):
    rotation=np.rint(matrix[:3,:3])
    if not np.allclose(rotation,matrix[:3,:3],atol=1e-5) or not np.allclose(rotation.T@rotation,np.eye(3)) or np.linalg.det(rotation)<.99:
        raise ValueError('Directional stock requires a cardinal rigid setup frame')
    axis=int(np.argmax(np.abs(rotation[2])))
    return {'rotation':rotation,'offset':matrix[:3,3],'axis':axis,'sign':int(rotation[2,axis])}


class StockGrid:
    def __init__(self,low,high,pitch):
        self.low=np.array(low,dtype=float);high=np.array(high,dtype=float)
        if self.low.shape!=(3,) or high.shape!=(3,) or not np.isfinite([*low,*high,pitch]).all() or pitch<=0 or np.any(high<=self.low):
            raise ValueError('Stock grid requires finite bounds and positive pitch')
        counts=np.ceil((high-self.low)/pitch)
        if not np.isfinite(counts).all() or np.any(counts>1_000_000_000) or math.prod(counts)>1_000_000_000:
            raise ValueError('Stock grid exceeds 1 billion cells')
        self.shape=tuple(counts.astype(int))
        self.spacing=(high-self.low)/self.shape
        self.centres=[self.low[i]+(np.arange(n)+.5)*self.spacing[i] for i,n in enumerate(self.shape)]
        self.material=np.ones(self.shape,dtype=bool)
        self.partial_removal={}
        self.cell_volume=float(np.prod(self.spacing))

    def apply(self,op,frame,top,base,cache):
        axis=frame['axis'];others=[i for i in range(3) if i!=axis]
        a,b=np.meshgrid(*(self.centres[i] for i in others),indexing='ij')
        rotation=frame['rotation'];offset=frame['offset']
        x=rotation[0,others[0]]*a+rotation[0,others[1]]*b+offset[0]
        y=rotation[1,others[0]]*a+rotation[1,others[1]]*b+offset[1]
        half_xy=np.abs(rotation[:2])@self.spacing/2
        roi=region_mask(x,y,half_xy,op['regions'])
        full_roi=roi
        depth=self.centres[axis]*frame['sign']+offset[2]
        half=self.spacing[axis]/2
        low=depth-half;high=depth+half
        start=top-op['start_depth_mm'];end=top-op['end_depth_mm']
        if not math.isfinite(start+end) or start<=end:raise ValueError('Invalid operation depth interval')
        if 'approach_start_depth_mm' in op:
            if op['kind']!='drill':raise ValueError('A cleared approach column is supported only for drilling')
            approach=op['approach_start_depth_mm']
            if not math.isfinite(approach) or not 0<=approach<=op['start_depth_mm']:
                raise ValueError('Drill approach depth must be between stock top and actual cut entry')
            height=reference_height(op,self,axis,frame['sign'],base,cache)+offset[2]
            if np.any(height[roi]>start+1e-5):
                raise ValueError('Protected CAD obstructs the drill approach above actual entry')
            air_cells=(low>start+1e-5)&(high<=top-approach+1e-8)
            if np.any(np.moveaxis(self.material,axis,-1)[roi][:,air_cells]):
                raise ValueError('Nominal drill approach contains uncleared stock above the entry-plane cell')
            start=top-approach
        if op['kind']=='drill' and len(op['regions'])>1:
            return sum(self.apply({**op,'regions':[region]},frame,top,base,cache) for region in op['regions'])
        view=np.moveaxis(self.material,axis,-1)
        if op['kind'] in ('surface','contour'):
            if not math.isfinite(op.get('allowance_mm',0)) or op.get('allowance_mm',0)<0:
                raise ValueError('Nominal surface allowance must be finite and nonnegative')
            if op['kind']=='surface':
                height=reference_height(op,self,axis,frame['sign'],base,cache)+offset[2]
                floor=cutter_floor(height,roi,self.spacing[others],op['cutter'],end,op.get('allowance_mm',0))
            else:
                floor=contour_floor(op,x,y,half_xy,end)
                floor=np.where(roi,floor,np.inf)
            remove=(low[None,None,:]>=floor[:,:,None]-1e-8)&(high[None,None,:]<=start+1e-8)
            count=int(np.count_nonzero(view[remove]))
            view[remove]=False
        elif op['kind'] in ['pocket','drill']:
            hits=np.where(roi)
            if not len(hits[0]):return 0
            slices=tuple(slice(int(c.min()),int(c.max())+1) for c in hits)
            view=view[*slices,:];x=x[slices];y=y[slices];roi=roi[slices]
            radius=op.get('radius_mm')
            if op['kind']=='drill':
                if len(op['regions'])!=1 or op['regions'][0]['kind']!='circle':raise ValueError('A drill requires one circle')
                region=op['regions'][0];radius=region['radius']
                far=np.hypot(abs(x-region['center'][0])+half_xy[0],abs(y-region['center'][1])+half_xy[1])
                angle=op['point_angle_deg']
                if not math.isfinite(angle) or not 0<angle<180:raise ValueError('Invalid drill point angle')
                tangent=math.tan(math.radians(angle/2))
                available=np.minimum(radius,np.maximum(0,(low-end)*tangent))
                remove=(far[:,:,None]<=available[None,None,:])&(high[None,None,:]<=start+1e-8)&(low[None,None,:]>end+1e-8)
            else:
                remove=roi[:,:,None]&(low[None,None,:]>=end-1e-8)&(high[None,None,:]<=start+1e-8)
            count=int(np.count_nonzero(view[remove]));view[remove]=False
        else:raise ValueError('Unsupported nominal stock operation: '+op['kind'])
        if op['kind'] in ('surface','pocket','contour'):
            shaped=op['kind'] in ('surface','contour')
            coverage=np.isfinite(floor) if shaped else full_roi
            count+=self.merge_partial_removal(frame,coverage,start,floor if shaped else end)
        return count

    def merge_partial_removal(self,frame,roi,start,end):
        """Compose proven cut intervals across a voxel; a real remaining gap survives."""
        axis=frame['axis'];a=(end-frame['offset'][2])*frame['sign'];b=(start-frame['offset'][2])*frame['sign']
        low=np.broadcast_to(np.minimum(a,b),roi.shape);high=np.broadcast_to(np.maximum(a,b),roi.shape)
        valid=roi & np.isfinite(low) & np.isfinite(high) & (high>low)
        if not valid.any():return 0
        indices=set()
        for boundary in (low,high):
            indices.update(np.unique(np.floor((boundary[valid]-self.low[axis])/self.spacing[axis]).astype(int)).tolist())
        view=np.moveaxis(self.material,axis,-1);count=0
        for index in indices:
            if not 0<=index<self.shape[axis]:continue
            cell_low=self.low[axis]+index*self.spacing[axis];cell_high=cell_low+self.spacing[axis]
            lo=np.maximum(low,cell_low);hi=np.minimum(high,cell_high);hit=valid & (hi>lo+1e-8)
            if not hit.any():continue
            key=(axis,index)
            if key not in self.partial_removal:
                self.partial_removal[key]=(np.full(roi.shape,cell_low),np.full(roi.shape,cell_high))
            left,right=self.partial_removal[key]
            left=np.where(hit & (lo<=left+1e-8),np.maximum(left,hi),left)
            right=np.where(hit & (hi>=right-1e-8),np.minimum(right,lo),right)
            clear=hit & (left>=right-1e-8)
            count+=int(np.count_nonzero(view[:,:,index] & clear));view[:,:,index][clear]=False
            self.partial_removal[key]=(left,right)
        return count

    def mesh(self,material=None):
        return surface_mesh(self.material if material is None else material,self.low,self.spacing)


def contour_floor(op,x,y,half_xy,end):
    """Sweep the declared final contour and native triangular ramps; do not generate CAM."""
    centres,heights=contour_profile(op,end)
    radius=op['cutter']['diameter_mm']/2-float(np.linalg.norm(half_xy))
    if radius<=0:raise ValueError('Contour cutter is too small for this grid resolution')
    return sweep_flat_segments(centres,heights,radius,x,y)


def contour_profile(op,end):
    points=np.array(op['centerline_mm'],dtype=float)
    vectors=np.diff(points,axis=0);lengths=np.linalg.norm(vectors,axis=1)
    if np.any(lengths<1e-8):raise ValueError('Contour centreline has duplicate adjacent points')
    starts=np.r_[0,np.cumsum(lengths)];total=starts[-1]
    radius=op['cutter']['diameter_mm']/2
    tabs=[];breaks=list(starts)
    for tab in op['tabs']:
        point=np.array(tab['center_mm']);t=np.clip(np.sum((point-points[:-1])*vectors,axis=1)/lengths**2,0,1)
        distance=np.linalg.norm(point-(points[:-1]+t[:,None]*vectors),axis=1);i=int(distance.argmin())
        if distance[i]>radius+.3:raise ValueError('Tab placement is not on the declared contour')
        if tab['width_mm']>=total:raise ValueError('Tab width must be smaller than contour length')
        centre=starts[i]+t[i]*lengths[i];tabs.append((centre,tab['width_mm'],tab['height_mm']))
        breaks.extend((centre+shift)%total for shift in (-tab['width_mm']/2,0,tab['width_mm']/2))
    for i,(a,width,_) in enumerate(tabs):
        for b,other_width,_ in tabs[i+1:]:
            if min(abs(a-b),total-abs(a-b))<(width+other_width)/2:
                raise ValueError('Overlapping contour tab ramps are unsupported')
    breaks=np.unique(breaks)
    indices=np.minimum(np.searchsorted(starts,breaks,side='right')-1,len(lengths)-1)
    centres=points[indices]+((breaks-starts[indices])/lengths[indices])[:,None]*vectors[indices]
    heights=np.full(len(breaks),end)
    for centre,width,height in tabs:
        distance=np.minimum(abs(breaks-centre),total-abs(breaks-centre))
        heights=np.maximum(heights,end+height*np.maximum(0,1-2*distance/width))
    return centres,heights


def sweep_flat_segments(centres,heights,radius,x,y):
    floor=np.full(x.shape,np.inf)
    # Cardinal frames make each grid axis one signed CAM coordinate.
    first_x=bool(np.ptp(x[:,0])>1e-8)
    first=x[:,0] if first_x else y[:,0];second=y[0,:] if first_x else x[0,:]
    for i,(a,b) in enumerate(zip(centres,centres[1:])):
        delta=b-a;squared=float(delta@delta)
        if squared<1e-16:continue
        lower=np.minimum(a,b)-radius;upper=np.maximum(a,b)+radius
        rows=np.flatnonzero((first>=lower[0 if first_x else 1])&(first<=upper[0 if first_x else 1]))
        cols=np.flatnonzero((second>=lower[1 if first_x else 0])&(second<=upper[1 if first_x else 0]))
        if not len(rows) or not len(cols):continue
        area=np.s_[rows[0]:rows[-1]+1,cols[0]:cols[-1]+1]
        dx=x[area]-a[0];dy=y[area]-a[1]
        t=(dx*delta[0]+dy*delta[1])/squared
        perpendicular=(dx*delta[1]-dy*delta[0])**2/squared
        span=np.sqrt(np.maximum(0,radius**2-perpendicular)/squared)
        lo=np.maximum(0,t-span);hi=np.minimum(1,t+span)
        hit=(perpendicular<=radius**2)&(lo<=hi)
        dz=heights[i+1]-heights[i]
        height=heights[i]+np.minimum(lo*dz,hi*dz)
        floor[area]=np.minimum(floor[area],np.where(hit,height,np.inf))
    return floor


def reference_height(op,grid,axis,sign,base,cache):
    key=(op['reference_step_file'],op.get('reference_scale',1),axis,sign)
    if key not in cache:
        vertices,triangles=step_mesh(base/op['reference_step_file'],op.get('reference_scale',1))
        cache[key]=project_height(vertices,triangles,grid,axis,sign)
    return cache[key]


def step_mesh(path,scale):
    if not math.isfinite(scale) or scale<=0:raise ValueError('Reference scale must be finite and positive')
    from build123d import import_step
    shape=import_step(path)
    vertices,triangles=shape.tessellate(.04/scale)
    return np.array([list(v) for v in vertices])*scale,np.array(triangles)


def project_height(vertices,triangles,grid,axis,sign):
    """Upper bound over each projected cell, including narrow/vertical faces."""
    others=[i for i in range(3) if i!=axis]
    result=np.full(tuple(grid.shape[i] for i in others),-np.inf)
    coords=[grid.centres[i] for i in others];half=grid.spacing[others]/2
    for face in vertices[triangles]:
        uv=face[:,others];height=sign*face[:,axis]
        lo=np.maximum(0,np.floor((uv.min(axis=0)-grid.low[others])/grid.spacing[others]).astype(int))
        hi=np.minimum(np.array(result.shape)-1,np.floor((uv.max(axis=0)-grid.low[others])/grid.spacing[others]).astype(int))
        if np.any(hi<lo):continue
        u,v=np.meshgrid(coords[0][lo[0]:hi[0]+1],coords[1][lo[1]:hi[1]+1],indexing='ij')
        mat=np.column_stack([uv,np.ones(3)])
        if abs(np.linalg.det(mat))<1e-10:
            value=line_height(uv,height,u,v,half)
        else:
            inverse=np.linalg.inv(mat)
            bary=u[:,:,None]*inverse[0]+v[:,:,None]*inverse[1]+inverse[2]
            tolerance=abs(inverse[0])*half[0]+abs(inverse[1])*half[1]+1e-8
            hit=(bary>=-tolerance).all(axis=2)
            coefficients=inverse@height
            bound=coefficients[0]*u+coefficients[1]*v+coefficients[2]+abs(coefficients[:2])@half
            value=np.where(hit,np.minimum(height.max(),bound),-np.inf)
        part=result[lo[0]:hi[0]+1,lo[1]:hi[1]+1]
        np.maximum(part,value,out=part)
    return result


def line_height(uv,height,u,v,half):
    a,b=max(((a,b) for a in range(3) for b in range(a+1,3)),key=lambda ab:np.linalg.norm(uv[ab[1]]-uv[ab[0]]))
    delta=uv[b]-uv[a]
    if np.linalg.norm(delta)<1e-10:return np.full(u.shape,height.max())
    hit=abs((u-uv[a,0])*delta[1]-(v-uv[a,1])*delta[0])<=half[0]*abs(delta[1])+half[1]*abs(delta[0])+1e-8
    axis=int(np.argmax(abs(delta)));t=[u,v][axis];low=t-half[axis];high=t+half[axis]
    result=np.full(u.shape,-np.inf)
    for a,b in [(0,1),(1,2),(2,0)]:
        ta,tb=uv[a,axis],uv[b,axis]
        if abs(ta-tb)<1e-10:
            value=np.where((low<=ta+1e-8)&(high>=ta-1e-8),max(height[a],height[b]),-np.inf)
        else:
            left=np.maximum(low,min(ta,tb));right=np.minimum(high,max(ta,tb))
            slope=(height[b]-height[a])/(tb-ta)
            value=np.where(left<=right+1e-8,np.maximum(height[a]+(left-ta)*slope,height[a]+(right-ta)*slope),-np.inf)
        np.maximum(result,value,out=result)
    return np.where(hit,result,-np.inf)


def region_mask(x,y,half,regions):
    mask=np.zeros(x.shape,dtype=bool)
    for region in regions:
        if region['kind']=='rectangle':
            lo,hi=region['min'],region['max']
            if len(lo)!=2 or len(hi)!=2 or not np.isfinite([*lo,*hi]).all() or np.any(np.array(hi)<=lo):
                raise ValueError('Invalid rectangular access region')
            inside=(x-half[0]>=lo[0]-1e-8)&(x+half[0]<=hi[0]+1e-8)&(y-half[1]>=lo[1]-1e-8)&(y+half[1]<=hi[1]+1e-8)
        elif region['kind']=='circle':
            if len(region['center'])!=2 or not np.isfinite([*region['center'],region['radius']]).all() or region['radius']<=0:
                raise ValueError('Invalid circular access region')
            inside=np.hypot(abs(x-region['center'][0])+half[0],abs(y-region['center'][1])+half[1])<=region['radius']+1e-8
        elif region['kind']=='polygon':
            inside=np.ones(x.shape,dtype=bool)
            for dx,dy in [(-half[0],-half[1]),(-half[0],half[1]),(half[0],-half[1]),(half[0],half[1])]:
                inside &= polygon_contains(x+dx,y+dy,region['points'])
            for hole in region.get('holes',[]):
                inside &= ~polygon_touches_cells(x,y,half,hole)
        else:raise ValueError('Unsupported access boundary: '+region['kind'])
        mask |= inside
    return mask


def polygon_contains(x,y,points):
    inside=np.zeros(x.shape,dtype=bool)
    for a,b in zip(points,points[1:]+points[:1]):
        if abs(b[1]-a[1])<1e-12:continue
        crossing=((a[1]>y)!=(b[1]>y))&(x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])
        inside ^= crossing
    return inside


def polygon_touches_cells(x,y,half,points):
    """Protect cells intersecting an island, even when it fits between their corners."""
    touches=np.zeros(x.shape,dtype=bool)
    for dx,dy in [(-half[0],-half[1]),(-half[0],half[1]),(half[0],-half[1]),(half[0],half[1])]:
        touches |= polygon_contains(x+dx,y+dy,points)
    for a,b in zip(points,points[1:]+points[:1]):
        enter=np.zeros(x.shape);leave=np.ones(x.shape);hit=np.ones(x.shape,dtype=bool)
        for center,radius,start,end in zip((x,y),half,a,b):
            delta=end-start
            if abs(delta)<1e-12:
                hit &= abs(center-start)<=radius+1e-8
            else:
                lo=(center-radius-start)/delta;hi=(center+radius-start)/delta
                enter=np.maximum(enter,np.minimum(lo,hi));leave=np.minimum(leave,np.maximum(lo,hi))
        touches |= hit & (enter<=leave+1e-8)
    return touches


def cutter_floor(height,roi,spacing,cutter,end,allowance):
    radius=cutter['diameter_mm']/2
    if not math.isfinite(radius) or radius<=0:raise ValueError('Cutter diameter must be positive')
    count=np.ceil(radius/spacing).astype(int)
    if math.prod(2*count+1)>1_000_000:raise ValueError('Cutter profile exceeds the grid kernel limit')
    u,v=np.meshgrid(np.arange(-count[0],count[0]+1)*spacing[0],np.arange(-count[1],count[1]+1)*spacing[1],indexing='ij')
    r2=u*u+v*v;footprint=r2<=radius*radius+1e-8
    if cutter['shape']=='ball':structure=-(radius-np.sqrt(np.maximum(0,radius*radius-r2)))
    elif cutter['shape']=='flat':structure=np.zeros(r2.shape)
    else:raise ValueError('Only flat and ball cutter profiles are supported')
    tip=ndimage.grey_dilation(height,footprint=footprint,structure=structure,mode='constant',cval=-np.inf)
    tip=np.where(roi,np.maximum(tip+allowance,end),np.inf)
    floor=ndimage.grey_erosion(tip,footprint=footprint,structure=structure,mode='constant',cval=np.inf)
    if np.any(floor<height-1e-6):raise ValueError('Cutter envelope would remove a visible reference surface')
    return floor


def surface_mesh(material,low,spacing):
    """Merge coplanar voxel faces, then split shared edges to avoid T junctions."""
    quads=[]
    for axis in range(3):
        delta=np.diff(material.astype(np.int8),axis=axis,prepend=np.int8(0),append=np.int8(0))
        for plane,mask in enumerate(np.moveaxis(delta,axis,0)):
            for sign in [-1,1]:
                for i,j,h,w in rectangles(mask==sign):
                    others=[n for n in range(3) if n!=axis]
                    points=[]
                    for a,b in [(i,j),(i+h,j),(i+h,j+w),(i,j+w)]:
                        p=[0,0,0];p[axis]=plane;p[others[0]]=a;p[others[1]]=b;points.append(tuple(p))
                    # Inward delta +1 is the negative face normal.
                    normal=np.cross(np.subtract(points[1],points[0]),np.subtract(points[2],points[0]))[axis]
                    if normal*sign>0:points.reverse()
                    quads.append(points)
    return triangulate_quads(quads,low,spacing)


def rectangles(mask):
    mask=mask.copy()
    for i in range(mask.shape[0]):
        j=0
        while j<mask.shape[1]:
            hits=np.flatnonzero(mask[i,j:])
            if not len(hits):break
            j+=int(hits[0]);w=1
            while j+w<mask.shape[1] and mask[i,j+w]:w+=1
            h=1
            while i+h<mask.shape[0] and mask[i+h,j:j+w].all():h+=1
            mask[i:i+h,j:j+w]=False
            yield i,j,h,w
            j+=w


def triangulate_quads(quads,low,spacing):
    lines={}
    for quad in quads:
        for a,b in zip(quad,quad[1:]+quad[:1]):
            axis=next(i for i in range(3) if a[i]!=b[i]);key=(axis,tuple(a[i] for i in range(3) if i!=axis))
            lines.setdefault(key,set()).update([a[axis],b[axis]])
    lines={k:np.array(sorted(v)) for k,v in lines.items()}
    positions=[];triangles=[];indices={}
    def vertex(point):
        if point not in indices:
            indices[point]=len(positions);positions.append((np.array(point)*spacing+low).tolist())
        return indices[point]
    for quad in quads:
        boundary=[]
        for a,b in zip(quad,quad[1:]+quad[:1]):
            axis=next(i for i in range(3) if a[i]!=b[i]);key=(axis,tuple(a[i] for i in range(3) if i!=axis))
            values=lines[key];values=values[(values>=min(a[axis],b[axis]))&(values<=max(a[axis],b[axis]))]
            if a[axis]>b[axis]:values=values[::-1]
            for value in values[:-1]:
                point=list(a);point[axis]=int(value);boundary.append(vertex(tuple(point)))
        centre=vertex(tuple(np.mean(quad,axis=0)))
        triangles.extend([[centre,a,b] for a,b in zip(boundary,boundary[1:]+boundary[:1])])
    return {'positions':positions,'triangles':triangles,'classification':'nominal_cad_not_simulated',
        'representation':'directional_access_grid'}


def write_stl(mesh,path):
    with path.open('wb') as stream:
        stream.write(b'Nominal directional stock; not native simulation'.ljust(80,b'\0'))
        stream.write(struct.pack('<I',len(mesh['triangles'])))
        if not mesh['triangles']:return
        points=np.array(mesh['positions'])[np.array(mesh['triangles'])]
        normals=np.cross(points[:,1]-points[:,0],points[:,2]-points[:,0]);normals/=np.maximum(np.linalg.norm(normals,axis=1)[:,None],1e-20)
        records=np.zeros(len(points),dtype=[('normal','<f4',(3,)),('points','<f4',(3,3)),('attribute','<u2')])
        records['normal']=normals;records['points']=points;stream.write(records.tobytes())
