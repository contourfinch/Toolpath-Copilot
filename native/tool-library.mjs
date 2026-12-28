import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const LIBRARY_PATH = join(process.env.APPDATA ?? '', 'MakeraStudio', 'makera_library.db');
const CUTTER_TYPES={ball_nose:0,flat_end:1,chamfer:2,engraving:3,drill:5,thread:6,ball_engraving:7};

export function searchTools(options={},database=LIBRARY_PATH){
  const {query='',cutter_type,diameter_mm,diameter_tolerance_mm=0.01,min_reach_mm,material,limit=10,offset=0}=options;
  validateSearch(options);
  return withLibrary(database,db=>{
    const candidates=readCatalog(db).filter(row=>row.cutterName.toLowerCase().includes(query.toLowerCase()))
      .filter(row=>cutter_type===undefined||number(row.cutterCategoryId)===CUTTER_TYPES[cutter_type])
      .filter(row=>diameter_mm===undefined||Math.abs((positiveDimension(row.cutterMaxDiameter)??Infinity)-diameter_mm)<=diameter_tolerance_mm)
      .map(row=>({row,profiles:readProfiles(db,row).filter(p=>!material||p.materialName?.toLowerCase().includes(material.toLowerCase()))}))
      .filter(item=>!material||item.profiles.length);
    const unknown=min_reach_mm===undefined?0:candidates.filter(({row})=>positiveDimension(row.cutterFluteLength)===null).length;
    const matches=candidates.filter(({row})=>min_reach_mm===undefined||(positiveDimension(row.cutterFluteLength)??-Infinity)>=min_reach_mm);
    const tools=matches.slice(offset,offset+limit).map(({row,profiles})=>({
      ...toolSummary(row),material_profile_count:profiles.length,
      ...(material?{matching_materials:[...new Set(profiles.map(p=>p.materialName))]}:{})
    }));
    return {total_matches:matches.length,offset,limit,next_offset:offset+tools.length<matches.length?offset+tools.length:null,
      excluded_unknown_reach:unknown,reach_basis:'Catalog flute length only. Unknown dimensions are null. Before milling through stock, filter min_reach_mm by stock height plus breakthrough and check shoulder and holder clearance separately.',tools};
  });
}

function validateSearch(options){
  const {query='',cutter_type,diameter_mm,diameter_tolerance_mm=0.01,min_reach_mm,material,limit=10,offset=0}=options;
  if(typeof query!=='string'||query.length>100||material!==undefined&&(typeof material!=='string'||!material.trim()||material.length>100))throw new Error('Expected search/material strings up to 100 characters');
  if(cutter_type!==undefined&&!Object.hasOwn(CUTTER_TYPES,cutter_type))throw new Error('Unknown cutter_type');
  if([diameter_mm,min_reach_mm].some(v=>v!==undefined&&(!Number.isFinite(v)||v<=0))||!Number.isFinite(diameter_tolerance_mm)||diameter_tolerance_mm<0)throw new Error('Expected positive dimensions and nonnegative diameter tolerance');
  if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(offset)||offset<0)throw new Error('Expected limit 1..50 and nonnegative offset');
}

function toolSummary(row){
  const dimensions={diameter_mm:positiveDimension(row.cutterMaxDiameter),
    flute_length_mm:positiveDimension(row.cutterFluteLength),shoulder_length_mm:positiveDimension(row.cutterShoulderLength),
    stickout_length_mm:positiveDimension(row.cutterStickoutLength),shank_diameter_mm:positiveDimension(row.cutterDiameter)};
  return {id:row.cutterId,name:row.cutterName,source:row.source,type:number(row.cutterCategoryId),
    cutter_type:Object.keys(CUTTER_TYPES).find(key=>CUTTER_TYPES[key]===number(row.cutterCategoryId))??'unknown',
    ...dimensions,unknown_dimensions:Object.keys(dimensions).filter(key=>dimensions[key]===null)};
}

function positiveDimension(value){
  const parsed=Number(value);
  return Number.isFinite(parsed)&&parsed>0?parsed:null;
}

export function getToolDetails(id,options={},database=LIBRARY_PATH){
  const {material,tool_property_id,limit=10,offset=0}=options;
  validateSearch({material,limit,offset});
  if(typeof id!=='string'||!id||id.length>128)throw new Error('A catalog tool ID is required');
  if(tool_property_id!==undefined&&(typeof tool_property_id!=='string'||!tool_property_id))throw new Error('Invalid tool_property_id');
  return withLibrary(database,db=>{
    const rows=readCatalog(db).filter(row=>row.cutterId===id);
    if(rows.length!==1)throw new Error('Expected exactly one matching catalog tool');
    const row=rows[0],profiles=readProfiles(db,row).filter(p=>(!material||p.materialName?.toLowerCase().includes(material.toLowerCase()))&&(!tool_property_id||p.propertiesId===tool_property_id));
    if(tool_property_id&&!profiles.length)throw new Error('Requested material profile does not belong to this tool or material filter');
    return {...toolSummary(row),dimension_source:'catalog numeric fields; no tool-name parsing',
      tip_diameter_mm:nullableNumber(row.cutterTipDiameter),corner_radius_mm:nullableNumber(row.cutterCornerRadius),
      point_or_included_angle_deg:positiveDimension(row.cutterAngle),half_angle_deg:positiveDimension(row.cutterHalfAngle),
      material_profiles:profiles.slice(offset,offset+limit).map(profile=>({id:profile.propertiesId,material_id:profile.materialId,material:profile.materialName??null,
        spindleSpeed:positiveDimension(profile.spindleSpeed),feedrate:positiveDimension(profile.feedRate),plungeFeedrate:positiveDimension(profile.plungeFeedRate),
        stepDown:positiveDimension(profile.stepDown),stepOverMM:positiveDimension(profile.stepOver),stepOver:positiveDimension(profile.stepOverPercent),coolant:nullableNumber(profile.coolant)})),
      total_profiles:profiles.length,offset,limit,next_offset:offset+limit<profiles.length?offset+limit:null};
  });
}

function nullableNumber(value){return value===null||value===undefined||value===''?null:Number.isFinite(Number(value))?Number(value):null;}

export function getTool(id, { property_id, material = 'PCB' } = {}, database = LIBRARY_PATH) {
  if (typeof id !== 'string' || !id || id.length > 128) throw new Error('A catalog tool ID is required');
  return withLibrary(database, db => {
    const matches = readCatalog(db).filter(row => row.cutterId === id);
    if (matches.length !== 1) throw new Error('Expected exactly one matching catalog tool');
    const row = matches[0];
    const profiles = readProfiles(db, row).filter(profile => property_id ? profile.propertiesId === property_id :
      profile.materialName?.toLowerCase() === material.toLowerCase());
    if (profiles.length !== 1) throw new Error('Choose exactly one available material profile for this tool');
    const profile = profiles[0];
    return {
      id: row.cutterId, toolName: row.cutterName, toolNumber: number(row.cutterNumber),
      toolType: number(row.cutterCategoryId), gID: row.g_ID ?? '', strGroupID: row.groupId,
      materialPropertyId: profile.propertiesId,
      diameter: number(row.cutterMaxDiameter || row.cutterDiameter),
      handleDiameter: number(row.cutterDiameter || row.cutterMaxDiameter),
      tipDiameter: number(row.cutterTipDiameter), cornerRadius: number(row.cutterCornerRadius),
      angle: number(row.cutterAngle), halfAngle: number(row.cutterHalfAngle),
      stickoutLength: number(row.cutterStickoutLength), shoulderLength: number(row.cutterShoulderLength),
      fluteLength: number(row.cutterFluteLength), drillDiameter: number(row.drillDiameter),
      pitch: number(row.pitch), threadAngle: number(row.threadAngle), threadSpecification: number(row.threadSpecification),
      metalDuty: number(row.metalDuty), spindleSpeed: number(profile.spindleSpeed), feedrate: number(profile.feedRate),
      plungeFeedrate: number(profile.plungeFeedRate), stepDown: number(profile.stepDown),
      stepOverMM: number(profile.stepOver), stepOver: number(profile.stepOverPercent), coolant: number(profile.coolant)
    };
  });
}

function withLibrary(database, read) {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return read(db); } finally { db.close(); }
}

function readCatalog(db) {
  const makera = db.prepare("SELECT *, 'makera' AS source FROM t_MakeraCutterList").all();
  const custom = db.prepare("SELECT *, 'custom' AS source FROM t_CustomCutterList").all();
  return [...makera, ...custom].sort((a, b) => a.cutterName.localeCompare(b.cutterName)||a.cutterId.localeCompare(b.cutterId)||a.source.localeCompare(b.source));
}

function readProfiles(db, row) {
  const table = row.source === 'custom' ? 't_CustomerCutterProperties' : 't_MakeraCutterProperties';
  return db.prepare(`SELECT p.*, COALESCE(m.materialSubcategoryName, c.materialSubcategoryName) AS materialName
    FROM ${table} p LEFT JOIN t_MaterialList m ON m.materialID = p.materialId
    LEFT JOIN t_CustomerMaterialList c ON c.materialID = p.materialId WHERE p.cutterID = ?`).all(row.cutterId);
}

function number(value) {
  if (value === '' || value === null || value === undefined) return 0;
  const result = Number(value);
  if (!Number.isFinite(result)) throw new Error('Tool library contains an invalid numeric field');
  return result;
}

export async function loadPcbProfile() {
  const path = process.env.MAKERA_PCB_PROFILE;
  if (!path) throw new Error('No PCB profile configured. Use catalog tools or set MAKERA_PCB_PROFILE to an external profile JSON');
  return JSON.parse(await readFile(path, 'utf8'));
}
