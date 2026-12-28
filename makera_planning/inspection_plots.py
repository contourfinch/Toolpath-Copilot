"""Standard plots of measured stock data; no generated or predicted stock."""
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap,BoundaryNorm
from matplotlib.patches import Patch,Rectangle


def plot_inspection(kind,report,data,path):
    figure,axis=plt.subplots(figsize=(8,6),layout='constrained')
    figure.get_layout_engine().set(rect=(0,.065,1,.935))
    try:
        {'planar':plot_planar,'connection':plot_connection,'sections':plot_sections}[kind](figure,axis,report,data)
        figure.suptitle(report['label'])
        figure.text(.5,.015,'Simulated stock · source STEP coordinates · sampling is not a physical tolerance',ha='center',va='bottom',fontsize=8)
        figure.savefig(path,dpi=130)
    finally:plt.close(figure)


def plot_planar(figure,axis,report,data):
    u,v=data['u_mm'],data['v_mm'];states=data['status']
    limit=max(report['search_offset_bounds_mm'][1],-report['search_offset_bounds_mm'][0])
    image=axis.pcolormesh(u,v,data['offset_mm'].T,cmap='coolwarm',vmin=-limit,vmax=limit,shading='nearest')
    figure.colorbar(image,ax=axis,label='First material offset (mm): positive excess / negative missing')
    colors={1:'#7a267e',2:'#e5b638',3:'#727272'}
    labels={1:'At outward search limit (censored)',2:'No material in window (censored)',3:'Outside snapshot blank'}
    uu,vv=np.meshgrid(u,v,indexing='ij');legend=[]
    for code,color in colors.items():
        selected=states==code
        if selected.any():
            axis.scatter(uu[selected],vv[selected],c=color,s=4,marker='s')
            legend.append(Patch(color=color,label=labels[code]))
    if legend:axis.legend(handles=legend,fontsize=7,loc='best')
    set_plane_axes(axis,report)
    axis.set_title(plane_caption(report)+f"\n{report['statistics']['measured_count']} measured / {report['statistics']['sample_count']} samples · pitch {report['pitch_mm']:.4g} mm",fontsize=8)


def set_plane_axes(axis,report):
    frame=report['frame']
    axis.set(xlabel=f"U (mm) · source direction {vector_text(frame['u_direction'])}",
             ylabel=f"V (mm) · source direction {vector_text(frame['v_direction'])}",aspect='equal')


def plane_caption(report):
    frame=report['frame']
    return f"Source origin {vector_text(frame['origin_mm'])} mm · normal {vector_text(frame['normal'])}"


def vector_text(vector):return '('+', '.join(f'{0 if abs(v)<1e-10 else v:.3g}' for v in vector)+')'


def plot_connection(figure,axis,report,data):
    query=report['query'];axes=[data[f'axis_{i}_mm'] for i in range(3)]
    selected='xyz'.index(query['slice_axis']) if query.get('slice_axis') else int(np.argmin([a[-1]-a[0] for a in axes]))
    position=query.get('slice_position_mm',float(np.mean(axes[selected])))
    if not query['roi_bounds_mm']['min'][selected]<=position<=query['roi_bounds_mm']['max'][selected]:
        raise ValueError('slice_position_mm is outside the ROI')
    index=int(np.argmin(abs(axes[selected]-position)));display_axes=[i for i in range(3) if i!=selected]
    material=np.take(data['material'],index,axis=selected)
    shared=np.isin(np.take(data['components'],index,axis=selected),report['shared_component_labels'])
    classes=material.astype(np.uint8);classes[shared]=2
    axis.pcolormesh(axes[display_axes[0]],axes[display_axes[1]],classes.T,
                    cmap=ListedColormap(['white','#555e68','#3c9c60']),vmin=0,vmax=2,shading='nearest')
    for key,color,label_text in [('root_bounds_mm','#15952b','Root anchor'),('waste_bounds_mm','#2064d8','Waste anchor')]:
        a,b=(np.asarray(query[key][k]) for k in ('min','max'))
        x,y=display_axes
        axis.add_patch(Rectangle((a[x],a[y]),b[x]-a[x],b[y]-a[y],fill=False,edgecolor=color,linewidth=2,
                                 linestyle='-' if a[selected]<=axes[selected][index]<=b[selected] else '--',label=label_text))
    axis.legend(fontsize=8)
    axis.set(xlabel=f'Source {"XYZ"[display_axes[0]]} (mm)',ylabel=f'Source {"XYZ"[display_axes[1]]} (mm)',aspect='equal')
    axis.set_title(f"3D: {report['connection_status']}\nDisplayed slice: source {'XYZ'[selected]} = {axes[selected][index]:.4g} mm",fontsize=9)
    report['displayed_slice']={'axis':'xyz'[selected],'coordinate_mm':float(axes[selected][index]),
        'note':'A single slice illustrates the 3D check. Dashed anchors are projected from outside this slice.'}


def plot_sections(figure,axis,report,data):
    colors=['white','#1687d9','#dc3d36','#87929d']
    axis.pcolormesh(data['u_mm'],data['v_mm'],data['classes'].T,
        cmap=ListedColormap(colors),norm=BoundaryNorm([-.5,.5,1.5,2.5,3.5],4),shading='nearest')
    axis.legend(handles=[Patch(color=colors[i],label=label) for i,label in
        [(1,'Excess stock'),(2,'Missing CAD material'),(3,'Matching material')]],fontsize=8)
    set_plane_axes(axis,report)
    counts=report['sample_counts']
    axis.set_title(plane_caption(report)+f"\n{counts['excess_stock']} excess / {counts['missing_cad_material']} missing samples · pitch {report['pitch_mm']:.4g} mm",fontsize=8)
