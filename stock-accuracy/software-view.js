/* CPU rendering for offline review on hosts without WebGL. */
function createStockSoftwareView(canvas) {
  const ctx=canvas.getContext('2d',{alpha:false});
  const projection=new THREE.Matrix4();
  let buffers;
  return {draw};

  function draw(state,cssWidth,cssHeight,pxPerMM) {
    const scale=Math.min(1,1000/cssWidth,720/cssHeight);
    const w=Math.max(1,Math.round(cssWidth*scale)), h=Math.max(1,Math.round(cssHeight*scale));
    if(canvas.width!==w||canvas.height!==h||!buffers){
      canvas.width=w;canvas.height=h;
      buffers={image:ctx.createImageData(w,h),depth:new Float32Array(w*h),layerZ:new Float32Array(w*h),shade:new Uint8Array(w*h)};
    }
    buffers.depth.fill(Infinity);
    const pixels=buffers.image.data;
    for(let i=0;i<pixels.length;i+=4){pixels[i]=232;pixels[i+1]=238;pixels[i+2]=240;pixels[i+3]=255;}
    projection.multiplyMatrices(state.camera.projectionMatrix,state.camera.matrixWorldInverse);
    const ordered=state.layers.slice().sort((a,b)=>a.obj.renderOrder-b.obj.renderOrder);
    for(const layer of ordered){
      if(!layer.obj.visible||layer.mat.opacity<=0)continue;
      buffers.layerZ.fill(Infinity);
      const screen=projectVertices(layer.positions,projection.elements,w,h);
      if(layer.points)drawPoints(layer,state,screen,w,h,Math.max(1,layer.size*pxPerMM*scale));
      else drawTriangles(layer,state,screen,w,h);
      composite(layer,pixels);
    }
    ctx.putImageData(buffers.image,0,0);
  }

  function projectVertices(vertices,m,w,h) {
    const screen=new Float32Array(vertices.length);
    for(let i=0;i<vertices.length;i+=3){
      const x=vertices[i],y=vertices[i+1],z=vertices[i+2];
      screen[i]=(m[0]*x+m[4]*y+m[8]*z+m[12]+1)*w*.5;
      screen[i+1]=(1-(m[1]*x+m[5]*y+m[9]*z+m[13]))*h*.5;
      screen[i+2]=m[2]*x+m[6]*y+m[10]*z+m[14];
    }
    return screen;
  }

  function drawPoints(layer,state,screen,w,h,size) {
    const axis='xyz'.indexOf(state.axis || '!'),dir=state.upper?1:-1;
    for(let i=0;i<screen.length;i+=3){
      if(axis!==-1 && dir*(layer.positions[i+axis]-state.cut)<0)continue;
      const x=screen[i],y=screen[i+1],z=screen[i+2];
      const minX=Math.max(0,Math.floor(x-size*.5)),maxX=Math.min(w-1,Math.ceil(x+size*.5)-1);
      const minY=Math.max(0,Math.floor(y-size*.5)),maxY=Math.min(h-1,Math.ceil(y+size*.5)-1);
      for(let iy=minY;iy<=maxY;iy++){
        for(let ix=minX;ix<=maxX;ix++)put(iy*w+ix,z,255);
      }
    }
  }

  function drawTriangles(layer,state,screen,w,h) {
    const axis='xyz'.indexOf(state.axis || '!'),direction=state.upper?1:-1;
    const pos=layer.positions,idx=layer.indices,length=idx?idx.length:pos.length/3;
    for(let n=0;n<length;n+=3){
      const a=idx?idx[n]*3:n*3,b=idx?idx[n+1]*3:a+3,c=idx?idx[n+2]*3:a+6;
      const sa=axis<0?1:direction*(pos[a+axis]-state.cut);
      const sb=axis<0?1:direction*(pos[b+axis]-state.cut);
      const sc=axis<0?1:direction*(pos[c+axis]-state.cut);
      if(sa<0&&sb<0&&sc<0)continue;
      const clipped=sa<0||sb<0||sc<0;
      const ax=screen[a],ay=screen[a+1],az=screen[a+2],bx=screen[b],by=screen[b+1],cx=screen[c],cy=screen[c+1];
      const den=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);
      if(Math.abs(den)<1e-8)continue;
      const x0=Math.max(0,Math.floor(Math.min(ax,bx,cx))), x1=Math.min(w-1,Math.ceil(Math.max(ax,bx,cx)));
      const y0=Math.max(0,Math.floor(Math.min(ay,by,cy))), y1=Math.min(h-1,Math.ceil(Math.max(ay,by,cy)));
      const light=faceLight(pos,a,b,c);
      for(let y=y0;y<=y1;y++){
        for(let x=x0;x<=x1;x++){
          const wa=((by-cy)*(x+.5-cx)+(cx-bx)*(y+.5-cy))/den;
          const wb=((cy-ay)*(x+.5-cx)+(ax-cx)*(y+.5-cy))/den;
          const wc=1-wa-wb;
          if(wa<0||wb<0||wc<0||(clipped&&wa*sa+wb*sb+wc*sc<0))continue;
          put(y*w+x,wa*az+wb*screen[b+2]+wc*screen[c+2],light);
        }
      }
    }
  }

  function faceLight(p,a,b,c) {
    const ux=p[b]-p[a],uy=p[b+1]-p[a+1],uz=p[b+2]-p[a+2];
    const vx=p[c]-p[a],vy=p[c+1]-p[a+1],vz=p[c+2]-p[a+2];
    const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
    return Math.round(160+95*Math.abs((nx-2*ny+3*nz)/(Math.hypot(nx,ny,nz)*Math.sqrt(14)||1)));
  }

  function put(index,z,shade) {
    if(z<buffers.layerZ[index]){buffers.layerZ[index]=z;buffers.shade[index]=shade;}
  }

  function composite(layer,pixels) {
    const raw=Number.parseInt(layer.color.slice(1),16),r=raw>>16,g=(raw>>8)&255,b=raw&255;
    const alpha=layer.mat.opacity,back=1-alpha;
    for(let j=0;j<buffers.depth.length;j++){
      const z=buffers.layerZ[j];if(!Number.isFinite(z)||z>buffers.depth[j]+1e-7)continue;
      const i=4*j,factor=buffers.shade[j]/255*alpha;
      pixels[i]=r*factor+pixels[i]*back;pixels[i+1]=g*factor+pixels[i+1]*back;pixels[i+2]=b*factor+pixels[i+2]*back;
      if(layer.mat.depthWrite)buffers.depth[j]=z;
    }
  }
}
