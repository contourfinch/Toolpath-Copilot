import {stockRegressions,reviewTravel,material,trialSchema,rollbackSchema,trialSession} from './travel-review.mjs';
import {compareTrials,trialComparisonSchema} from './stock-clusters.mjs';
import {interactiveProject,registerInteractive} from './interactive-cam.mjs';
import {camSession} from './cam-session.mjs';
import {createCamRecords,recordsSchema} from './cam-records.mjs';
import {prepareSetupSchema,prepareSetup,importBoundary} from './prepare-setup.mjs';
import {setupPreviewSchema,setupPreview,previewImage} from './setup-preview.mjs';
import {inspectPassages,passageSchema} from './stock-inspections.mjs';
import { createRequire } from 'node:module';
import { readFile, realpath, stat, access, mkdir } from 'node:fs/promises';
import { isAbsolute, extname, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { searchTools, getToolDetails, getTool, loadPcbProfile } from './tool-library.mjs';
import { featureReader,modelFacePage } from './geometry-inspection.mjs';
import {modelSnapshotSchema,exportModelSnapshot} from './model-snapshot.mjs';
import {validateSetupPlan} from './setup-plan.mjs';
import { acquireBridgeLock } from './bridge-lock.mjs';
import {generationProtection} from './generation-recovery.mjs';
import { backupAndResetProject,saveProjectBackup } from './project-backup.mjs';
import {resolveProjectInput} from './project-access.mjs';
import { boundarySchema, createMachiningBoundary } from './machining-boundary.mjs';
import {outlineSchema,extractPlanarBoundaries} from './planar-outlines.mjs';
import {setupGuideSchema,buildSetupGuide} from './setup-guide.mjs';
import {stockComparisonSchema,compareStock} from './stock-comparison.mjs';
import {clusterPageSchema,savedClusterPage,stockClusterSchema,clusterSelection,clusterBatch,inspectStockClusters,analyzeStockClusters,inspectStockCluster,traceStockCluster} from './stock-clusters.mjs';
import {stockAccuracySchema,compareStockToModel} from './stock-accuracy.mjs';
import {planarStockSchema,stockConnectionSchema,stockSectionsSchema,
  inspectPlanarStock,inspectStockConnection,inspectStockSections} from './stock-inspections.mjs';
import {planningSchema,runPlanning} from './planning.mjs';
import {plannedDrillSchema,preparePlannedDrill} from './planned-drill.mjs';
import {plannedMillSchema,preparePlannedMill} from './planned-mill.mjs';
import {inspectRegion} from './inspection-images.mjs';
import {suggestInspectionRegions} from './inspection-regions.mjs';
import {waitForSimulation,simulationReached} from './simulation-wait.mjs';
import {createStudioEventLog} from './studio-events.mjs';
import {createCallMonitor} from './call-monitor.mjs';
import {spawn} from 'node:child_process';
import {homedir as userHome} from 'node:os';
import {captureSavedProjectMetrics} from './saved-project-metrics.mjs';
import {finishSimulation} from './simulation-finish.mjs';
import {createSimulationJob} from './simulation-job.mjs';
import {captureSimulationCheckpoint,restartSimulationCheckpoint,verifyRestoredPreviewPaths} from './simulation-recovery.mjs';
import {simulationStockSchema,simulationLoadStockSchema,initializeStockSupport,exportSimulationStock,loadSimulationStock} from './simulation-stock.mjs';
import {simulationCacheSchema,simulationCache} from './simulation-cache.mjs';

const require = createRequire(import.meta.url);
const { McpServer } = require('@modelcontextprotocol/server');
const { StdioServerTransport } = require('@modelcontextprotocol/server/stdio');
const { z } = require('zod');
const frida = await import(pathToFileURL(require.resolve('frida')).href);
const EXECUTABLE = process.env.MAKERA_STUDIO_EXE;
const PAGE_FIELDS={offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(50).default(25)};
const INSPECTION_DETAIL=z.enum(['summary','full']).default('summary');
const CAMERA_PRESET=z.enum(['isometric','top','bottom','front','back','left','right']);
// Camera readback is sometimes serialized twice by clients. Limit conversion to view coordinates.
const CAMERA_NUMBER=z.union([z.number().finite(),z.string().max(64)
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/).transform(Number).pipe(z.number().finite())]);
const CAMERA_VECTOR=z.array(CAMERA_NUMBER).length(3);
const CAMERA_STATE=z.object({eye:CAMERA_VECTOR,target:CAMERA_VECTOR,up:CAMERA_VECTOR,
  orthographic_extents:z.array(CAMERA_NUMBER).length(4)}).strict();
const VIEW_SELECTION={object_id:z.string().min(1).max(128).optional(),face_ids:z.array(z.number().int().positive()).min(1).max(1000).optional(),
  path_ids:z.array(z.string().min(1).max(128)).max(50).optional(),margin:z.number().finite().min(1).max(5).default(1.3)};
const SHA256 = '976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae';
const STOCK_DIMENSION=z.number().finite().positive().max(1000);
const STOCK_SCHEMA=z.union([
  z.object({shape:z.literal('rectangular').optional(),length:STOCK_DIMENSION,width:STOCK_DIMENSION,height:STOCK_DIMENSION}).strict(),
  z.object({shape:z.literal('cylindrical'),length:STOCK_DIMENSION,diameter:STOCK_DIMENSION}).strict()
]);
const PARAMETERS = z.object({
  startDepth: z.number().finite().nonnegative().optional(),
  endDepth: z.number().finite().positive(),
  feedrate: z.number().finite().positive().optional(),
  plungeFeedrate: z.number().finite().positive().optional(),
  spindleSpeed: z.number().finite().positive().optional(),
  stepDown: z.number().finite().positive().optional(),
  stepOverMM: z.number().finite().positive().describe('Millimetres; flat/ball edits synchronize percentage.').optional(), stepOver: z.number().finite().positive().max(100).describe('Percent of cutter diameter; flat/ball edits synchronize millimetres. Conflicting explicit pairs are rejected.').optional()
}).strict();
let bridge = null;
let tail = Promise.resolve();
let activeStudioCall=null;
const studioEvents=createStudioEventLog(process.env.MAKERA_EVENT_LOG??join(userHome(),'.toolpath-copilot','logs','studio-events.jsonl'));
const studioCalls=createCallMonitor(event=>studioEvents.record(event));
const protection=generationProtection({connect:pid=>connectBridge('',undefined,pid),
  executable:EXECUTABLE,expectedHash:SHA256,record:event=>studioEvents.record(event),
  processes:async()=> (await (await frida.getLocalDevice()).enumerateProcesses())
    .filter(p=>p.name.toLowerCase()==='makerastudio.exe').map(p=>p.pid)});
const simulationJob=createSimulationJob({record:event=>studioEvents.record(event)});
let simulationCheckpoint=null,recoveringSimulation=false,lastCompletedPreviewJob=null;
const PROFILE_KEYS = ['copper_engraving', 'copper_second_pass', 'solder_mask_openings', 'pin_drilling', 'corner_drilling', 'positioning_holes'];
const DEPTH_SETTINGS=z.object({enablelastlayer:z.boolean().optional(),finishStepDown:z.number().finite().nonnegative().optional()}).strict();
const ENTRY_RAMP = z.union([z.literal(false), z.object({
  angle_deg: z.union([z.number().finite().min(1).max(45), z.literal('auto')]),
  distance_mm: z.number().finite().min(0.1).max(1000),
  start_height_mm: z.number().finite().nonnegative().max(1000)
}).strict()]).describe('2D pocket/contour ramp along the path. Use degrees for a fixed-angle entry or auto for a distance-based slope. Distance limits each traversal. Start height is above the first layer entry plane. false disables ramping.');
const SETTINGS = z.object({
  contourPosition: z.number().int().min(0).max(2).optional(), offset: z.number().finite().optional(),
  workDirection: z.number().int().min(0).max(2).optional(), pathOrder: z.number().int().min(0).max(4).optional(),
  pocket_strategy: z.number().int().min(0).max(3).optional(), position_offset: z.number().finite().optional(),
  direction: z.number().int().min(0).max(2).optional(), path_direction: z.number().int().min(0).max(2).optional(),
  parallel_angle: z.number().finite().optional(), spiral: z.boolean().optional(),
  retract_position: z.number().int().min(0).max(2).optional(), retract_distance: z.number().finite().nonnegative().optional(),
  retract_z: z.number().finite().nonnegative().optional(),
  bounding: z.number().int().min(0).max(2).optional(), bound_offset: z.number().finite().optional(),
  toolcontainment: z.number().int().min(0).max(2).optional(), reliefdirection: z.number().int().min(0).max(2).optional(),haveTailTop:z.boolean().optional(),
  finishing: z.array(z.boolean()).length(1).optional(),
  finshing:z.array(z.boolean()).length(1).optional(),
  machining_allowance: z.array(z.number().finite().nonnegative()).length(1).optional(),
  lstSideAllowance: z.array(z.number().finite().nonnegative()).length(1).optional(),
  axial_allowance:z.array(z.number().finite()).length(1).optional(),radial_allowance:z.array(z.number().finite().nonnegative()).length(1).optional()
}).strict();

async function main() {
  const server = new McpServer({ name: 'makera-native', version: '0.1.0' });
  const registerTool=server.registerTool.bind(server);
  const records=createCamRecords();
  const project=interactiveProject(process.env.MAKERA_INTERACTIVE_ROOT,()=>connectBridge());
  const programs=camSession(process.env.MAKERA_CAM_SESSION);
  const inventory=featureReader(async()=>(await connectBridge()).script.exports.features());
  server.registerTool=(name,config,handler)=>registerTool(name,config,programs.register(name,config,(...args)=>{
    if(name!=='list_features')inventory.invalidate();
    if(['get_studio_events','simulation_start'].includes(name))return handler(...args);
    return studioCalls.run(name,async()=>{
      const reply=await handler(...args);
      records.observe(name,args[0],reply.structuredContent??{},reply.isError);
      if(project){
        try{await project.observe(name,args[0],reply.structuredContent??{},reply.isError);}
        catch(error){
          // A failed viewer refresh must never invite repeating a successful native edit.
          const warning='Dashboard update failed. Inspect live state before continuing. '+error.message;
          if(reply.structuredContent)reply.structuredContent.dashboard_warning=warning;
          reply.content.push({type:'text',text:warning});
        }
      }
      return reply;
    });
  }));
  registerInteractive(server,project,toolCall);
  server.registerTool('export_cam_records',{
    description:'Write NEW absolute JSON draft from successful saves in this MCP connection. Provide projects in physical order with unique id and project_file relative to that JSON. Includes exact per-project validations, operation IDs, tools, travel, placement, completed simulation states, stock filenames and image references as recorded. Add actual observations, CAD images, coverage and verdicts yourself. Does not certify geometry.',
    inputSchema:recordsSchema,annotations:{readOnlyHint:false,destructiveHint:false}
  },request=>offlineToolCall(()=>records.write(request)));
  registerProjectTools(server,inventory);
  registerWorkflowTools(server);
  registerModelTransformTools(server);
  registerLayerTransformTools(server);
  registerSetupTools(server);
  registerIndexedHoleTools(server);
  registerPathLifecycleTools(server);
  registerTravelTools(server);
  registerInspectionTools(server);
  registerSimulationTools(server);
  registerClusterTools(server);
  registerStockInspectionTools(server);
  registerLibraryTools(server);
  server.registerTool('get_studio_events',{
    description:'Read cached call timings/stages, active and pending calls, and dialog events immediately, outside the native call queue. Works while a modal blocks calculation; does not attach, inspect UI or dismiss arbitrary dialogs. Known single-OK intersection errors during generation are automatically acknowledged and still reported as failed calculations. Includes JSONL log path/errors and cursor for later events.',
    inputSchema:z.object({after_sequence:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(50)}).strict(),annotations:{readOnlyHint:true}
  },async request=>{await studioEvents.flush();return formatToolResult({...studioEvents.read(request),connected:bridge!==null,...studioCalls.snapshot(),simulation_startup:simulationJob.snapshot()});});
  server.registerTool('get_studio_state', {
    description: 'Read the running Studio through an injected native bridge. Does not edit or reload project files.',
    inputSchema: z.object({}).strict(), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  }, () => toolCall(async () => {
    const status = await (await connectBridge()).script.exports.status();
    return { pid: status.pid, uiThreadId: status.uiThreadId, path_count: status.paths.length,
      coordinate: status.coordinate, project: status.project, connection: 'in-process Frida bridge on Qt UI thread' };
  }));
  server.registerTool('list_toolpaths', {
    description: 'Read live paths in the active coordinate, including selected IDs, tool parameters and compact owned-output status. One scene scan, not one geometry call per operation.',
    inputSchema: z.object({}).strict(), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  }, () => toolCall(async () => {
    const state = await (await connectBridge()).script.exports.setups({include_geometry:true});
    return { paths: state.setups.find(s=>s.active).paths.map(summarizePath) };
  }));
  server.registerTool('get_contour_tabs', {
    description:'Read stored tab centers/counts and nominal heights for 2D or model-derived 3D contours. Manual placement records are identified separately. Compare with part/waste and fixtures; generated records do not prove cumulative retained stock. Tabs are configured with create_toolpath.tabs or with update_toolpath.tabs where editing is supported.',
    inputSchema:z.object({id:z.string().min(1)}).strict(),annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.contourtabs(request)));
  server.registerTool('enable_generation_recovery',{
    description:'Enable native generation checkpoints. Interactive sessions pause on confirmed exit and require approval for restart and restore. Use an absolute new or dedicated checkpoint directory. No retry of a failed cut. Evaluation launchers enable this automatically.',
    inputSchema:z.object({directory:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false}
  },q=>toolCall(()=>protection.enable(q.directory)));
  server.registerTool('resume_generation_recovery',{
    description:'Only after explicit operator approval, relaunch the pinned Studio and reopen the pending checkpoint from this session. No calculation is retried.',
    inputSchema:z.object({checkpoint_path:z.string().min(1).max(1024),confirm_restore:z.literal(true)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:true}
  },q=>toolCall(()=>protection.resume(q)));
  server.registerTool('create_toolpath', {
    description: 'Create native rotary_relief (continuous X-axis rotary carving, rotary project/cylindrical stock only), 2D operations, relief3d (model group aliases resolve to actual imported meshes), face-selected pocket3d/surface_finish, or drill3d on one inferred accessible through-hole. Drill3d requires a matched drill, inferred entry/end depths and explicit extra-depth offset; optional planned_drill supports drill/drill3d with declared diameter/point/reach as a labelled hypothetical project tool without editing the catalog. Vector boundaries and entry-to-tip depths must be verified; this does not add blind-hole inference. cleared_by_path_id is relief3d-only; 2D pockets use verified startDepth and plan dependencies instead. Before choosing a through-hole mill, search list_tools with min_reach_mm equal to full endDepth including breakthrough, even with a nonzero startDepth. For stock_breakthrough_mm use pocket3d with one selected cylindrical through-hole wall, a smaller flat endmill, matching negative axial_allowance and exact step-down layers. This special mode excludes 2D outlines and noncircular openings. Ordinary pockets do not require a cylinder. New contours default to tabs disabled; tabs:false explicitly disables them. contour3d uses one visible STEP model with a single face mesh, one outer outline, Outside compensation and a flat cutter. parameters.endDepth is requested from the active stock face; native endOffset aligns the traced plane to that depth. Optional tabs creates count-placed native tabs on one 2D or model outline; inspect get_contour_tabs after calculation. Creation preserves unrelated generated output; invalidated_path_ids reports genuinely missing output. Plan operations before final calculations. Never sends a machine job.',
    inputSchema: z.object({
      calculate:z.boolean().default(false).describe('Generate immediately and check motion_review. A rejected calculation may retain the operation. Successful crash recovery rolls back this creation.'),
      kind: z.enum(['pocket', 'contour', 'drill', 'relief3d', 'pocket3d', 'contour3d', 'surface_finish', 'drill3d','rotary_relief']).describe('contour3d traces one STEP model outer outline; use contourPosition=0 (Outside). rotary_relief requires rotary project/cylindrical stock. New 2D contour requires explicit contourPosition.'),
      name: z.string().trim().min(1).max(100),
      object_ids: z.array(z.string().min(1).max(128)).min(1).max(1000),
      boundary_object_ids:z.array(z.string().min(1).max(128)).min(1).max(100).optional(),
      tabs:z.union([z.literal(false),z.object({count:z.number().int().min(2).max(32),width_mm:z.number().finite().positive().max(50),height_mm:z.number().finite().positive()}).strict()]).optional(),
      selected_faces: z.record(z.string().min(1).max(128), z.array(z.number().int().positive()).min(1).max(10000)).optional(),
      stock_breakthrough_mm:z.number().finite().positive().max(10).optional().describe('pocket3d through-hole only. The flute must reach stock height plus this amount. Filter list_tools by that full min_reach_mm.'),
      cleared_by_path_id:z.string().min(1).optional().describe('Supported only for relief3d; requires a calculated zero-allowance relief3d on the same models reaching positive startDepth. For 2D pockets omit this field, verify preceding clearing, and record startDepth and plan dependencies. Does not verify residual stock or shank clearance.'),
      tool_from_path_id: z.string().optional(),
      tool_id: z.string().optional(), tool_property_id: z.string().optional(),
      planned_drill: plannedDrillSchema.optional(),
      planned_mill: plannedMillSchema.optional().describe('Hypothetical flat/ball mill for supported 2D pocket/contour and 3D relief/pocket/surface finishing; clones a matching catalog material profile with explicit geometry/reach. Native reach and clearing guards still apply. Requires procurement, suitable parameters and independent shank/holder clearance verification.'),
      profile: z.enum(PROFILE_KEYS).optional(), settings: SETTINGS.optional(), entry_ramp:ENTRY_RAMP.optional(),
      depth_settings:DEPTH_SETTINGS.optional(),
      parameters: PARAMETERS.describe('Required unless a PCB profile supplies depths. Supply endDepth in mm from the stock face.').optional()
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }, ({calculate,...request}) => toolCall(async () => {
    const prepared=await preparePathRequest(request);
    if(request.stock_breakthrough_mm!==undefined){
      const selections=Object.values(request.selected_faces??{});
      if(request.kind!=='pocket3d'||selections.length!==1||selections[0].length!==1)
        throw new Error('stock_breakthrough_mm requires pocket3d with one selected cylindrical through-hole wall and a smaller flat endmill. For ordinary pockets within stock omit stock_breakthrough_mm. Noncircular breakthrough is unsupported.');
    }
    return calculate?protection.run(request,active=>createOperation(active,prepared,true)):
      createOperation(await connectBridge(),prepared,false);
  },calculate?{tool:'generate_toolpath'}:{}));
  server.registerTool('update_toolpath', {
    description: 'Edit a supported operation. For a name change alone use rename_toolpath. Settings-only changes on ordinary 3D pockets and relief can omit parameters to keep the current depths and tool. Otherwise provide parameters.endDepth or a PCB profile. Editing generated 3D milling requires clear_generated=true to discard old motion; editing preserves unrelated output. Face selections and existing derived settings are preserved. For a supported 3D model contour supply the desired effective parameters.endDepth; clear_generated=true permits editing generated results. Optional tabs configures count placement on model contours or uncalculated 2D contours. Generated 2D and 3D drill editing remain unsupported. Does not save or calculate.',
    inputSchema: z.object({ id: z.string(), name: z.string().trim().min(1).max(100),
      clear_generated:z.boolean().optional(),stock_breakthrough_mm:z.number().finite().positive().max(10).optional(),
      tool_from_path_id: z.string().optional(), tool_id: z.string().optional(), tool_property_id: z.string().optional(),
      profile: z.enum(PROFILE_KEYS).optional(), settings: SETTINGS.optional(), entry_ramp:ENTRY_RAMP.optional(), depth_settings:DEPTH_SETTINGS.optional(), parameters: PARAMETERS.describe('Supply endDepth, except for PCB profiles or settings-only 3D pocket/relief edits that preserve depths.').optional(),
      tabs:z.union([z.literal(false),z.object({count:z.number().int().min(2).max(32),width_mm:z.number().finite().positive().max(50),height_mm:z.number().finite().positive()}).strict()]).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  }, request => toolCall(async () => {
    const prepared=await preparePathRequest(request,true);
    const result = await (await connectBridge()).script.exports.updatepath(prepared);
    if (result.path) result.path = summarizePath(result.path);
    return result;
  }));
  server.registerTool('disconnect_studio', {
    description: 'Safely shut down and unload injected code without closing Studio or undoing project edits. Known transient Qt-busy refusals wait up to 30 seconds; persistent/unknown failures retain bridge ownership instead of forcing unload. Do not start a second bridge after a refused disconnect.',
    inputSchema: z.object({}).strict(), annotations: { readOnlyHint: false, idempotentHint: true }
  }, () => toolCall(async () => { await disconnectBridge(); return { disconnected: true }; }));

  await programs.listen();
  const shutdown = () => {
    programs.close();
    return serialized(disconnectBridge).catch(error => console.error(error.message));
  };
  process.stdin.once('end', shutdown);
  process.once('SIGINT', () => { void shutdown().finally(() => process.exit(0)); });
  process.once('SIGTERM', () => { void shutdown().finally(() => process.exit(0)); });
  await server.connect(new StdioServerTransport());
}

function registerSetupTools(server){
  server.registerTool('list_setups',{
    description:'List native machining coordinates and operation order. Three-axis Bottom rotates about world Y; rotary cardinal coordinates rotate about X and report angle_deg plus their matrices. Continuous rotary paths vary A along the operation. Selection is a software setup, never physical machine movement.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:true}
  },()=>toolCall(async()=>compactSetups(await(await connectBridge()).script.exports.setups())));
  server.registerTool('select_setup',{
    description:'Select an enabled native Top or Bottom machining coordinate. Exit Preview first. Each side owns its paths and 2D layers; the imported 3D model remains shared. Read features again after switching. Bottom DXF XY is setup-space; use the list_features mesh transform for STEP boundary extraction. No physical flip, recalculation or machine motion.',
    inputSchema:z.object({side:z.enum(['top','bottom'])}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>compactSetups(await(await connectBridge()).script.exports.selectsetup(request))));
  server.registerTool('enable_bottom_setup',{
    description:'Enable Bottom without removing Top or existing operations. Requires a NEW verified .mks backup. Pinned rectangular-stock three-axis projects with scheme code 0 or 30 and top-centre origin only; other coordinates are rejected. Agent must separately plan registration, backing/cradle clearance and retained tabs. Does not flip stock, calculate paths or certify two-sided simulation.',
    inputSchema:z.object({backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),before=await saveProjectBackup(active,request.backup_path);
    const result=await active.script.exports.enablebottom({...request,expected_coordinate:before.coordinate,expected_path_ids:before.paths.map(p=>p.id)});
    return {...compactSetups(result),backup_path:request.backup_path,saved:false};
  }));
  server.registerTool('enable_rotary_indexed_setups',{
    description:'Preserve a NEW .mks backup, then enable native A0/90/180/270 coordinates without removing existing rotary carving or output. Cylindrical rotary project and native origin11 only. Enables indexed hole planning; does not establish physical A calibration or fixture clearance.',
    inputSchema:z.object({backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),before=await saveProjectBackup(active,request.backup_path);
    const result=await active.script.exports.enablerotaryindexed({...request,expected_coordinate:before.coordinate,expected_path_ids:before.paths.map(path=>path.id)});
    return {...compactSetups(result),backup_path:request.backup_path,saved:false};
  }));
  server.registerTool('select_rotary_indexed_setup',{
    description:'Select an enabled native cardinal rotary coordinate. Angles map source to fixed tool about X: A0 exposes +Z, A90 +Y, A180 -Z, A270 -Y. Exit Preview first, then rediscover hole candidates in the active frame. Does not move the physical A axis or rotate the source model.',
    inputSchema:z.object({angle_deg:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)])}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>compactSetups(await(await connectBridge()).script.exports.selectrotaryindexed(request))));
}

function registerIndexedHoleTools(server){
  server.registerTool('list_indexed_hole_candidates',{
    description:'Read compact grouped coaxial concave wall candidates in the ACTIVE cardinal rotary frame. Fragments retain all wall_face_ids; curved mouths and intersecting walls do not prove blind/through termination. Reconcile with source CAD. Entries give diameter, axial direction and highest-entry/minimum-wall Z; these are axis coordinates, not stock-surface depths.',
    inputSchema:z.object({mesh_id:z.string().min(1).max(128).optional(),...PAGE_FIELDS}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>{
    const result=await(await connectBridge()).script.exports.indexedholecandidates();
    const candidates=result.candidates.filter(candidate=>!request.mesh_id||candidate.mesh_id===request.mesh_id);
    return {...result,candidates:candidates.slice(request.offset,request.offset+request.limit),total_matches:candidates.length,
      offset:request.offset,limit:request.limit,next_offset:request.offset+request.limit<candidates.length?request.offset+request.limit:null};
  }));
  server.registerTool('create_indexed_hole',{
    description:'Create a native fixed-axis hole operation in the active rotary cardinal coordinate, using grouped coaxial model wall faces and a real catalog tool/profile. drill uses a matched drill and explicit point geometry; an unknown catalog point angle is a labelled assumption. plunge_mill uses a matched flat endmill for flat-ended/through cuts. pocket_mill uses a smaller flat cutter and creates/imports an analytic circle at NEW boundary_path. entry_z_mm is highest actual material entry after prior clearing, verified from source CAD/stock, not a wrong-side blind cap. target_end_z_mm is the desired FULL-DIAMETER stop in active axis coordinates; omit for lowest selected wall. Partial through passes require opposed full-diameter overlap and stock review. Checks flute engagement and safe radius+3 retract. No catalog changes, calculation, save, machine export or physical action.',
    inputSchema:z.object({name:z.string().trim().min(1).max(100),method:z.enum(['drill','plunge_mill','pocket_mill']),
      mesh_id:z.string().min(1).max(128),wall_face_ids:z.array(z.number().int().positive()).min(1).max(100),
      entry_z_mm:z.number().finite().describe('Highest actual material entry Z over the bore footprint after prior clearing, verified from source CAD/stock. Wrong-side blind caps are not entries.'),
      boundary_path:z.string().min(1).max(1024).optional(),
      tool_id:z.string().min(1).max(128),tool_property_id:z.string().min(1).max(128),
      target_end_z_mm:z.number().finite().optional(),termination:z.enum(['unknown','blind','through']).default('unknown'),point_angle_deg:z.number().finite().gt(0).lt(180).optional(),
      parameters:z.object({feedrate:z.number().finite().positive().optional(),plungeFeedrate:z.number().finite().positive().optional(),spindleSpeed:z.number().finite().positive().optional(),
        stepDown:z.number().finite().positive().optional(),stepOverMM:z.number().finite().positive().optional(),stepOver:z.number().finite().positive().max(100).optional()}).strict().optional()}).strict()
      .refine(request=>request.method!=='pocket_mill'||request.boundary_path!==undefined,{message:'Pocket milling requires a NEW absolute boundary_path .dxf'}),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const tool=getTool(request.tool_id,{property_id:request.tool_property_id});
    const api=(await connectBridge()).script.exports;
    const prepared={...request,tool};
    let boundary;
    if(request.method==='pocket_mill'){
      const plan=await api.planindexedhole(prepared);
      const center=plan.circle.center.map((value,i)=>value+plan.dxf_offset_xy_mm[i]);
      boundary=await createMachiningBoundary({path:request.boundary_path,shape:{kind:'circle',center,radius:plan.circle.radius}});
      const imported=await api.importfile({path:request.boundary_path});
      if(!imported.ok||imported.layers.length!==1)throw new Error('Circle import outcome is unknown; inspect the document before retrying');
      const objects=await api.objects({layer_id:imported.layers[0].id});
      prepared.boundary_object_ids=objects.objects.map(object=>object.id);
      prepared.expected_setup_key=plan.setup_key;
      boundary={...boundary,layer_id:imported.layers[0].id,object_ids:prepared.boundary_object_ids,imported:true};
    }
    const result=await api.createindexedhole(prepared);
    if(result.path)result.path=summarizePath(result.path);
    return {...result,...(boundary?{boundary}:{})};
  }));
}

function compactSetups(result){
  return {...result,active_side:result.setups.find(s=>s.active)?.side??null,
    setups:result.setups.map(({paths,...setup})=>({...setup,operation_count:paths.length})),
    limitation:'Software coordinate mapping and planned operations do not certify physical registration, fixture/holder clearance or simulated stock correctness.'};
}

function registerInspectionTools(server){
  server.registerTool('export_model_snapshot',{
    description:'Export a NEW JSON snapshot of one imported STEP model indexed tessellation in native-world millimetres, preserving document-local face IDs. Read-only Studio inspection for offline geometry/region planning. Not exact BRep, remaining stock, a cutter-access check or machining validation.',
    inputSchema:modelSnapshotSchema,annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>toolCall(async()=>exportModelSnapshot(await(await connectBridge()).script.exports.inspectionscene(),request)));
  server.registerTool('inspect_region',{
    description:'Capture ONE labeled CAD close-up of explicit mesh-local face IDs, with leader lines and visibility/omission report. Hides unrelated paths (optional path_ids isolates relevant ones); isolation remains, camera is restored. Labels are image annotations, not native selection or stock evidence. Use for a specific uncertainty only. Requires Python/Pillow. New PNG path only.',
    inputSchema:z.object({path:z.string().min(1).max(1024),object_id:z.string().min(1).max(128),face_ids:z.array(z.number().int().positive()).min(1).max(24),
      path_ids:z.array(z.string().min(1).max(128)).max(8).optional(),label_limit:z.number().int().min(1).max(24).default(12),preset:CAMERA_PRESET.optional(),azimuth_deg:z.number().finite().min(-360).max(360).optional(),elevation_deg:z.number().finite().min(-89.9).max(89.9).optional(),margin:z.number().min(1).max(5).default(1.3)}).strict()
      .refine(r=>(r.azimuth_deg===undefined)===(r.elevation_deg===undefined)&&!(r.preset&&r.azimuth_deg!==undefined),{message:'Choose a preset or both orbit angles'}),
    annotations:{readOnlyHint:false,destructiveHint:false}
  },request=>toolCall(async()=>{
    const result=await inspectRegion((await connectBridge()).script.exports,request);
    return result;
  }).then(async result=>result.isError?result:{...result,content:[...result.content,{type:'image',mimeType:'image/png',data:(await readFile(request.path)).toString('base64')}]}));
  server.registerTool('suggest_inspection_regions',{
    description:'Return a short TEXT list of candidate CAD close-ups from current-view visibility, screen crowding and world proximity. No screenshots or camera changes. Suggestions are geometric clusters, not semantic features or priorities. Use only when a task-relevant uncertainty needs localization; hidden/subpixel faces may be missed.',
    inputSchema:z.object({limit:z.number().int().min(1).max(5).default(3)}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>suggestInspectionRegions(await(await connectBridge()).script.exports.inspectionscene(),request)));
  server.registerTool('validate_cam_plan',{
    description:'Read-only final check of actual operations versus intended sequence, rejected IDs, prerequisites, actual owned output, depth and basic reach. For multiple sides, supply setup_sequence in physical machining order; otherwise non-active operations cause an incomplete-scope error. Optional expected_feature_ids plus feature_coverage checks mandatory task coverage separately: configuration_valid does not imply task_complete; absent task inputs leave task completion unevaluated. Does not save, calculate or simulate.',
    inputSchema:z.object({recommended_sequence:z.array(z.string().min(1).max(128)).min(1).max(1000),rejected_ids:z.array(z.string().min(1).max(128)).max(1000).default([]),
      expected_feature_ids:z.array(z.string().min(1).max(256)).min(1).max(1000).optional(),
      feature_coverage:z.array(z.object({feature_id:z.string().min(1).max(256),status:z.enum(['covered','unresolved','deferred']),operation_ids:z.array(z.string().min(1).max(128)).max(1000),reason:z.string().max(2000).optional()}).strict()).max(1000).optional(),
      blockers:z.array(z.string().min(1).max(2000)).max(100).default([]),
      setup_sequence:z.array(z.enum(['top','bottom','rotary','rotary_0','rotary_90','rotary_180','rotary_270'])).min(1).max(4).optional(),
      dependencies:z.array(z.object({operation_id:z.string().min(1).max(128),roughing_operation_ids:z.array(z.string().min(1).max(128)).min(1).max(1000)}).strict()).max(1000).default([])}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>{
    const setups=await(await connectBridge()).script.exports.setups({include_geometry:true});
    return validateSetupPlan(setups.setups,request);
  }));
  const tools=[
    ['get_camera_state','Read eye, target, up and orthographic framing for later restoration.',z.object({}).strict(),'camerastate'],
    ['restore_camera_state','Pass get_camera_state.camera unchanged. Use numeric arrays for eye, target and up (3 each) and orthographic_extents (4). Strict decimal strings are normalized for camera restoration only. View only.',z.object({camera:CAMERA_STATE}).strict(),'camerarestore'],
    ['set_camera_view','Set a top/bottom/front/back/left/right/isometric view and frame geometry. Select object_id and face_ids for a close-up; include path_ids to fit generated paths, including those below the model. Defaults to the whole imported model. View only.',z.object({...VIEW_SELECTION,preset:CAMERA_PRESET.default('isometric')}).strict(),'cameraview'],
    ['orbit_camera','Frame a selected feature/model plus optional paths from absolute world-XY azimuth and elevation angles in degrees. Elevation is positive above, negative below; repeat the same object_id/face_ids/path_ids to orbit around that feature. Smaller margin zooms closer. View only.',z.object({...VIEW_SELECTION,azimuth_deg:z.number().finite().min(-360).max(360),elevation_deg:z.number().finite().min(-89.9).max(89.9)}).strict(),'cameraorbit']
  ];
  for(const [name,description,inputSchema,method] of tools)server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint:false,destructiveHint:false}},request=>toolCall(async()=>(await connectBridge()).script.exports[method](request)));
}

function registerModelTransformTools(server){
  server.registerTool('get_model_transform',{
    description:'Read STEP model world matrices, tessellated bounds, center and dimensions before choosing machining orientation. Camera rotation does not rotate the part. No images or mutation.',
    inputSchema:z.object({model_id:z.number().int().positive().optional()}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.modeltransforms(request)));
  const common={model_id:z.number().int().positive(),backup_path:z.string().min(1).max(1024)};
  const transforms=[
    ['move_model','move','Translate a STEP model by delta_mm in native WORLD XYZ millimetres. Before CAM only; rejects existing 2D outlines. Saves a new backup and verifies face/edge matrices. Stock and camera stay fixed.',{delta_mm:z.tuple([z.number().finite().min(-10000).max(10000),z.number().finite().min(-10000).max(10000),z.number().finite().min(-10000).max(10000)])}],
    ['rotate_model','rotate','Rotate a STEP model about its bounding-box center, around one WORLD axis in right-handed degrees. Use to orient machining geometry, not the camera. Before CAM/outlines only; new backup and matrix readback required. Reinspect access and stock afterward.',{axis:z.enum(['x','y','z']),degrees:z.number().finite().min(-360).max(360)}],
    ['scale_model','scale','Uniformly scale a STEP model about its bounding-box center by an explicit positive factor. CHANGES all part dimensions including holes/radii; use only when the task permits scaling. Before CAM/outlines only, backed up and verified. Does not resize stock.',{factor:z.number().finite().min(0.01).max(100)}]
  ];
  for(const [name,kind,description,fields] of transforms)server.registerTool(name,{
    description,inputSchema:z.object({...common,...fields}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),api=active.script.exports,args={...request,kind};
    const planned=await api.preflightmodeltransform(args);
    const before=await saveProjectBackup(active,request.backup_path);
    return api.transformmodel({...args,expected_coordinate:before.coordinate,expected_fingerprint:planned.fingerprint});
  }));
}

function registerLayerTransformTools(server){
  const layer_ids=z.array(z.number().int().nonnegative()).min(1).max(100);
  server.registerTool('get_layer_transforms',{
    description:'Read imported 2D layer bounds and object counts in the active setup; detail=full includes per-object world matrices. Applies to Gerber, Excellon and DXF artwork. One file can create several layers. Coordinates are native WORLD XY mm, matching list_objects; camera movement has no effect.',
    inputSchema:z.object({layer_ids:layer_ids.optional(),detail:INSPECTION_DETAIL}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.layertransforms(request)));
  server.registerTool('move_layers',{
    description:'Translate selected whole imported 2D layers together by delta_mm=[world X,world Y], preserving shape and registration. Gerber/Excellon/DXF source files stay unchanged. Before CAM only in 3-axis Top/Bottom; refuses empty/unknown layers and Preview. Requires a NEW .mks backup; verifies every object matrix/bounds and unchanged unselected layers, models and stock. Include all related basic/pad/drill layers when aligning a drawing. Does not centre automatically, rotate, scale or move stock.',
    inputSchema:z.object({layer_ids,delta_mm:z.tuple([z.number().finite().min(-10000).max(10000),z.number().finite().min(-10000).max(10000)]),backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),api=active.script.exports;
    const planned=await api.preflightlayermove(request);
    const before=await saveProjectBackup(active,request.backup_path);
    return api.movelayers({...request,expected_coordinate:before.coordinate,expected_fingerprint:planned.fingerprint});
  }));
  server.registerTool('mirror_layers',{
    description:'Reflect selected whole imported 2D layers together about stock-centre world zero using Studio native Mirror, without copying or rewriting source files. axis=x negates world X; axis=y negates world Y. Z stays unchanged. Gerber/Excellon/DXF supported in active 3-axis Top/Bottom before CAM in any setup, outside Preview. Requires a NEW .mks backup; verifies every object matrix/bounds and unchanged other layers/models/setups. Use list_setups frames and asymmetric features to decide whether reflection is needed; do not apply a physical flip twice. Use move_layers separately for translation.',
    inputSchema:z.object({layer_ids,axis:z.enum(['x','y']),backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),api=active.script.exports;
    const planned=await api.preflightlayermirror(request);
    const before=await saveProjectBackup(active,request.backup_path);
    return api.mirrorlayers({...request,expected_coordinate:before.coordinate,expected_fingerprint:planned.fingerprint});
  }));
}

function registerPathLifecycleTools(server){
  server.registerTool('inspect_stale_scene',{
    description:'Find old coordinate scene contents not registered to any machining side. Reports references that block cleanup; does not move artwork or alter paths.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:true}
  },()=>toolCall(async()=>(await connectBridge()).script.exports.stalescene()));
  server.registerTool('cleanup_stale_scene',{
    description:'Clear ghost artwork from retired scene coordinates only, after a NEW verified backup. Refuses nodes referenced by current layers, models or paths. Preserves registered machining sides and their geometry. Empty retired root containers can remain; save a new review copy afterward. Does not shift artwork or calculate paths.',
    inputSchema:z.object({backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge(),before=await saveProjectBackup(active,request.backup_path);
    return {...await active.script.exports.cleanscene({...request,expected_coordinate:before.coordinate,expected_path_ids:before.paths.map(p=>p.id)}),backup_path:request.backup_path};
  }));
  server.registerTool('rename_toolpath',{
    description:'Change only the operation name in the active setup, including after calculation. Requires a NEW backup_path. Checks settings, path order and generated geometry after the change. Save the renamed project separately.',
    inputSchema:z.object({id:z.string().min(1).max(128),name:z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f]+$/),
      backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const active=await connectBridge();
    const status=await active.script.exports.status();
    if(!status.paths.some(p=>p.id===request.id))throw new Error('Unknown active-setup operation ID');
    const before=await saveProjectBackup(active,request.backup_path);
    const result=await active.script.exports.renamepath({...request,expected_coordinate:before.coordinate,expected_path_ids:before.paths.map(p=>p.id)});
    return {...result,path:summarizePath(result.path),backup_path:request.backup_path};
  }));
  server.registerTool('assign_tool_numbers',{
    description:'Set include_motion_metrics=true and material (exact catalog name) for measured travel, overlap flags, profile checks and suggested trial. Assign consistent project-local tool numbers across all enabled setups: reuse a number for the same cutter ID and geometry; separate different cutters. Requires a NEW backup_path. Changes embedded tool-number metadata without recalculating paths or editing the catalog. Does not export or send a machine job.',
    inputSchema:z.object({backup_path:z.string().min(1).max(1024),include_motion_metrics:z.boolean().optional(),material:material.optional()}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },({include_motion_metrics,material:stockMaterial,...request})=>toolCall(async()=>{
    const active=await connectBridge(),before=await saveProjectBackup(active,request.backup_path);
    const result=await active.script.exports.assigntoolnumbers({...request,expected_coordinate:before.coordinate,expected_path_ids:before.paths.map(p=>p.id)});
    if(include_motion_metrics&&result.ok){
      try{
        const analysis=await reviewTravel(active.script.exports,stockMaterial);
        result.motion=analysis.motion;
        result.travel_review=analysis.review;
      }
      catch(e){result.motion_warning='Numbered. Retry only get_toolpath_geometry. '+e.message;}
    }
    return {...result,paths:result.paths.map(summarizePath),backup_path:request.backup_path};
  }));
  const ids=z.array(z.string().min(1).max(128)).min(1).max(1000);
  for(const [name,kind,method,field,description] of [
    ['delete_toolpaths','delete','deletepaths','ids','Delete explicit operations and their generated meshes through native lifecycle handlers. Requires a NEW backup_path, saved and verified before mutation. Rejected operations should be removed from the review project; hiding does not disable execution.'],
    ['reorder_toolpaths','reorder','reorderpaths','path_ids','Set the actual Studio order within the ACTIVE coordinate using every ID in that coordinate exactly once. Select each setup and reorder separately; do not pass cross-coordinate IDs. Requires a NEW backup_path. Uses native Qt row-move logic; preserves parameters/calculations and verifies order. This changes project order, not just a JSON recommendation.']
  ])server.registerTool(name,{description,inputSchema:z.object({[field]:ids,backup_path:z.string().min(1).max(1024)}).strict(),annotations:{readOnlyHint:false,destructiveHint:kind==='delete',idempotentHint:false}},request=>toolCall(async()=>{
    const active=await connectBridge();
    const plan=await active.script.exports.planpathchange({...request,kind});
    const before=await saveProjectBackup(active,request.backup_path);
    if(before.coordinate!==plan.coordinate||before.paths.length!==plan.expected_path_ids.length||before.paths.some((p,i)=>p.id!==plan.expected_path_ids[i]))throw new Error('Operation list changed before backup; no lifecycle mutation applied');
    const result=await active.script.exports[method]({...request,expected_coordinate:before.coordinate,expected_path_ids:plan.expected_path_ids});
    return {...result,paths:result.paths.map(summarizePath),backup_path:request.backup_path};
  }));
  const visibilityIds=z.array(z.string().min(1).max(128)).max(1000);
  server.registerTool('isolate_toolpaths',{
    description:'Show only requested operations. Supply exactly one of path_ids or visible_path_ids. An empty list hides all toolpath lines. Use set_layers_visibility for drawings. Rotary scope includes every enabled coordinate; ordinary three-axis scope is the active coordinate. Ephemeral display only: does NOT exclude operations from preview or execution. Use explicit simulation path_ids or delete rejected operations for that.',
    inputSchema:z.object({path_ids:visibilityIds.optional(),visible_path_ids:visibilityIds.optional()}).strict()
      .refine(r=>(r.path_ids===undefined)!==(r.visible_path_ids===undefined),'Supply either path_ids or visible_path_ids, never both'),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.isolatepaths({visible_path_ids:request.path_ids??request.visible_path_ids})));
}

async function startNativePreview(api,request){
  simulationCheckpoint=null;
  const preflight=await api.simulationpreflight(request);
  studioEvents.record({kind:'simulation-complexity',...preflight});
  simulationCheckpoint=await captureSimulationCheckpoint(preflight);
  await initializeStockSupport(api,EXECUTABLE);
  await api.simulationexit();
  await api.stockprepare(request);
  return api.simulationstart(request);
}

async function startBatchPreview(api,request){
  if(simulationJob.isPending())throw Error('Studio is already preparing another preview. Inspect simulation_status.');
  let job=await simulationJob.start(async()=>formatToolResult(await startNativePreview(api,request)),{wait_seconds:30});
  while(job.pending)job=await simulationJob.wait(15);
  if(job.result?.isError||!job.result?.structuredContent?.ok)
    throw Error(job.result?.content?.[0]?.text??'Preview preparation failed');
}

function registerWorkflowTools(server){
  const annotations={readOnlyHint:false,destructiveHint:false,idempotentHint:false};
  server.registerTool('prepare_setup',{
    description:'New rectangular 3-axis project, import source STEP and optional same-source-frame tabbed reference, rotate together about a WORLD axis then translate the target by numeric XYZ and align reference. Stock is already in desired orientation. NEW backup_path for current project and NEW placement_backup_path for imported assembly. Returns verified placement, mesh IDs and group IDs. No scaling, CAM or machine action.',
    inputSchema:prepareSetupSchema,annotations
  },request=>toolCall(async()=>prepareSetup(await connectBridge(),request)));
  server.registerTool('create_and_import_boundary',{
    description:'Write NEW DXF with numeric XY, import it once and return new layers, object IDs and measured native-world bounds. Verify placement before use. Bottom flips X.',
    inputSchema:boundarySchema,annotations
  },request=>toolCall(async()=>importBoundary((await connectBridge()).script.exports,request)));
  server.registerTool('simulate_setup',{
    description:'From editor after saving, load optional incoming_stock_path, simulate ordered path_ids, verify completion, export NEW snapshot_path, show material, restore optional camera, capture optional NEW image_path. For repeated blank-rooted work use cache_directory instead of snapshot_path for automatic verified prefix reuse. Optional passage_check inspects critical source-frame cylinders immediately. Inspect completed, live_preview, requires_review. Never rerun startup on a pending result.',
    inputSchema:setupPreviewSchema(CAMERA_STATE),annotations
  },async request=>previewImage(await toolCall(async()=>{
    if(simulationJob.isPending())throw Error('Another preview owns startup. Inspect simulation_status.');
    const api=(await connectBridge()).script.exports;
    await initializeStockSupport(api,EXECUTABLE);
    return setupPreview(api,request,args=>startBatchPreview(api,args),recordSimulationTiming);
  },{tool:'simulate_setup'})));
  server.registerTool('inspect_stock_passages',{
    description:'Check 1–8 intended open cylindrical intervals in a completed native snapshot before transferring stock. Use original STEP XYZ, center_mm in the two remaining axes, numeric diameter and increasing interval_mm. Reports solid planes, partial material or CAD interference and near-axis section PNGs. Do not infer cutting permission.',
    inputSchema:passageSchema,annotations
  },request=>offlineInspectionCall(inspectPassages,request));
  server.registerTool('list_stock_clusters',{
    description:'Page saved clusters.json without voxelization. Set include_telemetry_ids=true for report-wide inspected, uninspected and traced C IDs. Use same view across pages. Default actionable includes all represented members. Use view=all for summaries too. Legacy reports return all. Same analysis only. Rerun after changing stock, scope, source or probes.',
    inputSchema:clusterPageSchema,annotations:{readOnlyHint:true}
  },request=>offlineToolCall(()=>savedClusterPage(request)));
}

function registerSimulationTools(server) {
  server.registerTool('simulation_cache',{
    description:'Optional same-setup simulation checkpoints; ordinary simulation_start remains available. Supply the complete ordered path_ids, immutable source STEP, model_id and cache directory. prepare (outside Preview) validates rolling operation/settings/selected-geometry/generated-output hashes and stock/frame/build/pitch, then stages the longest valid prefix and returns remaining_path_ids. Simulate those in order with existing start/play/seek/status tools. checkpoint with through_path_id exports a witnessed completed prefix/suffix and verifies its cached seed lineage. To checkpoint every operation, repeat exit, prepare, simulate next ID, checkpoint. Each prepare applies to the next simulation in this connection. All-hit returns the snapshot on disk and ordered snapshot_files for offline guides, without starting Preview. Rectangular Top/Bottom only; no cross-setup initial seed, CAM regeneration, eviction or machine action. Full snapshots and reload/startup overhead can outweigh savings for short jobs.',
    inputSchema:simulationCacheSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const api=(await connectBridge()).script.exports;await initializeStockSupport(api,EXECUTABLE);
    return simulationCache(api,request);
  }));
  server.registerTool('compare_simulation_stock',{
    description:'Compare two completed native stock snapshots in the same setup. The later simulation must have loaded the earlier snapshot. Returns removed volume, sampled residual thickness and the source STEP location of the thickest sampled cut. Includes maximum and P95 removed column thickness. Offline unless motion_id is provided with source model_id for a sampled air/cut estimate on a single matching active top-frame flat/ball milling path.',
    inputSchema:stockComparisonSchema,annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true}
  },request=>request.motion_id?toolCall(async()=>{
    const samples=await (await connectBridge()).script.exports.pathgeometry({id:request.motion_id,sample_motion:true,model_id:request.model_id});
    return compareStock(request,samples);
  }):offlineToolCall(()=>compareStock(request)));
  server.registerTool('compare_stock_to_model',{
    description:'Measure the completed cumulative native simulation against the original STEP using a setup-guide plan and explicit source-frame scope. Include units="mm", source_sha256 from the STEP, steps with ordered operation_ids and native_stock.results linking each after_step to snapshot_file. Single unscaled setups can infer missing units and source hash, verified against the native snapshot. Mixed rotary/3-axis plans may set native_stock.combination="independent_stage_intersection" with blank_stage to intersect unseeded per-stage exports. Use absolute paths and a new output directory. Supply explicit tabs from retention as {axis,side,bounds_mm} for virtual release. Returns scoped and finished-part IoU (estimated when attached), separate release status, excess and overcut volumes, surface distance and tolerance coverage, an interactive offline overlay, and the stock_accuracy reference for build_setup_guide. No Studio attachment or machine action.',
    inputSchema:stockAccuracySchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>offlineToolCall(()=>compareStockToModel(request)));
  server.registerTool('simulation_export_stock',{
    description:'Export the current completed native remaining stock to a NEW JSON snapshot and compressed column companion. Capture is automatic for ordinary rectangular 3-axis and cylindrical rotary simulation_start through this bridge; rotary snapshots are export-only (not reloadable). Supply the immutable common source STEP and model_id when multiple STEP models exist; its native model matrix establishes the source frame. Includes exact path IDs, completion, hashes and native geometry. Export before exiting Preview or disconnecting. No machine action.',
    inputSchema:simulationStockSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const api=(await connectBridge()).script.exports;await initializeStockSupport(api,EXECUTABLE);
    return exportSimulationStock(api,request);
  }));
  server.registerTool('simulation_load_stock',{
    description:'Load a saved native stock snapshot for the NEXT simulation in the current project/pose. Exit Preview first. Supply the same immutable source STEP used by export, and the native model_id defining that source coordinate frame. Validates hashes/completion and reorients the same rectangular blank for cardinal poses; changing the native vertical axis conservatively resamples material at its saved pitch. Does not predict cuts or alter CAM. Start the next simulation with the returned pitch, without changing project/stock/pose or disconnecting. Not persisted in .mks.',
    inputSchema:simulationLoadStockSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const api=(await connectBridge()).script.exports;await initializeStockSupport(api,EXECUTABLE);
    return loadSimulationStock(api,request);
  }));
  server.registerTool('simulation_start',{
    description:'Start native Preview in the requested operation order. Returns within wait_seconds (default 5, max 30), with pending/startup details if preparation continues. When pending, poll simulation_status or get_studio_events and never restart. After preparation use simulation_finish for normal playback and optional stock export. Save first to enable guarded restart recovery. Default grid pitch 0.1 mm; finer sampling costs time/memory. Ordinary Top/Bottom 3-axis Preview preserves native setup origins and XYZ; redundant identity rotary commands are removed in memory. Local stock simulation only.',
    inputSchema:z.object({path_ids:z.array(z.string().min(1)).min(1).max(100),grid_pitch_mm:z.union([z.literal(0.1),z.literal(0.05),z.literal(0.025)]).default(0.1),wait_seconds:z.number().min(0).max(30).default(5)}).strict(),annotations:{readOnlyHint:false,destructiveHint:false}
  },async request=>{
    if(recoveringSimulation||activeStudioCall?.tool==='simulate_setup')return formatToolResult({ok:false,error_code:'STUDIO_BUSY',error:'Preview preparation or recovery is in progress'});
    const result=await simulationJob.start(()=>studioCalls.run('simulation_start',()=>toolCall(async()=>{
      return startNativePreview((await connectBridge()).script.exports,request);
    },{tool:'simulation_start'})),request);
    return simulationJobResult(result);
  });
  server.registerTool('simulation_recover',{
    description:'Recover a pending Preview startup outside the blocked native queue. Eligible after 120 seconds without changed native progress, or 10 minutes total. Try close_progress once; a closed dialog is not cancellation. restart_from_checkpoint terminates only this owned pinned Studio process, restarts it and restores the verified clean saved project. Refuses unsaved/changed checkpoints. Does not retry simulation or an eval.',
    inputSchema:z.object({action:z.enum(['close_progress','restart_from_checkpoint'])}).strict(),annotations:{readOnlyHint:false,destructiveHint:true}
  },request=>recoverSimulation(request));
  server.registerTool('simulation_status',{
    description:'Read preview/engine completion. Optional wait_seconds (max 45) polls internally to reduce agent round trips; returns on completion, preview exit or deadline. wait_until selects finished, ready or running. Slider position alone is not completion.',
    inputSchema:z.object({wait_seconds:z.number().finite().min(0).max(45).default(0),wait_until:z.enum(['finished','ready','running']).default('finished')}).strict(),annotations:{readOnlyHint:true}
  },async request=>{
    if(recoveringSimulation)return formatToolResult({ok:true,recovering:true,startup:simulationJob.snapshot()});
    if(simulationJob.isPending())return simulationJobResult(await simulationJob.wait(Math.min(request.wait_seconds,30)));
    if(simulationJob.snapshot()?.state==='failed')return simulationJobResult(await simulationJob.wait());
    return toolCall(async()=>{
      const api=(await connectBridge()).script.exports;
      const state=await waitForSimulation(()=>api.simulationstatus(),request);
      recordSimulationTiming(state);return state;
    });
  });
  server.registerTool('simulation_finish',{
    description:'After simulation_start preparation succeeds on this connection, run the current Preview at 20x if stopped, wait for running, seek the end and check native completion. Supply the same ordered path_ids. Optional export_stock saves a NEW snapshot only on verified completion. If completed=false continue this call without restarting Preview. No machine action.',
    inputSchema:z.object({path_ids:z.array(z.string().min(1)).min(1).max(100),
      wait_seconds:z.number().finite().min(0).max(45).default(45).describe('Total status polling budget, excluding export.'),wait_only:z.boolean().default(false).describe('After seeking, only wait and optionally export.'),
      export_stock:simulationStockSchema.optional()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const api=(await connectBridge()).script.exports;
    const result=await finishSimulation(api,request,async snapshot=>{
      await initializeStockSupport(api,EXECUTABLE);
      return exportSimulationStock(api,snapshot,request.path_ids);
    });
    recordSimulationTiming(result.state);
    return result;
  },{tool:'simulation_finish'}));
  server.registerTool('simulation_set_display',{
    description:'Set existing Preview display checkboxes. For stock critique use material=true, model=false, tool=false, toolpaths=false; texture=false helps see geometry. Does not change simulation or paths. Requires active Preview.',
    inputSchema:z.object({material:z.boolean().optional(),model:z.boolean().optional(),tool:z.boolean().optional(),toolpaths:z.boolean().optional(),texture:z.boolean().optional()}).strict().refine(r=>Object.keys(r).length>0),annotations:{readOnlyHint:false,destructiveHint:false}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.simulationdisplay(request)));
  const definitions = [
    ['simulation_repair_display', 'Repair the known missing-stock rendering binding in the current visible Preview. Enable Display Material first. Display only: does not recalculate, restart playback, edit the project, or prove machining correctness. Repeat after re-entry/recalculation if stock disappears.', z.object({}).strict(), 'simulationrepair'],
    ['simulation_seek', 'Seek native stock simulation. Start playback first; poll engine.finished before reviewing final stock.', z.object({fraction:z.number().finite().min(0).max(1)}).strict(), 'simulationseek'],
    ['simulation_play', 'Set playback state/speed; waits up to 20 seconds for the new preview session to load.', z.object({playing:z.boolean(),speed:z.union([z.literal(1),z.literal(5),z.literal(10),z.literal(20)]).optional()}).strict(), 'simulationplay'],
    ['simulation_exit', 'Exit native stock preview through ordinary Studio cleanup.', z.object({}).strict(), 'simulationexit']
  ];
  for (const [name, description, inputSchema, method] of definitions) {
    server.registerTool(name, {description,inputSchema,annotations:{readOnlyHint:false,destructiveHint:false}},
      request => toolCall(async()=>{
        const api=(await connectBridge()).script.exports;
        if(method==='simulationplay'&&request.playing){
          const state=await waitForSimulation(()=>api.simulationstatus(),{wait_seconds:20,wait_until:'ready'});
          if(!state.active||!state.engine?.session_present||state.engine.pending_load)throw new Error('New preview session is not ready for playback; inspect simulation_status before retrying');
        }
        return api[method](request);
      }));
  }
}

function simulationJobResult({pending,startup,result}){
  if(pending)return formatToolResult({ok:true,pending:true,startup,note:'Preparation still owns the bridge. Poll simulation_status; do not queue mutations or disconnect.'});
  return {...result,structuredContent:{...result?.structuredContent,startup}};
}

function recordSimulationTiming(state){
  const job=simulationJob.snapshot();
  if(!job||job.state!=='completed'||lastCompletedPreviewJob===job.job_id||!simulationReached(state,'finished',state.completion_evidence?.finished_state))return;
  lastCompletedPreviewJob=job.job_id;
  studioEvents.record({kind:'simulation-completion',job_id:job.job_id,path_ids:state.path_ids,
    startup_ms:job.elapsed_ms,total_wall_ms:Date.now()-job.started_ms});
}

async function recoverSimulation({action}){
  if(recoveringSimulation)return formatToolResult({ok:false,error:'Recovery is already in progress'});
  const job=simulationJob.snapshot(),active=bridge;
  if(!simulationJob.isPending()||!active||!job.recovery_eligible)
    return formatToolResult({ok:false,error:'Recovery requires an owned preview startup stalled for 120 seconds or running for 10 minutes',startup:job});
  recoveringSimulation=true;
  try{
    if(action==='close_progress'){
      const close=await active.script.exports.simulationrecover();
      const outcome=await simulationJob.wait(5);
      return formatToolResult({...close,startup:outcome.startup,recovered:!outcome.pending,
        ...(outcome.pending?{next_action:'Preparation remains pending. Restart from the saved checkpoint if available.',checkpoint_available:!!simulationCheckpoint?.available}:{})});
    }
    const recovered=await restartSimulationCheckpoint({checkpoint:simulationCheckpoint,owner:active.session,pid:active.pid,
      executable:EXECUTABLE,expectedHash:SHA256,record:event=>studioEvents.record(event),
      kill:async pid=>(await frida.getLocalDevice()).kill(pid),launch:launchStudio,stillPending:()=>simulationJob.isPending()});
    if((await simulationJob.wait(5)).pending)throw Error('Studio exited but its old RPC has not settled; refusing another bridge attachment');
    const restored=await toolCall(async()=>{
      const api=(await waitForRestartedStudio()).script.exports;
      // Opening a project is a mutation. Attempt it once, after connection readiness.
      const opened=await api.openproject({path:simulationCheckpoint.path});
      if(!opened.ok)throw Error('Studio did not restore the checkpoint');
      const path_count=verifyRestoredPreviewPaths(simulationCheckpoint,(await api.setups()).setups);
      await api.showpathlist();return {ok:true,project:opened.project,path_count};
    },{tool:'simulation_recover'});
    if(!restored.isError)simulationJob.clear();
    return formatToolResult({...recovered,ok:!restored.isError,restoration:restored.structuredContent??restored});
  }catch(error){return formatToolResult({ok:false,error:error.message,startup:simulationJob.snapshot()});}
  finally{recoveringSimulation=false;}
}

async function waitForRestartedStudio(){
  const deadline=Date.now()+20000;let lastError;
  while(Date.now()<deadline){
    try{return await connectBridge();}
    catch(error){lastError=error;await new Promise(resolve=>setTimeout(resolve,500));}
  }
  throw lastError??Error('Studio restart did not initialize');
}

function launchStudio(executable){
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,[],{detached:true,stdio:'ignore'});
    child.once('error',reject);child.once('spawn',()=>{child.unref();resolve(child.pid);});
  });
}

async function createOperation(active,prepared,calculate){
  const api=active.script.exports;
  const result=await api.createpath(prepared);
  if(result.path)result.path=summarizePath(result.path);
  if(!calculate||!result.ok||!result.path)return result;
  if(result.invalidated_path_ids?.length)return {...result,calculated:false,next:'Review invalidated operations first.'};
  const id=result.path.id;
  try{
    activeStudioCall.operation_id=id;
    const generated=await api.generatepath({id});
    if(generated.path)generated.path=summarizePath(generated.path);
    return {...result,...generated,created:true,operation_id:id,calculated:!!generated.ok};
  }catch(error){
    if(active.session.isDetached()||active.script.isDestroyed)throw error;
    return {...result,ok:false,created:true,calculated:false,operation_id:id,
      error:'Inspect the operation before retrying generation. '+error.message};
  }
}

function registerTravelTools(server){
  const trials=trialSession();
  const mutate={readOnlyHint:false,destructiveHint:false,idempotentHint:false};
  server.registerTool('review_toolpath_travel',{
    description:'Review measured displayed travel across all enabled setups. Pass exact material for catalog ratios, layer counts, dominant passes, repeated roughing boundaries and XY box overlap in active setup. Above-blank air estimate is a lower bound. No regeneration.',
    inputSchema:z.object({material}).strict(),annotations:{readOnlyHint:true}
  },q=>toolCall(async()=>reviewTravel((await connectBridge()).script.exports,q.material)));
  server.registerTool('trial_toolpath',{
    description:'Try a different stepDown or stepOverMM on one generated active flat-end layered Relief using exact material profile. Save verified baseline to NEW absolute backup_path .mks. Supply distinct NEW rejected_path .mks. Automatically preserve rejected edits there and restore baseline if generation, reach or travel screen fails. A shorter live candidate needs separate save, validation and cumulative stock review. Keep both paths for revert_toolpath_trial.',
    inputSchema:trialSchema,annotations:mutate
  },q=>toolCall(()=>protection.run(q,active=>trials.start(active,q)),{tool:'generate_toolpath',operation_id:q.id}));
  server.registerTool('revert_toolpath_trial',{
    description:'Reject the active shorter trial after stock inspection. Exit Preview first. Use its exact backup_path and NEW rejected_path. Backs up current project and restores verified baseline project and motion in this connection. For another session or setup use open_project with fresh backup.',
    inputSchema:rollbackSchema,annotations:mutate
  },q=>toolCall(async()=>trials.revert(await connectBridge(),q)));
  server.registerTool('check_toolpath_trial',{
    description:'Compare alternative snapshots like compare_stock_snapshots AND automatically reject an active trial on new deep loss, newly blocked passage, lost release or tab root, or lower IoU. Exit Preview first. Provide the original trial backup_path and unused rejected_path. Use only for the current unchanged candidate. A clean screen still needs physical and local review.',
    inputSchema:trialComparisonSchema.extend(rollbackSchema.shape).strict(),annotations:mutate
  },({backup_path,rejected_path,...request})=>toolCall(async()=>{
    const comparison=await compareTrials(request);
    const regressions=stockRegressions(comparison);
    const outcome=regressions.length?await trials.revert(await connectBridge(),{backup_path,rejected_path},comparison.provenance):
      {ok:true,decision:'pending_local_review'};
    return {...outcome,regressions,comparison};
  }));
  server.registerTool('compare_stock_snapshots',{
    description:'Compare alternative native stock endpoints (absolute baseline_path and candidate_path snapshot JSON, original source_step_path, same final setup, pose, blank and pitch). Supply scope_path, tabs, optional passages and baseline_clusters_path for original cluster window changes. Reads original linked seed files. Returns gross new overcut, recovery, deep loss, excess, release, blocked intervals and first-loss traces. Use one snapshot per operation to identify individual cuts. For consecutive rough-to-finish handoff use compare_simulation_stock.',
    inputSchema:trialComparisonSchema,annotations:{readOnlyHint:true}
  },q=>offlineToolCall(()=>compareTrials(q)));
}

function registerClusterTools(server){
  const annotations={readOnlyHint:false,destructiveHint:false,idempotentHint:false};
  server.registerTool('analyze_stock_clusters',{
    description:'Complete STEP review in one offline pass. Stores up to 64 ranked findings. limit controls response only. Use list_stock_clusters to page the saved report. Same guide plan, original STEP, scope and NEW output directory as compare_stock_to_model. Includes scoped and finished-part IoU (estimated when attached), a separate release check, overlay and guide reference plus ranked 3D regions, local sections, candidate STEP face matches, and a section viewer. Supply tabs as {axis,side,bounds_mm} from the retention report for full-blank virtual release. Optional scaled-source passages use axis, center_mm in the two remaining XYZ axes, diameter_mm and axial interval_mm. Default view=actionable. Telemetry summarizes both IoUs, counts and ranked distributions. triage.inspect_ids is an optional suggestion. Account for required_ids and release separately. Use view=all for every ranked row. Regions can label functional features and known cutter_axis, feed_direction and previous_pass_direction in scaled STEP coordinates. Screen distances are not tolerances. Read stock-clusters.md.',
    inputSchema:stockClusterSchema,annotations
  },request=>offlineToolCall(()=>analyzeStockClusters(request)));
  server.registerTool('inspect_stock_cluster',{
    description:'Read one finding and its three focused section views from an absolute clusters.json report_path and cluster_id such as C001. STEP face indices are not Studio IDs. Offline.',
    inputSchema:clusterSelection,annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>clusterInspectionCall(inspectStockCluster,request));
  server.registerTool('inspect_stock_clusters',{
    description:'Inspect 1–6 selected findings from one clusters.json report_path. Supply distinct cluster_ids. Returns verified section PNGs and findings in request order. STEP face indices are not Studio IDs. Offline.',
    inputSchema:clusterBatch,annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>clusterInspectionCall(inspectStockClusters,request));
  server.registerTool('trace_stock_cluster',{
    description:'Trace local occupancy across the recorded verified setup or operation checkpoints. Supply clusters.json report_path and cluster_id. Returns candidate intervals, not a causal attribution to an operation inside a batch. No replay or attachment.',
    inputSchema:clusterSelection,annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>offlineToolCall(()=>traceStockCluster(request)));
}

function registerStockInspectionTools(server){
  const annotations={readOnlyHint:false,destructiveHint:false,idempotentHint:false};
  server.registerTool('inspect_planar_stock',{
    description:'Offline signed first-material maps for selected planar CAD faces in a completed native snapshot. Supply immutable source STEP, snapshot, NEW output_directory and faces selected by one-based source BRep indices OR an outward source-frame plane (origin_mm, normal). Studio face IDs are different. Optional perpendicular u_direction, uv_bounds_mm, edge_margin_mm, search bounds, depth_step_mm and reporting_distance_mm. Prefer local uv_bounds_mm near the feature. Without pitch_mm, oversized planar maps use a coarser reported overview spacing to fit 250000 map cells and 20 million ray samples per job. Explicit pitch_mm is never changed. Masks actual coplanar faces including holes/recesses. Returns PNGs, full numeric NPZ grids, signed statistics, censoring, multiple material runs, hashes and source frames. A deeper wall may supply a hit; reporting distance is not a tolerance. Rigid source frames only; bounded local queries; no Studio attachment, CAM edits or machine action.',
    inputSchema:planarStockSchema,annotations
  },request=>offlineInspectionCall(inspectPlanarStock,request));
  server.registerTool('inspect_stock_connection',{
    description:'Offline local 3D connectivity in completed native stock. Supply immutable source STEP, snapshot, NEW output_directory and connections with source-frame roi_bounds_mm, disjoint root_bounds_mm and waste_bounds_mm (each min/max XYZ). Optional allowed_boxes_mm union and exclude_boxes_mm restrict the corridor; isolate ONE intended bridge to avoid routes through other tabs. Six-neighbour occupied-cell connectivity returns measured connected/disconnected or unknown when an anchor has no material, a section PNG, full NPZ grid, completion/frame/hash provenance. Optional slice_axis/slice_position_mm affects illustration only. Sampling can miss sub-pitch gaps or ligaments; not a stiffness, tab-thickness or whole-workholding certificate. No Studio attachment or machine action.',
    inputSchema:stockConnectionSchema,annotations
  },request=>offlineInspectionCall(inspectStockConnection,request));
  server.registerTool('inspect_stock_sections',{
    description:'Offline arbitrary-plane sections of completed native stock against its immutable source STEP. Supply snapshot, source_step_path, NEW output_directory and sections with source-frame plane {origin_mm,normal}, optional perpendicular u_direction, and uv_bounds_mm [umin,vmin,umax,vmax]. pitch_mm defaults to native pitch. Computes CAD/native occupancy at the SAME section centres, independently of capped global overlay points. Returns PNGs, full numeric NPZ grids, matching/excess/missing sample counts and sampled planar areas with hashes/frame/endpoint provenance. Zero-thickness sections and tessellated CAD; areas are not error volumes, and finer spacing does not improve native resolution. Rigid source frames only. No Studio attachment, CAM edits or machine action.',
    inputSchema:stockSectionsSchema,annotations
  },request=>offlineInspectionCall(inspectStockSections,request));
}

function registerProjectTools(server,inventory) {
  for(const [name,action,description] of [
    ['propose_workholding','propose_retention','Offline TABS-ONLY proposal when new modeled tabs are needed. Reuse an already accepted tabbed STEP unchanged instead. JSON request: units=mm, immutable model_file/model_sha256/model_scale, stock_bounds_mm, constraints {width_mm,height_mm,extension_mm,root_overlap_mm,min_root_area_mm2,count}, setups [{id,direction,access_windows:[{id,min,max}],cutter_clearance_mm}], optional keepout_boxes and sampling counts. Searches six directions by default. Optional constraints.directions and approaches [{direction,diameter_mm,reach_mm}] control straight cutter access scoring. Checks CAD part roots, group spacing, obstruction, exterior tips and access windows; exports tabs.step, individual tab STEP files and a part-plus-tabs protection reference. Never adds walls, frames, carrier fingers or waste geometry; legacy rail/max_span constraints are rejected. Select all relevant part/tab meshes in CAM. Check cam_ready and issues; strength and actual waste contact remain unverified. Read planning.md. No Studio attachment or machine action.']]){
    server.registerTool(name,{description,inputSchema:planningSchema,annotations:{readOnlyHint:false,destructiveHint:false}},
      async request=>{
        try{
          const result=await runPlanning(action,request),formatted=formatToolResult(result);
          const preview=result.artifacts?.preview;
          return preview?{...formatted,content:[...formatted.content,{type:'image',mimeType:'image/png',data:(await readFile(preview)).toString('base64')}]}:formatted;
        }catch(error){return {isError:true,content:[{type:'text',text:error.message}]};}
      });
  }
  const inputPath = z.object({path: z.string().min(1).max(1024)}).strict();
  server.registerTool('build_setup_guide',{
    description:'Build a NEW standalone HTML guide offline. Plan before CAM; call this once at the end after simulation critique and final inspection records. Supply placement_model_file, placement_model_scale, source_sha256, fixture_mesh_file and rigid per-step CAM/fixture poses with stock_mm and contacts. native_stock.results accepts {after_step,snapshot_file} or {after_step,snapshot_files:[ordered checkpoint manifests]}. Validates exact setup operation coverage, each witnessed endpoint, source/payload hashes and verified seed lineage across checkpoints and setups (or, with combination="independent_stage_intersection" and blank_stage, unseeded per-stage exports whose preview blanks enclose the physical blank); no full replay required. Use simulation_cache prepare to validate current CAM fingerprints before reusing its snapshot_files. Optional display_pitch_mm defaults to 0.2. The builder adds incoming/result/lift/re-seat views and a wireframe target toggle. For actual PNG captures supply native_evidence:{inspection_file,path_ids} with exact ordered inspection IDs. Optional presentation.actions accepts only seat/result/lift/manual keys with arrays of up to 3 strings of 1–140 characters each. Keep scope explicit and retain reorientation adjustments in snapshot scope. Read references/native-stock.md and manual-setups.md. Legacy predicted access_stock is rejected by MCP. PCB stages use pcb_stock and references/pcb-guide.md for artwork, coating, pad/via demasking, drilling and tabs; coating is illustrated, not simulated. Shared HTML/CSS/JS only: supply data/assets, never a custom page. Optional sequence_path binds existing stage meshes only. Python required; STEP uses build123d. No machine connection or physical fixture certificate.',

    inputSchema:setupGuideSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>offlineToolCall(()=>buildSetupGuide(request)));
  server.registerTool('extract_planar_boundaries',{
    description:'Export STEP BRep face wires as a NEW world-XY DXF. Choose world_plane_z_mm to find horizontal faces AFTER applying the actual mesh world_matrix_column_major (supports reorientation and uniform positive scale), or legacy plane_z_mm for a SOURCE-Z plane. Heights are coordinates, not stock depths; choose exactly one. Horizontal tolerance 0.001 mm. Preserves curves and named outer/inner loop roles. Optional source_face_indices are returned BRep indices, never Studio face IDs. Requires Python/build123d; no Studio attachment or automatic import. Verify imported IDs/bounds.',
    inputSchema:outlineSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>offlineToolCall(()=>extractPlanarBoundaries(request)));
  server.registerTool('create_machining_boundary', {
    description:'Write a NEW closed millimetre DXF. Use numeric XY pairs. Example shape {"kind":"rectangle","min":[-5,-3],"max":[5,3]} or {"kind":"circle","center":[0,0],"radius":3}. Polygons take points. Only import the returned path after successful creation. Import interprets XY in the active machining setup: Bottom setup X=-native-world X, Y=world Y. Use active-setup feature bounds, or convert native-world bounds before authoring; list_objects returns native-world bounds after import. Does not attach or import automatically. Verify placement before using vector IDs in Relief boundary_object_ids with bounding=2, bound_offset=0, toolcontainment=2. Centre containment only; no depth clamp or rest machining.',
    inputSchema:boundarySchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>offlineToolCall(()=>createMachiningBoundary(request)));
  server.registerTool('list_features', {
    description:'Start geometry inspection with detail=table, limit=100. Reuse snapshot_id on consecutive list_features pages and exact detail queries for this frozen scan. Omit for fresh data. Any other tool invalidates it. Each feature_tables entry pairs columns with rows, page_index preserves order. Summary/full return up to 50 records, table up to 100. Requested limits up to 250 are capped. Follow next_offset. Returns paginated IDs, active-setup bounds/orientation, hole dimensions/access, kind counts and shared status_reasons (rows reference reason_index). approach_summary groups all concave cylindrical records in the selected model by active-setup axis, including off-page records, to identify alternative-orientation planning needs; counts are surface records, not physical holes. Summary numbers are rounded to 0.001 mm; fetch detail=full plus selected feature_ids for cutting dimensions/ambiguity. Follow next_offset for coverage. Missing explicit operation association does not mean unmachined; inference is not exact topology or stock proof.',
    inputSchema:z.object({...PAGE_FIELDS,limit:z.number().int().min(1).max(250).default(25),detail:z.enum(['table','summary','full']).default('summary'),snapshot_id:z.string().uuid().optional(),model_id:z.number().int().optional(),feature_ids:z.array(z.string().min(1).max(256)).min(1).max(50).optional()}).strict(),annotations:{readOnlyHint:false,destructiveHint:false}
  },request=>toolCall(async()=>inventory.read(request)));
  server.registerTool('fit_isometric_view', {
    description:'Set Studio native isometric camera and fit visible eligible geometry. Changes only the view; no mouse/keyboard input.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },()=>toolCall(async()=>(await connectBridge()).script.exports.fitisometric()));
  server.registerTool('frame_model_faces', {
    description:'Frame selected native model faces; defaults to isometric, with optional top/bottom/side preset and path_ids to include generated output. Works in model/preview views. Camera only, no UI input.',
    inputSchema:z.object({...VIEW_SELECTION,object_id:z.string().min(1),face_ids:z.array(z.number().int().positive()).min(1).max(1000),preset:CAMERA_PRESET.default('isometric')}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.framefaces(request)));
  server.registerTool('get_toolpath_geometry', {
    description:'Inspect owned output for id: vertex counts, bounds and missing IDs. Optional include_motion_metrics adds displayed line-segment length and a labelled nominal milling-feed time proxy, not actual cycle time. Omit id for a compact report across all enabled setups; with metrics it includes total length, operation shares and the five longest IDs. Missing/uncalculated output makes totals incomplete. Does not classify cutting/linking/rapid moves or prove machining coverage.',
    inputSchema:z.object({id:z.string().min(1).max(128).optional(),include_motion_metrics:z.boolean().default(false)}).strict(),annotations:{readOnlyHint:true,destructiveHint:false}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.pathgeometry(request)));
  server.registerTool('open_project', {
    description:'Open a local .mks natively. Replacing an open project requires backup_path: saves a new backup and verifies it before native reset. No GUI input.',
    inputSchema:z.object({path:z.string().min(1).max(1024),backup_path:z.string().min(1).max(1024).optional()}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}
  },request=>toolCall(async()=>{
    const path=await resolveProjectInput(request.path);
    const active=await connectBridge();
    if(request.backup_path)await backupAndResetProject(active,request.backup_path);
    return {...await active.script.exports.openproject({path}),...(request.backup_path?{backup_path:request.backup_path}:{})};
  }));
  server.registerTool('set_toolpath_visibility', {
    description:'Show/hide generated path geometry by tool index through native display logic. Rotary IDs may belong to any enabled coordinate; ordinary three-axis IDs must be active. Ephemeral display only; does not change saved operation showstate or geometry.',
    inputSchema:z.object({id:z.string().min(1).max(128),visible:z.boolean(),tool_indices:z.array(z.number().int().nonnegative()).min(1).max(100).optional()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.pathvisibility(request)));
  server.registerTool('capture_viewport', {
    description: 'Capture the current native 3D viewport to a new PNG path. Optionally supply ONE of camera (get_camera_state.camera), view (set_camera_view arguments), or orbit (orbit_camera arguments) to frame and capture in one call. Returns the applied view and image.',
    inputSchema: inputPath.extend({
      camera:CAMERA_STATE.optional(),
      view:z.object({...VIEW_SELECTION,preset:CAMERA_PRESET.default('isometric')}).strict().optional(),
      orbit:z.object({...VIEW_SELECTION,azimuth_deg:z.number().finite().min(-360).max(360),elevation_deg:z.number().finite().min(-89.9).max(89.9)}).strict().optional()
    }).strict().refine(q=>[q.camera,q.view,q.orbit].filter(Boolean).length<=1,'Choose only one camera, view or orbit'), annotations: {readOnlyHint: false, destructiveHint: false}
  }, async request => {
    const result = await toolCall(async () => {
      if (!isAbsolute(request.path) || extname(request.path).toLowerCase() !== '.png') throw new Error('Expected absolute PNG output path');
      try {await access(request.path); throw new Error('Refusing to overwrite an existing image');}
      catch (error) {if (error.code !== 'ENOENT') throw error;}
      await mkdir(dirname(request.path), {recursive:true});
      const api=(await connectBridge()).script.exports;
      const frame=request.camera?await api.camerarestore({camera:request.camera}):
        request.view?await api.cameraview(request.view):
        request.orbit?await api.cameraorbit(request.orbit):null;
      if(frame?.ok===false)return frame;
      const image=await api.captureviewport({path:request.path});
      return frame?{...image,frame}:image;
    });
    if (result.isError) return result;
    return {...result, content:[...result.content, {type:'image', mimeType:'image/png', data:(await readFile(request.path)).toString('base64')}]};
  });
  server.registerTool('highlight_toolpath_selection', {
    description: 'Highlight an operation\'s saved model/face selections using Studio native selection logic. Does not edit geometry or calculate.',
    inputSchema: z.object({id:z.string().min(1).max(128)}).strict(), annotations:{readOnlyHint:false,destructiveHint:false}
  }, request => toolCall(async () => (await connectBridge()).script.exports.highlightpath(request)));
  server.registerTool('show_toolpath_list', {
    description: 'Leave the setup wizard for the native toolpath list without generating or changing operations. Marks the project view mode dirty; save to retain it after reopening.',
    inputSchema: z.object({}).strict(), annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true}
  }, () => toolCall(async () => (await connectBridge()).script.exports.showpathlist()));
  server.registerTool('list_models', {
    description: 'Read imported native 3D model metadata and scene group IDs. Does not select faces or calculate paths.',
    inputSchema: z.object({}).strict(), annotations: {readOnlyHint: false, destructiveHint: false}
  }, () => toolCall(async () => (await connectBridge()).script.exports.models()));
  server.registerTool('list_model_faces', {
    description: 'Paginated face inspection. Prefer mesh_id and face_ids from list_features to avoid a full model dump. Summary gives face IDs/types/bounds; detail=full returns fitted source-space surfaces with mesh world transforms. face_ids requires mesh_id because IDs are mesh-local. Tessellation inference, not exact CAD BRep.',
    inputSchema: z.object({...PAGE_FIELDS,detail:INSPECTION_DETAIL,model_id:z.number().int().optional(),mesh_id:z.string().min(1).max(128).optional(),face_ids:z.array(z.number().int().positive()).min(1).max(50).optional()}).strict().refine(v=>!v.face_ids||v.mesh_id,{message:'face_ids requires mesh_id'}), annotations: {readOnlyHint: false, destructiveHint: false}
  }, request => toolCall(async () => modelFacePage(await(await connectBridge()).script.exports.modelobjects({model_id:request.model_id,machining_frame:true}),request)));
  server.registerTool('configure_stock', {
    description: 'Set rectangular stock (length,width,height; default shape) or cylindrical stock (shape:cylindrical,length,diameter) in mm. Synchronizes and verifies native shape and dimensions. Requires no CAM in any setup and no Preview. Cylinders run along native X; this does not enable rotary machining or move the model. Check get_studio_state before CAM.',
    inputSchema: STOCK_SCHEMA, annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true}
  }, request => toolCall(async () => (await connectBridge()).script.exports.configurestock(request)));
  server.registerTool('set_layer_visibility', {
    description: 'Show or hide an imported layer through native metadata and scene functions. Does not change its geometry or toolpath selections.',
    inputSchema: z.object({layer_id: z.number().int(), visible: z.boolean()}).strict(),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true}
  }, request => toolCall(async () => (await connectBridge()).script.exports.layervisibility(request)));
  server.registerTool('set_layers_visibility', {
    description: 'Show or hide several drawing layers together in the active setup. Use distinct layer_ids from list_layers or list_objects and one visible flag. For toolpaths use isolate_toolpaths instead. Checks IDs first. If a native edit fails, inspect the partial result before retrying.',
    inputSchema: z.object({layer_ids: z.array(z.number().int().nonnegative()).min(1).max(100), visible: z.boolean()}).strict(),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true}
  }, request => toolCall(async () => (await connectBridge()).script.exports.layersvisibility(request)));
  server.registerTool('set_model_visibility', {
    description:'Show or hide an imported/native model using Studio visibility logic. Hidden models may be excluded by CAM; use explicitly when a helper solid must not act as target geometry.',
    inputSchema:z.object({model_id:z.number().int(),visible:z.boolean()}).strict(),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
  },request=>toolCall(async()=>(await connectBridge()).script.exports.modelvisibility(request)));
  server.registerTool('generate_toolpath', {
    description: 'Calculate a fresh supported 2D/3D/rotary operation. Returns motion_review comparing actual setup depth with request and flute. Resolve requires_review before dependent work. Returns generated_geometry; ok requires native success and owned nonempty output. Known single-OK intersection errors are logged and acknowledged automatically but return STUDIO_CALCULATION_DIALOG, never success. While running, use get_studio_events for cached dialog/busy information, not another generation or queued mutation. Repairs legacy Relief group targets. Explicit regenerate=true permits native cleanup/recalculation for supported 2D contours/pockets/drills and 3D relief/pocket/drill/model outer contour/rotary carving; preserves the operation ID/settings. Pocket3D below stock returns breakthrough with actual depth and one_step_short. BREAKTHROUGH_DEPTH means motion may exist but the depth check failed. Inspect before revising. Drill3d reports nominal versus effective tip depth. Local calculation only; never exports or sends a machine job.',
    inputSchema: z.object({id: z.string().min(1).max(128), regenerate: z.boolean().optional()}).strict(),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false}
  }, request => toolCall(()=>protection.run(request,async active=>{
    const result = await active.script.exports.generatepath(request);
    if (result.path) result.path = summarizePath(result.path);
    return result;
  }),{tool:'generate_toolpath',operation_id:request.id}));
  server.registerTool('list_objects', {
    description: 'Enumerate selectable imported 2D shapes by layer, with native IDs and world-coordinate bounds in mm. Includes hidden imported layers.',
    inputSchema: z.object({layer_id: z.number().int().optional()}).strict(), annotations: {readOnlyHint: false, destructiveHint: false}
  }, request => toolCall(async () => (await connectBridge()).script.exports.objects(request)));
  server.registerTool('list_layers', {
    description: 'List imported layers and their native group IDs in the active coordinate.',
    inputSchema: z.object({}).strict(), annotations: {readOnlyHint: false, destructiveHint: false}
  }, () => toolCall(async () => (await connectBridge()).script.exports.layers()));
  server.registerTool('new_project', {
    description: 'Create a blank Custom 3-Axis project, or machining_mode:rotary for native X-axis rotary carving with cylindrical stock. Rotary uses Studio 4-axis origin and its fixed axis, not arbitrary indexed setups. Replacing an open document requires a new backup_path. No physical machine actions.',
    inputSchema: z.object({name:z.string().trim().min(1).max(100),stock:STOCK_SCHEMA,machining_mode:z.enum(['three_axis','rotary']).optional(),backup_path:z.string().min(1).max(1024).optional()}).strict().refine(v=>v.machining_mode!=='rotary'||v.stock.shape==='cylindrical',{message:'Rotary projects require cylindrical stock'}), annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false}
  }, request => toolCall(async () => {
    const active=await connectBridge();
      const backup=request.backup_path?await backupAndResetProject(active,request.backup_path):{};
      return {...await active.script.exports.newproject(request),...backup};
  }));
  server.registerTool('import_file', {
    description: 'Import a local Gerber (.gbr), Excellon drill (.drl), DXF, STL mesh, or STEP (.step/.stp) into the active native project. Returns newly created layers/models. Inspect STL dimensions after import. STEP-specific face and stock workflows still require STEP. Never automatically retry an import.',
    inputSchema: inputPath, annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false}
  }, request => toolCall(async () => {
    const path = await realpath(request.path);
    if (!['.gbr', '.drl', '.dxf', '.step', '.stp', '.stl'].includes(extname(path).toLowerCase()) || !(await stat(path)).isFile()) {
      throw new Error('Expected an existing Gerber, drill, DXF, STL, or STEP file');
    }
    return (await connectBridge()).script.exports.importfile({path});
  }));
  server.registerTool('save_project', {
    description: 'Save through the ordinary queued native Save action to a NEW .mks path; await completion and inspect stages with get_studio_events if slow. Refuses to overwrite an existing file.',
    inputSchema: inputPath.extend({show_toolpath_list:z.boolean().optional().describe('Show native operation list before saving in the editor.')}),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false}
  }, ({show_toolpath_list,...request}) => toolCall(async () => {
    if (!isAbsolute(request.path) || extname(request.path).toLowerCase() !== '.mks') throw new Error('Expected an absolute .mks output path');
    try { await access(request.path); throw new Error('Refusing to overwrite an existing project'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await mkdir(dirname(request.path), {recursive: true});
    const api=(await connectBridge()).script.exports;
    if(show_toolpath_list&&!(await api.showpathlist()).ok)throw Error('Could not show toolpath list before save');
    const result = await api.saveproject(request);
    if (!(await stat(request.path)).isFile()) throw new Error('Studio did not produce the output file');
    try{
      await captureSavedProjectMetrics(process.env.MAKERA_SAVE_METRICS_DIR,request.path,
        async()=> (await connectBridge()).script.exports.pathgeometry({include_motion_metrics:true}));
    }catch(error){console.error('Saved project metrics unavailable: '+error.message);}
    return result;
  }));
}

function registerLibraryTools(server) {
  server.registerTool('list_tools', {
    description: 'Compact paginated cutter search. Filter cutter_type, diameter_mm (default tolerance 0.01 mm), min_reach_mm (catalog flute length), material substring and optional name query. Unknown dimensions are null; minimum-reach searches exclude unknown reach and report its count. No full material profiles in this response; use get_tool_details for selected tool/profile IDs and cutting parameters.',
    inputSchema: z.object({query:z.string().max(100).default(''),cutter_type:z.enum(['ball_nose','flat_end','chamfer','engraving','drill','thread','ball_engraving']).optional(),
      diameter_mm:z.number().finite().positive().optional(),diameter_tolerance_mm:z.number().finite().nonnegative().default(0.01),
      min_reach_mm:z.number().finite().positive().optional().describe('Minimum flute length. For a milled through-hole use stock height + breakthrough (22 + 0.5 = 22.5 mm), independent of startDepth.'),material:z.string().trim().min(1).max(100).optional(),
      offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(50).default(10)}).strict(),
    annotations: {readOnlyHint: true}
  }, request => toolCall(async () => searchTools(request)));
  server.registerTool('get_tool_details',{
    description:'Fetch one selected catalog cutter with explicit nulls for unknown dimensions and paginated material profiles including profile IDs, feeds/speeds and step-down/step-over. Filter material substring or exact tool_property_id. No material is implicitly chosen; use the returned profile ID when creating operations. Catalog is read-only.',
    inputSchema:z.object({tool_id:z.string().min(1).max(128),material:z.string().trim().min(1).max(100).optional(),tool_property_id:z.string().min(1).max(128).optional(),
      offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(50).default(10)}).strict(),annotations:{readOnlyHint:true}
  },request=>toolCall(async()=>getToolDetails(request.tool_id,request)));
  server.registerTool('get_pcb_profile', {
    description: 'Read the external PCB workflow profile configured by MAKERA_PCB_PROFILE.',
    inputSchema: z.object({}).strict(), annotations: {readOnlyHint: true}
  }, () => toolCall(loadPcbProfile));
}

async function preparePathRequest(request,updating=false) {
  const profile = request.profile ? (await loadPcbProfile()).operations[request.profile] : null;
  if (profile && request.kind && profile.kind !== request.kind) throw new Error('Profile kind does not match the requested operation');
  if (request.tool_from_path_id && (request.tool_id || profile)) throw new Error('Choose either a profile/catalog tool or an existing path tool');
  const parameters = request.parameters ?? (profile ? {startDepth: profile.depth.startDepth, endDepth: profile.depth.endDepth} : null);
  if (!parameters) {
    const keys=['id','name','clear_generated','settings'];
    if(updating&&Object.keys(request).every(key=>keys.includes(key))&&Object.keys(request.settings??{}).length)
      return {...request,preserve_depths:true};
    throw new Error('Supply parameters with endDepth or a PCB profile. Use rename_toolpath for a name-only change.');
  }
  let tool = request.tool_id ? getTool(request.tool_id, {property_id: request.tool_property_id}) : profile?.tool;
  if(request.planned_drill)tool=preparePlannedDrill({...request,parameters},tool);
  if(request.planned_mill)tool=preparePlannedMill({...request,parameters},tool);
  return {...request, parameters, profile_kind: profile?.kind,
    settings: {...profile?.settings, ...request.settings}, ...(tool ? {tool} : {})};
}

async function offlineToolCall(run){
  try{return formatToolResult(await run());}
  catch(error){return {isError:true,content:[{type:'text',text:error.message}]};}
}

async function offlineInspectionCall(inspect,request){
  const formatted=await offlineToolCall(()=>inspect(request));
  if(formatted.isError)return formatted;
  try{
    const content=[...formatted.content];
    for(const file of formatted.structuredContent.figures.slice(0,1)){
      const buffer=await readFile(file);
      content.push({type:'image',mimeType:'image/png',data:buffer.toString('base64')});
    }
    return {...formatted,content};
  }catch(error){return {isError:true,content:[{type:'text',text:'Inspection PNG could not be read: '+error.message}]};}
}

async function clusterInspectionCall(inspect,request){
  const images=[];
  const formatted=await offlineToolCall(()=>inspect(request,images));
  if(formatted.isError)return formatted;
  return {...formatted,content:[...formatted.content,...images]};
}

function toolCall(run,context={}) {
  if(recoveringSimulation&&context.tool!=='simulation_recover')return Promise.resolve(formatToolResult({ok:false,error_code:'STUDIO_BUSY',error:'Preview recovery owns Studio; wait for its result.'}));
  if(['simulation_start','simulate_setup'].includes(activeStudioCall?.tool))return Promise.resolve(formatToolResult({ok:false,error_code:'STUDIO_BUSY',
    error:'Preview preparation owns the bridge. Use simulation_status, get_studio_events or simulation_recover; do not queue mutations.',startup:simulationJob.snapshot()}));
  if(activeStudioCall?.tool==='generate_toolpath')return Promise.resolve(formatToolResult({ok:false,error_code:'STUDIO_BUSY',
    error:'A native calculation is still running. Read get_studio_events for dialogs; do not retry generation or queue mutations.',
    active_call:activeStudioCall,open_dialogs:studioEvents.read().open_dialogs}));
  studioCalls.queue();
  return serialized(async () => {
    studioCalls.start();
    activeStudioCall=context.tool?{...context,started_at:new Date().toISOString()}:null;
    try {
      const result = await run();
      if(result.dialog_events?.length){await studioEvents.flush();const log=studioEvents.read();result.studio_event_log={path:log.event_log_path,error:log.log_error};}
      return formatToolResult(result);
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }finally{activeStudioCall=null;}
  });
}

function formatToolResult(result){return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result,...(result.ok===false?{isError:true}:{})};}

function serialized(run) {
  const result = tail.then(run);
  tail = result.catch(() => {});
  return result;
}

export async function withDebugBridge(run, extraSource = '', {onMessage} = {}) {
  try { return await run((await connectBridge(extraSource, onMessage)).script.exports); }
  finally { await disconnectBridge(); }
}

async function connectBridge(extraSource = '', onMessage, expectedPid) {
  if (bridge) return bridge;
  if (!EXECUTABLE || !isAbsolute(EXECUTABLE)) throw new Error('Set MAKERA_STUDIO_EXE to the absolute path of the supported MakeraStudio.exe');
  const hash = createHash('sha256').update(await readFile(EXECUTABLE)).digest('hex');
  if (hash !== SHA256) throw new Error('Studio build changed: native offsets must be revalidated before attaching');
  const device = await frida.getLocalDevice();
  const matches = (await device.enumerateProcesses()).filter(item => item.name.toLowerCase() === 'makerastudio.exe');
  if (matches.length !== 1) throw new Error(`Expected one running MakeraStudio.exe; found ${matches.length}`);
  if(expectedPid&&matches[0].pid!==expectedPid)throw Error('Studio changed during recovery');
  const release = await acquireBridgeLock(matches[0].pid);
  let session, script;
  try {
    session = await device.attach(matches[0].pid);
    const source = await readFile(new URL('./bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./project-bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./model-bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./face-geometry.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./viewport-bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./camera-controls.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./inspection-bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-bridge.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-startup.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-preview.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-display.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-stock.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./simulation-cache.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./path-geometry.js', import.meta.url), 'utf8') + '\n' +
      (await readFile(new URL('./dialog-policy.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')+'\n'+
      await readFile(new URL('./dialog-bridge.js',import.meta.url),'utf8')+'\n'+
      await readFile(new URL('./save-bridge.js',import.meta.url),'utf8')+'\n'+
      await readFile(new URL('./contour-tabs.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./model-contour.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./setups.js', import.meta.url), 'utf8') + '\n' +
      'const {groupCoaxialCylinderFaces,validateIndexedDrillGeometry,validateOpposedDrillOverlap}=(()=>{\n'+
      (await readFile(new URL('./indexed-hole-planning.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')+
      '\nreturn {groupCoaxialCylinderFaces,validateIndexedDrillGeometry,validateOpposedDrillOverlap};})();\n'+
      await readFile(new URL('./indexed-holes.js',import.meta.url),'utf8')+'\n'+
      await readFile(new URL('./scene-lifecycle.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./path-lifecycle.js', import.meta.url), 'utf8') + '\n' +
      (await readFile(new URL('./model-transform-math.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')+'\n'+
      await readFile(new URL('./model-transforms.js',import.meta.url),'utf8')+'\n'+
      await readFile(new URL('./layer-transforms.js',import.meta.url),'utf8')+'\n'+
      await readFile(new URL('./hole-features.js', import.meta.url), 'utf8') + '\n' +
      await readFile(new URL('./relief-targets.js', import.meta.url), 'utf8') + '\n' +
      (await readFile(new URL('./tool-numbers.mjs', import.meta.url), 'utf8')).replace(/^export /gm,'') + '\n' + extraSource+'\ninstallStudioDialogObserver();installStudioSaveObserver();observeSimulationStartup();';
    script = await session.createScript(source, { name: 'makera-native-bridge' });
    script.message.connect(message => {
      onMessage?.(message);
      if (message.type === 'error') console.error('Native bridge:', message.description);
      if(message.type==='send'&&message.payload?.kind==='studio-dialog')studioEvents.record({...message.payload.event,pid:matches[0].pid});
      if(message.type==='send'&&message.payload?.kind==='bridge-stage'){studioCalls.nativeStage(message.payload.stage);simulationJob.update(message.payload.stage);}
    });
    await script.load();
    const status = await script.exports.status();
    if ((await realpath(status.executable)).toLowerCase() !== (await realpath(EXECUTABLE)).toLowerCase()) {
      throw new Error('Attached executable path differs from the validated target');
    }
    bridge = { session, script, release, pid:matches[0].pid, reportStage: stage=>studioCalls.stage(stage) };
    session.detached.connect(reason => {
      if(bridge?.session===session){
        studioEvents.record({kind:'studio-detach',phase:'unexpected',reason,pid:bridge.pid,
          tool:activeStudioCall?.tool,operation_id:activeStudioCall?.operation_id});
        bridge=null;
        simulationCheckpoint=null;
        lastCompletedPreviewJob=null;
      }
      void release().catch(error=>console.error(error.message));
    });
    return bridge;
  } catch (error) {
    if (script && !script.isDestroyed) await script.unload();
    if (session) await session.detach();
    await release();
    throw error;
  }
}

function summarizePath(path) {
  const generated=path.emPathState!==0||Object.keys(path.gcodemeshuuidmap??{}).length>0;
  const replace=generated&&![6,7,8,11].includes(path.type);
  return { id: path.id, name: path.pathName, type: path.type, depth: path.depth,
    motion_review:path.motion_review,
    settings_edit:replace?'replace_after_backup':generated?'clear_generated_required':'check_operation_support',
    ...(path.type===8?{effective_end_depth_mm:path.depth.endDepth+(path.endOffset??0)}:{}),
    ...(path.generated_geometry?{generated_output:{present:path.generated_geometry.generated_geometry_present,vertex_count:path.generated_geometry.meshes.reduce((n,m)=>n+m.vertex_count,0),missing_generated_ids:path.generated_geometry.missing_generated_ids,
      ...(path.generated_geometry.breakthrough?{breakthrough:path.generated_geometry.breakthrough}:{})}}:{}),
    ...(path.type===10?{effective_tip_depth_mm:path.depth.endDepth+path.offset,effective_engagement_mm:path.depth.endDepth+path.offset-path.depth.startDepth,requires_cleared_entry_plane:true}:{}),
    selected_object_ids: path.selectedmeshes, object_count: path.nSelectObjCount,
    selected_faces: path.stepmesh_face_selection_map,
    calculation_state: path.emPathState,
    settings: Object.fromEntries(Object.entries(path).filter(([key]) => !['id','pathName','type','depth','selectedmeshes','nSelectObjCount','emPathState','tools','gcodemeshuuidmap','stepmesh_face_selection_map','generated_geometry'].includes(key))),
    tools: path.tools.map(tool => ({ id: tool.id, name: tool.toolName, number: tool.toolNumber,
      diameter: tool.diameter, feedrate: tool.feedrate, plungeFeedrate: tool.plungeFeedrate,
      tipDiameter: tool.tipDiameter, halfAngle: tool.halfAngle, angle:tool.angle, type: tool.toolType,
      fluteLength:tool.fluteLength,shoulderLength:tool.shoulderLength,stickoutLength:tool.stickoutLength,planned:tool.id?.startsWith('planned-')||tool.toolName?.startsWith('PLANNED - '),
      spindleSpeed: tool.spindleSpeed, stepDown: tool.stepDown, stepOverMM: tool.stepOverMM, stepOver: tool.stepOver })) };
}

async function disconnectBridge() {
  const active = bridge;
  if (!active) return;
  if (active.session.isDetached()) throw new Error('Studio bridge detached before verified shutdown; restart Studio');
  await waitForSafeBridgeShutdown(active.script);
  bridge = null;
  try { await active.script.unload(); }
  finally { try { if (!active.session.isDetached()) await active.session.detach(); } finally { await active.release(); } }
}

async function waitForSafeBridgeShutdown(script) {
  const deadline = Date.now() + 30000;
  while (true) {
    if (script.isDestroyed) throw new Error('Studio bridge script was destroyed before safe shutdown; restart Studio');
    try { await script.exports.shutdown(); return; }
    catch (error) {
      if (!error.message.includes('native bridge cannot detach yet') || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

if (process.argv[1] && (await realpath(process.argv[1])) === (await realpath(fileURLToPath(import.meta.url)))) await main();
