"""Reusable local sections, sample traces and a browser index for stock reviews."""
from pathlib import Path
import base64
import io
import json
import numpy as np
from PIL import Image,ImageDraw,ImageFont
from .stock_accuracy import file_hash, validate_captured_frame
from .native_stock import read_snapshot, validate_snapshot_endpoint, sample_native_points, physical_blank_points
from .stock_voxelization import transform_points


def write_views(output,report,samples,grid,transform,target,stock,excluded,tabs,mesh,previews):
    output = Path(output)
    payload = output/'cluster-samples.npz'
    np.savez_compressed(payload,**samples)
    report['samples_sha256'] = file_hash(payload)
    codes = np.zeros(grid.shape,'uint8')
    codes[stock] = 1
    codes[stock&~target&~excluded] = 2
    codes[stock&target] = 3
    codes[target&~stock] = 4
    if tabs is not None:
        codes[tabs&stock] = 5
    for row in report['findings']:
        path = output/(row['id']+'.png')
        render_sections(path,codes,row,grid,transform)
        row['figure_sha256'] = file_hash(path)
    text = json.dumps(report,indent=2,allow_nan=False)
    (output/'clusters.json').write_text(text,encoding='utf8')
    # Embed the same scaled STEP triangles as the overlay once, in source coordinates.
    model = {k:base64.b64encode(np.asarray(mesh[k],dtype=fmt).tobytes()).decode('ascii')
             for k,fmt in [('positions','<f4'),('indices','<u4')]}
    preview_rows = []
    for row,probe in previews:
        # Keep embedded section images bounded even for heavily split regions.
        if len(preview_rows)<64:
            buf = io.BytesIO()
            render_sections(buf,codes,row,grid,transform)
            row['image'] = 'data:image/png;base64,'+base64.b64encode(buf.getvalue()).decode('ascii')
        preview_rows.append(row)
        samples[row['id']] = probe
    scene = dict(triage=report.get('triage'),metrics=report['metrics'],release=report['release'],passages=report['passage_checks'],rows=report['findings'],summary=report['summary'],
                 model=model, previews=preview_rows, pitch=grid.pitch,screen=report['screen_mm'],more=report['additional_findings'],
                 points={k:v.round(4).tolist() for k,v in samples.items()})
    write_cluster_page(output,scene)


def write_cluster_page(output,scene):
    template = Path(__file__).with_name('cluster_view.html').read_text('utf8')
    script = Path(__file__).with_name('cluster_model.js').read_text('utf8')
    template = template.replace('CLUSTER_MODEL_SCRIPT',script)
    data = json.dumps(scene,allow_nan=False,separators=(',',':')).replace('<','\\u003c')
    (output/'clusters.html').write_text(template.replace('CLUSTER_DATA',data),encoding='utf8')


def render_sections(path,codes,row,grid,transform):
    image = Image.new('RGB',(1260,510),'white')
    draw = ImageDraw.Draw(image)
    ink = '#193c51'
    font = ImageFont.load_default(size=18)
    palette = np.array([[246,249,251],[179,196,209],[28,119,222],[26,61,83],[221,62,49],[239,166,43]],np.uint8)
    title = row['id']+'   '+row['kind'].replace('_',' ').upper()
    draw.text((22,12),title,fill=ink,font=ImageFont.load_default(size=23))
    draw.text((520,16),'STEP focus (mm)     '+',  '.join(f'{v:.3f}' for v in row['focus_mm']),fill=ink,font=font)
    focus = row['index']
    for i,(u,v,w) in enumerate([(0,1,2),(0,2,1),(1,2,0)]):
        layer = codes.transpose(u,v,w)[:,:,focus[w]]
        x0 = 20+i*415
        size = np.array(layer.shape)
        radius = max(30,int(7/grid.pitch))
        mid = np.array([focus[u],focus[v]])
        start,stop = np.maximum(0,mid-radius),np.minimum(size,mid+radius+1)
        tile = layer[start[0]:stop[0],start[1]:stop[1]]
        zoom = min(390/tile.shape[0],340/tile.shape[1])
        im = Image.fromarray(palette[tile.T[::-1]]).resize(tuple(np.maximum(1,np.rint(np.array(tile.shape)*zoom).astype(int))),Image.Resampling.NEAREST)
        left,top = x0+(390-im.width)//2,93+(340-im.height)//2
        image.paste(im,(left,top))
        def axis(k):
            vector = transform[:3,k]
            j = int(np.argmax(abs(vector)))
            return ('+' if vector[j]>0 else '-')+'XYZ'[j] if abs(vector[j])>.999999 else 'grid '+'XYZ'[k]
        draw.text((x0,56),f'Right {axis(u)}    Up {axis(v)}    {tile.shape[0]*grid.pitch:.1f} mm wide',fill=ink,font=font)
        x = left+(mid[0]-start[0]+.5)*im.width/tile.shape[0]
        y = top+(stop[1]-mid[1]-.5)*im.height/tile.shape[1]
        for color,width in [('white',5),('#852d08',2)]:
            draw.ellipse((x-16,y-16,x+16,y+16),outline=color,width=width)
    for i,label in enumerate(['Outer / excluded','Excess','Part','Missing','Planned tab'],1):
        x = 25+230*(i-1)
        draw.rectangle((x,463,x+17,480),fill=tuple(palette[i]))
        draw.text((x+25,460),label,font=font,fill=ink)
    image.save(path,format='PNG')


def trace(report_path,group):
    report = json.loads(report_path.read_text('utf8'))
    row = next(r for r in report['findings'] if r['id']==group)
    payload = report_path.with_name('cluster-samples.npz')
    if file_hash(payload)!=report['samples_sha256']:
        raise ValueError('Cluster sample file changed')
    with np.load(payload,allow_pickle=False) as data:
        points = data[group]
    p = report['provenance']
    base = Path(p['guide_plan_path']).parent
    stages = []
    remaining = np.ones(len(points),bool)
    independent = 'stage_combination' in p
    for step in p['chain']:
        path = base/step['snapshot_file']
        if file_hash(path)!=step['manifest_sha256']:
            raise ValueError('Snapshot changed after cluster review')
        record,columns = read_snapshot(path)
        validate_captured_frame(record,p['step_sha256'])
        validate_snapshot_endpoint(record,step['simulated_path_ids'])
        if record['sha256']!=step['columns_sha256'] or record['source_sha256']!=p['step_sha256']:
            raise ValueError('Cluster snapshot source or columns changed')
        observed = sample_native_points(columns,record,points)
        in_blank = physical_blank_points(record,points)
        if not in_blank.all():
            raise ValueError('Trace samples fall outside a setup blank')
        state = (remaining&observed) if independent else observed
        stages.append(dict(setup=step['setup'],operation_ids=step['simulated_path_ids'],
                           present=int(state.sum()),removed=int((remaining&~state).sum()),
                           reappeared=int((state&~remaining).sum())))
        remaining = state
    expected = set(row.get('planned_operation_ids',[]))
    candidates = [s for s in stages if expected.intersection(s['operation_ids'])]
    return dict(id=group,kind=row['kind'],sample_count=len(points),stages=stages,
                planned_intervals=candidates,nonmonotonic=any(s['reappeared'] for s in stages),
                first_observed_loss=next((x for x in stages if x['removed']),None),
                limits='Observed changes at saved endpoints. Multi-operation intervals cannot isolate a culprit. Seed transfers and resampling can change occupancy. Excess may persist throughout.')
