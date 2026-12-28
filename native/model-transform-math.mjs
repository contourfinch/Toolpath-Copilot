export function modelTransformMatrix(matrix, center, request) {
  if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new Error('Invalid model matrix');
  let linear=[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],delta=[0,0,0];
  if(request.kind==='move') {
    delta=request.delta_mm;
    if(!Array.isArray(delta)||delta.length!==3||!delta.every(v=>Number.isFinite(v)&&Math.abs(v)<=10000))throw new Error('Move requires three finite millimetre deltas within 10000 mm');
  } else if(request.kind==='rotate') {
    if(!['x','y','z'].includes(request.axis)||!Number.isFinite(request.degrees)||Math.abs(request.degrees)>360)throw new Error('Choose one world axis and a rotation within 360 degrees');
    const angle=request.degrees*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
    if(request.axis==='x')linear=[1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1];
    if(request.axis==='y')linear=[c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];
    if(request.axis==='z')linear=[c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1];
  } else if(request.kind==='scale') {
    if(!Number.isFinite(request.factor)||request.factor<0.01||request.factor>100)throw new Error('Uniform scale factor must be between 0.01 and 100');
    linear[0]=linear[5]=linear[10]=request.factor;
  } else throw new Error('Unknown model transform');
  for(let row=0;row<3;row++)linear[12+row]=delta[row]+center[row]-[0,1,2].reduce((n,k)=>n+linear[4*k+row]*center[k],0);
  return matrix.map((_,i)=>[0,1,2,3].reduce((n,k)=>n+linear[4*k+i%4]*matrix[4*Math.floor(i/4)+k],0));
}

export function modelMatricesMatch(expected, actual) {
  return expected.length===actual.length&&expected.every((v,i)=>Number.isFinite(actual[i])&&Math.abs(v-actual[i])<=0.002+Math.abs(v)*0.00002);
}
