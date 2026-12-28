import assert from 'node:assert/strict';
import {groupCoaxialCylinderFaces, validateIndexedDrillGeometry, validateOpposedDrillOverlap} from './indexed-hole-planning.mjs';

function main() {
  testCoaxialFragments();
  testIndexedDepthAndPoint();
  testOpposedOverlap();
  console.log('Indexed hole planning: coaxial wall fragments, unknown termination, highest-entry flute reach, point assumptions, exact diameter and opposed full-diameter overlap passed');
}

function testCoaxialFragments() {
  const faces = [wall(11,[16,0,5],[0,1,0],5,10), wall(16,[16,0,5],[0,-1,0],-5,-3),
    wall(12,[16,5,0],[0,0,1],5,11), wall(15,[16,5,0],[0,0,1],3,5),
    wall(20,[19,0,5],[0,1,0],3,10), wall(21,[16,0,5],[0,1,0],15,20)];
  faces.push({...wall(22,[16,0,5],[0,1,0],5,10),surface:{...faces[0].surface,orientation:'convex'}});
  const groups = groupCoaxialCylinderFaces([{id:'one',faces},{id:'two',faces:[faces[0]]}]);
  assert.equal(groups.length,4);
  const y = groups.find(group => group.mesh_id==='one' && group.face_ids.includes(11));
  assert.deepEqual(y.face_ids,[11,16,21]);
  assert.deepEqual(y.axial_extent_mm,[3,20]);
  assert.deepEqual(y.segments.map(segment=>segment.interval_mm),[[5,10],[3,5],[15,20]]);
  assert.equal(y.termination,'unknown');
  assert.equal(y.through_model,null);
  assert.equal(y.segments[0].source_fit.closed_circumference_candidate,false);
  assert(groups.some(group=>group.face_ids.join(',')==='12,15'));
  assert.throws(()=>groupCoaxialCylinderFaces([{id:'bad',faces:[{...faces[0],surface:{...faces[0].surface,axis:[0,0,0]}}]}]),/Axis length/);
}

function wall(id,point,axis,minimum,maximum) {
  const at=t=>point.map((value,i)=>value+t*axis[i]);
  return {id,surface:{type:'cylinder',orientation:'concave',radius_mm:1.25,axis,
    axis_point_mm:point,axis_start_mm:at(minimum),axis_end_mm:at(maximum),closed_circumference_candidate:false}};
}

function testIndexedDepthAndPoint() {
  const tool={id:'actual-catalog-drill',cutter_type:'drill',diameter_mm:2.5,flute_length_mm:12,point_or_included_angle_deg:118};
  const declared={diameter_mm:2.5,entry_z_mm:11.1,full_diameter_end_z_mm:5,point_angle_deg:118,tool};
  const result=validateIndexedDrillGeometry(declared);
  assert.equal(result.configuration_valid,true);
  assert.equal(result.point_geometry_verified,true);
  assert(Math.abs(result.tip_allowance_mm-0.7510757737844503)<1e-12);
  assert(Math.abs(result.maximum_flute_engagement_mm-6.85107577378445)<1e-12);
  assert.deepEqual(result.native_axis_depth,{startDepth:-11.1,endDepth:-5});
  assert.deepEqual(result.full_diameter_interval_mm,[5,11.1]);
  const curved=validateIndexedDrillGeometry({...declared,entry_z_mm:17});
  assert.equal(curved.configuration_valid,false,'Highest curved-mouth entry, not centreline entry, limits flute reach');
  assert(curved.blockers.some(message=>message.includes('flute')));
  const unknown=validateIndexedDrillGeometry({...declared,tool:{...tool,point_or_included_angle_deg:null}});
  assert.equal(unknown.configuration_valid,true);
  assert.equal(unknown.point_geometry_verified,false);
  assert.equal(unknown.warnings.length,1);
  assert.equal(validateIndexedDrillGeometry({...declared,tool:{...tool,diameter_mm:3.175}}).configuration_valid,false);
  assert.equal(validateIndexedDrillGeometry({...declared,tool:{...tool,planned:true}}).configuration_valid,false);
  assert.equal(validateIndexedDrillGeometry({...declared,tool:{...tool,point_or_included_angle_deg:90}}).configuration_valid,false);
  assert.equal(validateIndexedDrillGeometry({...declared,tool:{...tool,flute_length_mm:null}}).configuration_valid,false);
  assert.throws(()=>validateIndexedDrillGeometry({...declared,tip_allowance_mm:0}),/disagree/);
  assert.throws(()=>validateIndexedDrillGeometry({...declared,full_diameter_end_z_mm:12}),/descend/);
  assert.throws(()=>validateIndexedDrillGeometry({...declared,point_angle_deg:180}),/Point angle/);
}

function testOpposedOverlap() {
  const required_interval_mm=[-10,10];
  assert.equal(validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[-10,.1],[-.1,10]]}).coverage_complete,true);
  const tipsMeet=validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[-10,-.751],[.751,10]]});
  assert.equal(tipsMeet.coverage_complete,false);
  assert(tipsMeet.overlap_lengths_mm[0]<0);
  assert.equal(validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[-10,0],[0,10]]}).coverage_complete,false);
  assert.equal(validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[-9,.1],[-.1,10]]}).coverage_complete,false);
  assert.throws(()=>validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[0,1]]}),/At least two/);
  assert.throws(()=>validateOpposedDrillOverlap({required_interval_mm,full_diameter_intervals_mm:[[0,1],[3,2]]}),/increasing/);
}

main();
