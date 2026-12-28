"""CAD-rooted tabs and part-plus-tabs CAM references; no generated waste frame."""
import math
from copy import deepcopy
from pathlib import Path
import numpy as np
from .tab_access import Access, DIRECTIONS, access_preview, choose_group, score
from .geometry import load_model,checked_bounds,box_shape,shape_bounds,common,overlap_bounds,write_json


def propose_retention(request,output_directory,base=None):
    base=Path(base or '.').resolve();output=Path(output_directory).resolve()
    model,_=load_model(request,base)
    low,high=checked_bounds(request['stock_bounds_mm']);constraints=request['constraints']
    validate_constraints(constraints,low,high)
    mb=shape_bounds(model)
    if np.any(np.array(mb['min'])<low) or np.any(np.array(mb['max'])>high):raise ValueError('Target does not fit blank')
    windows=collect_windows(request.get('setups',[]))
    keepouts=[*request.get('keepout_boxes',[]),*windows]
    access = Access(model,low,high,request)
    candidates,rejections=find_candidates(model,low,high,constraints,keepouts,access)
    selected,loss=choose_group(candidates,constraints['count'],access)
    output.mkdir(parents=True,exist_ok=False)
    report={'version':'0.3.0','planning_pitch_mm':access.grid.pitch,'approaches':access.approaches,
        'combined_blocked_mm3':loss,'requires_access_review':bool(loss),'units':'mm','coordinate_frame':'scaled_source','model_sha256':request['model_sha256'],
        'geometry_policy':'tabs_only',
        'requested_count':constraints['count'],'candidate_count':len(candidates),'selected':selected,
        'rejected_counts':rejections,'setups':[{'id':s['id'],'access_regions_checked':len(s.get('access_windows',[])),
            'status':'checked_supplied_regions' if s.get('access_windows') else 'access_regions_not_supplied'} for s in request.get('setups',[])],
        'cam_ready':False,'status':'infeasible' if len(selected)<constraints['count'] else 'proposal','issues':[],
        'limits':['Only tabs are added to the part; stock/waste is not exported as walls, a frame or support fingers.',
                  'Approximate straight approach screening and CAD roots. Verify cutter, holder, waste, extraction and strength in the actual setups.',
                  'Material, grain, loads, physical jaws, probe and holder clearances remain setup assumptions.',
                  'Select every part/tab protection mesh in native CAM; preserve actual waste through stock boundaries and operation order.']}
    if len(selected)<constraints['count']:
        report['issues'].append('Insufficient separated tab candidates; revise the tab proposal or access regions. No other retention geometry was added.')
    else:
        assets,issues=export_protection(model,low,high,constraints,selected,windows,output)
        access_preview(access,selected,output/'access.png')
        assets['access_preview']=str(output/'access.png')
        report.update(artifacts=assets,issues=issues,cam_ready=not issues,status='requires_revision' if issues else 'proposal')
    report['alternatives']=sorted(candidates,key=lambda x:-x['score'])[:20]
    write_json(output/'retention.json',report)
    return report


def validate_constraints(c,low,high):
    if any(key in c for key in ('rail_width_mm','rail_band_mm','max_span_mm')):
        raise ValueError('Tabs-only planning requires extension_mm; carrier rail/max_span constraints are no longer supported')
    for key in ['width_mm','height_mm','root_overlap_mm','extension_mm','min_root_area_mm2']:
        if not isinstance(c.get(key),(int,float)) or not math.isfinite(c[key]) or c[key]<=0:
            raise ValueError('Positive finite bridge constraint required: '+key)
    if type(c.get('count')) is not int or not 1<=c['count']<=12:raise ValueError('Bridge count must be 1..12')
    if c['height_mm']>=high[2]-low[2]:raise ValueError('Bridge height exceeds stock')
    if type(c.get('tangent_samples',9)) is not int or type(c.get('height_samples',3)) is not int or not 3<=c.get('tangent_samples',9)<=21 or not 1<=c.get('height_samples',3)<=7:
        raise ValueError('Candidate sampling outside supported bounds')


def collect_windows(setups):
    from .analysis import DIRECTIONS
    windows=[]
    for setup in setups:
        axis=int(np.argmax(np.abs(DIRECTIONS[setup['direction']][2])))
        clearance=setup.get('cutter_clearance_mm',0)
        if not math.isfinite(clearance) or clearance<0:raise ValueError('Invalid cutter clearance')
        for region in setup.get('access_windows',[]):
            low,high=checked_bounds(region)
            for i in range(3):
                if i!=axis:low[i]-=clearance;high[i]+=clearance
            windows.append({'id':setup['id']+'/'+region.get('id','access'), 'min':low.tolist(),'max':high.tolist()})
    return windows


def find_candidates(model,low,high,c,keepouts,access):
    """Sample exposed cross sections, then spend CAD booleans on the best per side."""
    mb = model.bounding_box()
    part_low,part_high = np.array(list(mb.min)),np.array(list(mb.max))
    rejected = dict(no_root=0,outside_blank=0,access_conflict=0,small_root=0,cad_error=0,screened_out=0,no_exterior_waste=0)
    candidates = []
    directions = c.get('directions',DIRECTIONS)
    if not directions or any(d not in DIRECTIONS for d in directions) or len(set(directions))!=len(directions):
        raise ValueError('Specify unique cardinal tab directions')
    for direction in directions:
        axis = 'xyz'.index(direction[1])
        u,v = [i for i in range(3) if i!=axis]
        sign = 1 if direction[0]=='+' else -1
        outer = part_high[axis] if sign>0 else part_low[axis]
        seeds = []
        tangent = samples(part_low[u],part_high[u],c['width_mm'],c.get('tangent_samples',9))
        heights = samples(part_low[v],part_high[v],c['height_mm'],c.get('height_samples',3))
        for x in tangent:
            for y in heights:
                tab = make_candidate(access,axis,sign,outer,x,y,c)
                if tab is None:
                    rejected['no_root']+=1
                elif (np.any(np.array(tab['bounds_mm']['min'])<low-1e-6) or
                      np.any(np.array(tab['bounds_mm']['max'])>high+1e-6)):
                    rejected['outside_blank']+=1
                elif any(overlap_bounds(tab['bounds_mm'],b) for b in keepouts):
                    rejected['access_conflict']+=1
                elif not access.exterior_tip(tab):
                    rejected["no_exterior_waste"]+=1
                else:
                    access.evaluate(tab,tab.pop('_surface'),outer)
                    seeds.append(tab)
        limit = max(6,c['count']*2)
        accepted = []
        while seeds and len(accepted)<limit:
            def quality(tab):
                center = np.array(tab['bounds_mm']['min'])
                spacing = min((np.linalg.norm((center-t['bounds_mm']['min'])/access.extent)
                               for t in accepted),default=0)
                return tab['score']+.18*spacing
            tab = seeds.pop(max(range(len(seeds)),key=lambda i:quality(seeds[i])))
            try:
                proof = root_proof(model,tab,c)
            except (ValueError,RuntimeError):
                rejected['cad_error']+=1
                continue
            if proof['root_area_mm2']<c['min_root_area_mm2'] or proof['part_overlap_mm3']<=1e-5:
                rejected['small_root']+=1
                continue
            tab.update(proof)
            score(tab)
            tab['id'] = 'tab-candidate-'+str(len(candidates)+1)
            candidates.append(tab)
            accepted.append(tab)
        rejected['screened_out']+=len(seeds)
    return candidates,rejected


def samples(lo,hi,width,count):
    if hi-lo+1e-6<width:
        return []
    return np.unique(np.round(np.r_[np.linspace(lo+width/2,hi-width/2,count),(lo+hi)/2],6))


def make_candidate(access,axis,side,outer,position,height,c):
    grid = access.grid
    u,v = [i for i in range(3) if i!=axis]
    width,thickness = c['width_mm'],c['height_mm']
    local = [slice(None)]*3
    for i,mid,w in [(u,position,width),(v,height,thickness)]:
        indices = np.flatnonzero(abs(grid.centres(i)-mid)<w/2)
        if not len(indices):
            return None
        local[i] = slice(indices[0],indices[-1]+1)
    lines = np.moveaxis(access.target[tuple(local)],axis,-1)
    if side>0:
        lines = lines[...,::-1]
    occupied = lines.any(-1)
    if not occupied[tuple(n//2 for n in occupied.shape)]:
        return None
    depth = lines.argmax(-1)[occupied]
    surface = grid.low[axis]+(grid.shape[axis]-depth if side>0 else depth)*grid.pitch
    entry = float(surface.max() if side>0 else surface.min())
    if abs(entry-outer)<=grid.pitch*.51:
        entry = float(outer)
    root = entry-side*c['root_overlap_mm']
    anchor = entry+side*c['extension_mm']
    low,high = [0.]*3,[0.]*3
    low[axis],high[axis] = sorted((root,anchor))
    low[u],high[u] = position-width/2,position+width/2
    low[v],high[v] = height-thickness/2,height+thickness/2
    plane = entry-side*c['root_overlap_mm']/2
    fraction = np.count_nonzero((surface-plane)*side>=0)/occupied.size
    return dict(axis='xyz'[axis],side=side,bounds_mm=dict(min=low,max=high),root_entry_mm=entry,
                root_plane_mm=plane,span_mm=c['extension_mm'],width_mm=width,height_mm=thickness,
                root_area_mm2=fraction*width*thickness,_surface=surface)


def root_proof(model,candidate,c):
    bounds=candidate['bounds_mm'];axis='xyz'.index(candidate['axis'])
    low=list(bounds['min']);high=list(bounds['max']);thickness=min(.1,c['root_overlap_mm']/4)
    low[axis]=candidate['root_plane_mm']-thickness/2;high[axis]=candidate['root_plane_mm']+thickness/2
    section=common(model,box_shape({'min':low,'max':high}))
    overlap=common(model,box_shape(bounds))
    if not section.is_valid or not overlap.is_valid:raise ValueError('Root intersection invalid')
    return {'root_area_mm2':section.volume/thickness,'part_overlap_mm3':overlap.volume}


def export_protection(model,low,high,c,selected,windows,output):
    from build123d import Compound,export_step
    validate_constraints(c,low,high)
    validate_tab_boxes(selected,c,low,high,windows)
    beams=[box_shape(p['bounds_mm']) for p in selected]
    tabs=Compound(children=[deepcopy(beam) for beam in beams])
    assembly=Compound(children=[deepcopy(model),*map(deepcopy,beams)]);mode='overlapping_solid_assembly'
    try:
        fused=deepcopy(model).fuse(*map(deepcopy,beams))
        if fused.is_valid and len(fused.solids())==1:assembly=fused;mode='fused_solid'
    except (ValueError,RuntimeError):pass
    export_step(model,output/'target-scaled.step');export_step(tabs,output/'tabs.step');export_step(assembly,output/'protection-reference.step')
    for i,beam in enumerate(beams,1):export_step(beam,output/f'tab-{i}.step')
    retention_preview(model,tabs,selected,low,high,output/'preview.png')
    return {'reference_mode':mode,'target_step':str(output/'target-scaled.step'),'tabs_step':str(output/'tabs.step'),
        'protection_reference_step':str(output/'protection-reference.step'),
        'preview':str(output/'preview.png'),
        'tab_steps':[str(output/f'tab-{i}.step') for i in range(1,len(beams)+1)],
        'selection_requirement':'Select every part/tab protection mesh; no carrier, frame or wall geometry is generated.'},[]


def validate_tab_boxes(selected,c,low,high,windows):
    if not selected:raise ValueError('No tabs selected')
    for tab in selected:
        a,b=checked_bounds(tab['bounds_mm']);axis='xyz'.index(tab['axis']);size=b-a
        u,v = [i for i in range(3) if i!=axis]
        expected=np.zeros(3);expected[axis]=c['extension_mm']+c['root_overlap_mm']
        expected[u],expected[v]=c['width_mm'],c['height_mm']
        if not np.allclose(size,expected,rtol=0,atol=1e-6):raise ValueError('Only declared tab boxes may be exported; no walls or support fingers')
        if np.any(a<low-1e-6) or np.any(b>high+1e-6):raise ValueError('Tab lies outside blank')
        if any(overlap_bounds(tab['bounds_mm'],window) for window in windows):raise ValueError('Tab conflicts with an access window')


def retention_preview(model,tabs,selected,low,high,path):
    from PIL import Image,ImageDraw
    image=Image.new('RGB',(1000,460),'#f3f5f6');draw=ImageDraw.Draw(image)
    for panel,axes in enumerate([(0,1),(0,2)]):
        scale=min(450/(high[axes[0]]-low[axes[0]]),380/(high[axes[1]]-low[axes[1]]))
        def point(p):return (panel*500+25+(p[axes[0]]-low[axes[0]])*scale,425-(p[axes[1]]-low[axes[1]])*scale)
        for shape,color in [(tabs,'#d15f2d'),(model,'#54a0bc')]:
            vertices,triangles=shape.tessellate(.1);vertices=[list(v) for v in vertices]
            for triangle in triangles:draw.polygon([point(vertices[i]) for i in triangle],fill=color)
        for i,bridge in enumerate(selected,1):
            bounds=bridge['bounds_mm'];a,b=point(bounds['min']),point(bounds['max'])
            draw.rectangle((min(a[0],b[0]),min(a[1],b[1]),max(a[0],b[0]),max(a[1],b[1])),outline='#d15f2d',width=3)
            draw.text(((a[0]+b[0])/2,(a[1]+b[1])/2),str(i),fill='black')
        draw.text((panel*500+25,15),'Tabs only: '+('XY' if panel==0 else 'XZ')+' projection; blue = finished target',fill='black')
    image.save(path)
