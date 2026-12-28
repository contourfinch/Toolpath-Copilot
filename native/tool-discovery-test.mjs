import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {searchTools,getToolDetails} from './tool-library.mjs';

async function main(){
  const dir=await mkdtemp(join(tmpdir(),'makera-catalog-')),path=join(dir,'catalog.db');
  createCatalog(path);
  try{
    const selected=searchTools({cutter_type:'drill',diameter_mm:2,min_reach_mm:14,material:'hardwood'},path);
    assert.equal(selected.total_matches,0);
    assert.equal(selected.excluded_unknown_reach,1);
    const drill=searchTools({cutter_type:'drill',diameter_mm:2,min_reach_mm:10,material:'HARDWOOD'},path);
    assert.deepEqual(drill.tools.map(t=>t.id),['drill-known']);
    assert.equal(drill.tools[0].flute_length_mm,12);
    assert.equal(drill.tools[0].material_profiles,undefined);
    const unknown=getToolDetails('drill-unknown',{material:'wood'},path);
    assert.equal(unknown.flute_length_mm,null);
    assert(unknown.unknown_dimensions.includes('flute_length_mm'));
    assert.equal(unknown.diameter_mm,2);
    assert.equal(unknown.material_profiles[0].id,'unknown-wood');
    assert.equal(unknown.material_profiles[0].stepDown,null);
    assert.equal(unknown.material_profiles[0].coolant,0);
    assert.equal(getToolDetails('flat',{tool_property_id:'flat-metal'},path).material_profiles[0].feedrate,400);
    assert.throws(()=>getToolDetails('flat',{tool_property_id:'known-wood'},path),/does not belong/);
    const details=getToolDetails('flat',{limit:1},path);
    assert.equal(details.total_profiles,2);assert.equal(details.next_offset,1);
    const ids=[];let offset=0;
    do{const page=searchTools({limit:1,offset},path);ids.push(...page.tools.map(t=>t.id));offset=page.next_offset;}while(offset!==null);
    assert.equal(new Set(ids).size,3);assert.equal(ids.length,3);
    assert.throws(()=>searchTools({limit:0},path),/limit/);
    assert.throws(()=>searchTools({min_reach_mm:-1},path),/dimensions/);
    console.log('Tool discovery: numeric/material filters, strict unknown reach, detail profiles and pagination passed');
  }finally{await unlink(path);await rmdir(dir);}
}

function createCatalog(path){
  const db=new DatabaseSync(path);
  try{
    const columns='cutterId TEXT,cutterName TEXT,cutterCategoryId INTEGER,cutterMaxDiameter REAL,cutterDiameter REAL,cutterFluteLength REAL,cutterShoulderLength REAL,cutterStickoutLength REAL';
    db.exec(`CREATE TABLE t_MakeraCutterList (${columns});CREATE TABLE t_CustomCutterList (${columns});
      CREATE TABLE t_MaterialList(materialID TEXT,materialSubcategoryName TEXT);CREATE TABLE t_CustomerMaterialList(materialID TEXT,materialSubcategoryName TEXT);`);
    for(const table of ['t_MakeraCutterProperties','t_CustomerCutterProperties'])db.exec(`CREATE TABLE ${table}(cutterID TEXT,propertiesId TEXT,materialId TEXT,spindleSpeed REAL,feedRate REAL,plungeFeedRate REAL,stepDown REAL,stepOver REAL,stepOverPercent REAL,coolant INTEGER)`);
    db.exec(`INSERT INTO t_MaterialList VALUES('wood','Hardwood'),('metal','Aluminium');
      INSERT INTO t_MakeraCutterList VALUES('drill-known','2mm drill 12mm',5,2,3.175,12,15,20),('flat','6mm flat',1,6,6,22,25,30);
      INSERT INTO t_CustomCutterList VALUES('drill-unknown','2mm drill 99mm (name only)',5,2,3.175,NULL,0,NULL);
      INSERT INTO t_MakeraCutterProperties VALUES('drill-known','known-wood','wood',10000,500,100,1,0.5,20,0),('flat','flat-wood','wood',10000,1000,200,1,3,50,0),('flat','flat-metal','metal',12000,400,100,0.5,1,20,0);
      INSERT INTO t_CustomerCutterProperties VALUES('drill-unknown','unknown-wood','wood',10000,500,100,NULL,NULL,NULL,0);`);
  }finally{db.close();}
}

await main();
