// Automatic count placement on an outline and readback of Studio tab records.
function validateContourTabs(request, tool, stockHeight) {
  if (request.tabs === undefined) return;
  if (!['contour','contour3d'].includes(request.kind)) throw new Error('Tabs require a contour');
  if (request.tabs === false) return;
  const t = request.tabs;
  if (request.object_ids.length !== 1 || tool?.toolType !== 1) throw new Error('Tabs require one contour outline and a flat endmill');
  if (!t || Object.keys(t).some(k => !['count','width_mm','height_mm'].includes(k)) ||
      !Number.isInteger(t.count) || t.count < 2 || t.count > 32 ||
      !Number.isFinite(t.width_mm) || t.width_mm <= 0 || t.width_mm > 50 ||
      !Number.isFinite(t.height_mm) || t.height_mm <= 0 || t.height_mm >= request.parameters.endDepth - (request.parameters.startDepth ?? 0)) {
    throw new Error('Tabs need count 2..32, positive width up to 50 mm, and height smaller than the cutting depth span');
  }
  if (t.height_mm <= Math.max(0, request.parameters.endDepth - stockHeight)) throw new Error('Breakthrough would consume the entire tab; increase height or reduce permitted breakthrough');
}

function applyContourTabs(path, tabs, preserve = false) {
  if (tabs === undefined && preserve) return;
  if (!tabs) {
    path.tab = {...path.tab,supportTabs:0,tabsAutoNums:0};
    path.support_tab_list = [];
    path.supportmeshesuuid = [];
    return;
  }
  path.tab = {supportTabs:1, tabsLayout:1, tabsShape:0, tabsAutoNums:tabs.count,
    tabsDistance:30, tabsWidth:tabs.width_mm, tabsHeight:tabs.height_mm};
  path.support_tab_list = [];
  path.supportmeshesuuid = [];
}

function readContourTabs(request) {
  const path = readPath(locatePath(request.id));
  if (![1,8].includes(path.type)) throw new Error('Tab inspection requires a 2D or 3D contour');
  return summarizeContourTabs(path, readStatus().project.stock_mm.height);
}

function summarizeContourTabs(path, stockHeight) {
  const tab = path.tab ?? {}, manual = tab.supportTabs === 2, enabled = tab.supportTabs === 1 || manual;
  const records = (path.support_tab_list ?? []).map(t => ({
    id:t.idmesh, outline_id:t.mesh_uuid, center_world_xy_mm:[t.intersect_pointx,t.intersect_pointy],
    width_mm:t.length, height_mm:t.width
  }));
  const identities=new Map(),seen=new Set(),placements=[];let conflicts=false;
  for(const record of records){
    const key=JSON.stringify(record);
    if(record.id&&identities.has(record.id)&&identities.get(record.id)!==key)conflicts=true;
    if(record.id)identities.set(record.id,key);
    if(record.id&&seen.has(key))continue;
    seen.add(key);placements.push(record);
  }
  const requested = !manual && tab.tabsLayout === 1 ? tab.tabsAutoNums : null;
  const endDepth = path.depth.endDepth + (path.type === 8 ? (path.endOffset ?? 0) : 0);
  const foreign = path.type === 8 && placements.some(p => !path.lstContourMeshID?.includes(p.outline_id));
  return {enabled, placement_mode:manual ? 'manual' : tab.tabsLayout === 1 ? 'automatic_count' : 'other_native_mode',
    requested_count:requested ?? null, generated_count:placements.length, placements,
    native_record_count:records.length,duplicate_record_count:records.length-placements.length,placement_record_conflicts:conflicts,
    width_mm:tab.tabsWidth ?? null, height_mm:tab.tabsHeight ?? null,
    top_z_setup_mm:enabled ? stockHeight/2 - endDepth + tab.tabsHeight : null,
    stock_bottom_retained_thickness_mm:enabled ? stockHeight - endDepth + tab.tabsHeight : null,
    generated_count_matches:enabled && requested !== null && placements.length === requested,
    generated_placement_valid:enabled && !conflicts && !foreign && placements.length > 0 && (requested === null || placements.length === requested),
    ...(path.type===8?{records_reference_other_outlines:!!foreign}:{}),
    note:'Nominal heights assume an initially solid blank and depend on contour depth. Inspect cumulative stock for actual remaining tabs, including cuts from the opposite setup. Saved manual records can reference other outlines.'};
}
