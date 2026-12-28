# Retention, tabs and two-sided 3D work

Read for cut-out profiles or jobs with multiple physical setups, including PCB work.
Use the task/setup's stock, fixture inventory and allowed backing penetration.
Workholding is part of the agent's plan, not a recipe the user must supply.

## Choose holding before exterior removal

Add only tabs as retention geometry. Reuse an accepted tabbed STEP unchanged;
do not add walls, frames, carrier fingers, support blocks or webs around it.
For new modeled tabs, use [the offline tab planner](planning.md) with the chosen
tab dimensions and access corridors. It exports tabs and a part-plus-tabs
reference, without surrounding waste geometry. Inspect actual root sections;
geometric feasibility does not certify strength. Check `cam_ready` and supplied
access status before implementation.

Prefer the available vise on substantial surviving stock when its contact and
tool access can be maintained. If exterior shaping would remove the gripping
lands, preserve actual waste stock through boundaries and operation order.
Grip surviving waste, not tabs or thin finished walls. Plan local access
without cutting holding lands or tab roots. Do not create a CAD carrier. Raising
the stock on appropriate parallels may provide cutter clearance, but reduces jaw
engagement; check both against the actual fixture and machine envelope.

A pair of drawn supports is not a clamp. A bonded plug, custom pedestal or cradle
needs an actual retention/registration method, load path, access and release plan;
do not invent one merely to avoid leaving waste stock. Prefer supported existing
workholding when it is sufficient. Task-selected adhesive/custom fixtures remain
valid choices when their required physical assumptions are explicit.

Place bridge roots on substantial **actual part material**. Nominal tab-box height
can overstate the connection where it meets a thin flange, fillet, hole or draft.
Inspect the neck cross-section and exposed span, not just its box dimensions.
Protect those roots from the first rougher: tabs added after that material was
removed cannot restore it. Temporary excess belongs to a separate CAM-only process
reference, not the immutable finished-part STEP.

Make tab count, positions, width, thickness, root overlap and free span an editable
proposal. Choose dimensions from material/grain, expected cutting loads and the
holding sequence; material alone does not determine size. Honor user-approved
positions and dimensions; report concrete root/contact or access conflicts
without silently changing the accepted tabs.

Size the part-to-waste gap for the intended roughing cutter, including allowances
and clearance. Common 3.175 mm and 6 mm roughers are useful starting references.
Tabs must bridge that gap with positive overlap at both ends; final dimensions
depend on user preferences, material, loads and access. Tab width and thickness
remain separate choices. Check the tip connection in actual remaining stock.
A free tab tip in the STEP is not a request to add surrounding CAD waste,
lengthen the tab or generate support fingers.

For roughing around modeled tabs, choose the boundary and cutter containment so
the full cutter sweep preserves retained waste and a real overlap at each tab tip,
while allowing access to required surfaces. Tool-centre boundaries must account
for cutter radius. Recheck after changes to cutter diameter, tab geometry, stock
or setup; shortening or lowering tabs alone does not ensure retention.

For new tabs not already modeled, prefer native Studio tabs, with boundaries and operation order that preserve their
material across every setup. Native `tabs` configures a single 2D contour or a
model-derived outer 3D Contour, not a global keep-out. When those controls cannot
protect surface-following cuts, use a separate CAM-only part-plus-tabs
reference and select it for the affected paths. It may add only the intended
tabs, with their declared width, thickness and outward length. Keep the original STEP
unchanged and use bounded local approaches where needed. Keep
the correct helper geometry present for regeneration; hiding unrelated solids does
not reliably remove their native CAM influence. Check every later pocket, contour
and opposite-side cut against these volumes. Read `get_contour_tabs` for stored
positions. Use completed stock to assess surviving tabs and actual waste contact.

Inspect the retained roots and gripping lands in the completed native stock after
each setup. Use [exported native snapshots](native-stock.md) in the final guide.
Geometric attachment does not certify strength, clamping friction or holder clearance.

When attachment is in doubt, verify each tab's own root-to-waste route. A solid
column ending at the original blank boundary proves material at the tip, not
contact with the waste that remains around it. Whole-stock connectivity can also
hide one detached tab because other tabs still hold the part. A restricted
tab-height section or local connectivity search can isolate the intended route;
record its region and sampling. Failure within a restricted region needs a wider
inspection if a legitimate route may lie outside it.

Use `inspect_stock_connection` with the [anchor and corridor guidance](stock-inspections.md#one-connection-at-a-time).
Include actual part-root and surviving-waste material while excluding alternate
routes through other bridges. An empty sampled anchor is unknown, not a passing
connection.

An isolated protected island inside a facing pocket can preserve a tab column
while clearing all of its waste contact. Where appropriate, preserve an uncut
notch connected to the pocket boundary and verify its overlap with surviving
waste. This is a machining-boundary choice, not permission to extend accepted
tabs or model a carrier. Reproject the part and tabs into each actual setup:
rotating a non-square profile can exchange its horizontal and vertical extents,
so reusing the same window dimensions can protect two sides and detach the others.

Stock transfer carries remaining material, not tab-protection instructions: it
neither regenerates CAM nor protects bridges from later toolpaths. The guide uses
the unchanged part STEP as its target and completed native stock to show bridges.

## Keep the part attached until machining is finished

For cut-out jobs, plan retention tabs by default unless the task/setup explicitly
selects another supported retention method or defers release. An inventory listing
adhesive is not itself a decision to substitute adhesive for tabs. If tabs are required,
tape or a remaining full skin does not satisfy that requirement. Finish internal
features before the final separating profile; preserve holding through every flip.
The final CAM result normally retains tabs for later manual removal. Do not add a
tab-removal operation unless requested.

Choose tab count, width, retained thickness and positions from the material,
part shape, cutting loads and fixture constraints. Use the case's minimums where
specified; no single tab size fits wood, FR4 and every cutter. Spread support
around the part rather than clustering it on one edge. Prefer accessible, robust
wall regions; avoid holes, thin details, critical finish surfaces, sharp corners,
fasteners, registration pins and cutter entry/linking locations.

A tab must connect actual part material to retained waste. Check its XY location
and Z interval against both solids and every operation that can cross it. A tab
at stock-bottom Z can sit entirely below a raised or flipped part and hold nothing.
Likewise, a later pocket, rougher or second-side contour can remove an earlier tab.
Account for breakthrough offsets when computing retained thickness. A count field
or visible blue-line gap alone is not proof of a surviving bridge.

For a single closed 2D release outline or a traced STEP model perimeter with a flat endmill, configure native automatic
tabs with create_toolpath.tabs: count, width_mm and height_mm. These are explicit
fields, not settings.tab. Newly created contours default to tabs off; tabs:false
explicitly disables tabs. Updating an uncalculated contour without a tabs argument
preserves its existing choice. Isolation and hole contours must not inherit release
tabs. After generate_toolpath, read get_contour_tabs and check
its actual unique generated count and world-XY centres. Exact duplicate native metadata records are reported separately; conflicting records remain invalid. The exposed mode uses native
count placement and default tab shape; manual placement and shape selection are
not exposed. If the automatic positions are unsuitable, report retention unresolved
rather than inventing placement controls.

On an existing hand-placed model contour, `get_contour_tabs` identifies manual
mode and flags records whose outline ID belongs elsewhere. Studio saves edge
segments, directions and setup-local outline IDs for those picks. Copying a
tab's XY or another setup's record cannot reproduce that association. Keep a
user-placed operation when it fits the plan. For new hand placement use Studio's
tab picker on the intended outline and inspect the resulting cumulative stock.

Tab height is measured above the contour's final depth. For a stock-through cut,
retained thickness = height_mm minus penetration beyond stock bottom. For example,
1.5 mm height with 0.3 mm breakthrough retains nominally 1.2 mm, before any other
operation cuts it. get_contour_tabs reports this value and top_z_setup_mm. These
are not proof of connection to the finished part, especially after a flip. Generated
2D contour editing remains unsupported; preserve a backup before replacing one.

For the exercised native tapered ramp, also include the finite cutter sweep.
Programmed width is not surviving neck width. With programmed width W, native
height H above final depth, breakthrough b and flat-cutter radius R, the nominal
peak is H-b. A conservative triangular-ramp section has slope s=2H/W and retained
height h(x)=H-b-s*(abs(x)+R). Check the required central span at its endpoints;
the width retaining at least t is 2*((H-b-t)/s-R), when positive. This explains
why widening a tab can be necessary even when its peak looks adequate. Use this
only for the verified tapered shape and flat cutter, label it a conservative
envelope, and compare the actual native low-side stock view. Do not universalize
one trial's width/height or call these tabs rectangular.

Record retention in plan.json: setup and profile operation IDs, tab locations and
coordinate frame, width, actual retained Z interval/thickness, supporting waste,
and whether generated geometry/stock has verified the bridges. In checkpoint mode,
inspect the final cumulative stock around the perimeter from above and a low side
view; do not add simulations outside the requested inspection mode.

At release handoff, the cumulative stock must show the separating groove and the
defined tabs, rather than a broad process floor/web that still traps the part.
Inspect the exported native stock and actual tab placements, including the
intended eventual lift direction. Keep manual tab removal distinct from a CNC
operation: the saved final toolpath normally leaves tabs for the user to cut and
dress after machining stops.

## Release and tab protection

For modeled cut-outs read [tab planning](planning.md) and [region checks](stock-clusters.md).
Choose the waste contact and how to clear above, below and beside each tab before
drawing boundaries. A tabbed STEP protects the actual tab shape. A through-height
2D keepout can also protect a column that joins the finished part to waste.
Constrain only the necessary waste near the tip, check reachable cleanup from
each setup and preserve access for manual dressing. Check all remaining
connections after virtual removal, even when every individual tab survives.

## Finish around retained tabs

During the existing final critique, check both the surviving bridges and adjacent
finished surfaces against the original CAD. Distinguish intended tab stock from
raised shoulders, unfinished wall strips and actual gouges. Repair a gouge by
replacing its cause; additional cutting cannot restore missing material.

Protect the required bridge volume in XY and Z, including cutter clearance and
previous/opposite-side cuts. A broad XY exclusion through the whole wall height
can preserve tabs while leaving unwanted stock above or beside them. Clean those
surfaces while retaining the low connection to waste. Do not rely on Relief
endDepth to clip a cleanup above a tab.

Start with a bounded repair. If a short finish leaves a step against neighbouring
rough stock, extend it to the smallest continuous wall region that needs the same
finish; avoid a whole-part raster. Choose strategy and spacing from the surface
and quality goal, then compare added travel with its purpose. Increasing preview
resolution or shrinking stepover alone does not fix incorrect protection geometry.
Keep the separating profile last, verify every tab instance, and resimulate the
affected setup within the existing correction budget.

Where supported CAD tooling is available, a separate CAM-only reference containing
the part and only its sacrificial tab solids can protect those volumes during surface
finishing. Preserve the input design; verify solid validity, actual part contact,
placement and setup transform before generating against that reference. Retain
and label it with the project, ensure it is included when regenerating its paths,
and exclude it from the original-CAD quality comparison. This is optional, not a
requirement for ordinary 2D tabs. It must not include an enclosing frame, walls,
support fingers or other added waste geometry. If the available controls cannot
protect the accepted tabs, record the concrete capability gap instead of
generating a different retention structure.

## Describe locating and zero plainly

“Waste fastener” means a screw/clamp in sacrificial outer stock, clear of the full
cutter/holder sweep. “Waste datum” means an accessible retained reference land;
name the actual edge or stock-top surface in the guide. Mark where it is and
which setup preserves it. A drawn bed/stock center does not establish a datum.

The source model origin and CAM work zero can differ. Centering the target in a
larger blank can preserve a surrounding frame for screws, pins and tabs; it does
not require manually finding the center. A corner anchor can locate that blank.
State actual CAM XY zero, separate Z zero, locating method, radius compensation
and any corner-to-zero offsets. For centered rectangular stock L×W, the lower-left
corner is (-L/2,-W/2) in CAM; edge probing with the appropriate compensated offsets
can locate a center zero. A corner CAM zero is also valid when all geometry and
transforms use it consistently. Do not move the CAD just because an anchor is at
a corner, or assume a 3D probe/anchor is available without the fixture inventory.

## Two-sided 3D parts

### Exterior shaping and the last holding bridges

When exterior shaping is in scope, compare side views and cross-sections from
both orientations before assigning it. A flange, draft or overhang can obstruct
one direction while remaining accessible from the opposite side. Include outer
walls, transitions and the release outline as separate coverage goals. A pocket
around underside pads does not shape the exterior. Explicitly deferred exterior
work remains deferred unless the user changes the scope.

Use surface-following or changing-section depth layers for tapered walls; a
constant 2D outline down the full depth can leave stock or gouge the part. Choose
layer spacing from slope and acceptable residual, rather than reducing XY
stepover indiscriminately. First clear bulk stock, then finish only retained
allowance or regions that still need quality. Keep registration and waste
supports outside the complete cutter envelope.

Plan retention before calculating the exterior. Native automatic tabs affect
only the 2D or model-contour operation that owns them.
Read the generated positions, then keep a verified skin or exclude corresponding
bridge regions from every later pass, with cutter-radius clearance. Check actual
generated Z limits: Relief endDepth is not a hard clipping plane. Finish the
remaining exterior around the bridges and run the tabbed separating contour
last. Tab height must reach actual part material after the flip, not merely the
stock bottom. Record intentionally retained tab webs as removable excess; do not
claim every exterior surface is finished there. If the available region controls
cannot preserve the bridges, leave separation unresolved.

Identify features accessible from each side and record each physical setup's
stock, source-to-world transform, Z reference, operation IDs and project path.
Changing the camera to Bottom does not flip the model or change the machining setup.
Apply a real rigid 180-degree flip about a declared axis/pivot, including its Z
component; a planar mirror is insufficient for 3D geometry. Verify several
asymmetric landmarks and through-hole centres numerically in both setups.

Design registration in unused stock using the available pins/stops/fixture. Holes
are agent-created fixture geometry, not edits to the input part. The pin pattern
must register under the chosen physical flip. Preserve waste supporting those pins
and tabs; check tool/holder reach, keepouts and any protruding finished surfaces
against the backing or cradle after flipping. Do not assume a machined dome can
rest on a flat bed without checking its clearance/support.

Plan compatible depths where opposing profile cuts meet, avoiding both an uncut
skin and excessive overlap. Tabs must survive both setups at a height where the
finished part has material. Re-probe/restore the declared reference after manual
re-fixturing. Keep the final separating profile after required features on both sides.

Use list_setups to inspect enabled sides and their operation IDs. enable_bottom_setup
requires a new backup_path and currently accepts rectangular custom three-axis
projects with top-centre origin and only Top/Bottom coordinates. select_setup
changes the actual machining coordinate; exit Preview first. These tools refresh
the visible Top/Bottom selector immediately. show_toolpath_list also refreshes it
from enabled coordinates; a restart should not be necessary for this UI issue. Each side owns its
2D layers and operation order; the 3D model remains shared. Do not import the STEP
a second time or flip the shared model to imitate Bottom.

The native Bottom mapping is a rigid 180 degree rotation about world Y through
stock centre: setup X=-world X, Y=world Y, Z=-world Z. Re-read list_features and
list_model_faces after switching. Their matrices and face bounds are in the active
setup frame (legacy field names still contain world); source surface fits remain
source-space. For extract_planar_boundaries, use the active list_features mesh
matrix, then import that DXF on the same side. Native Bottom import maps setup XY
back to world XY. Reusing a Top DXF without this transform can misplace asymmetric
features. list_objects bounds and camera selections remain native-world coordinates;
get_toolpath_geometry provides both bounds_world_mm and bounds_setup_mm.

Manual create_machining_boundary coordinates follow the same DXF/import rule.
On Bottom, do not feed list_objects native-world bounds straight back into a
new DXF: convert X interval [a,b] to setup [-b,-a], retaining Y. After importing, verify
the boundary is inside/around the intended CAD region in native world before
calculating. A correct height with a mirrored XY region is still a wrong cut.

For a two-sided proposal in one project, record setup_sequence (for example,
["top","bottom"]) in plan.json. Pass it to validate_cam_plan with the flat
recommended_sequence concatenated in that physical order. The validator includes
all operations on those sides and rejects omitted nonempty sides. One visit per
side is supported; returning to a side for a later stage needs separate handling.
assign_tool_numbers normalizes cutter numbers across all enabled sides. Other
operation creation, calculation, deletion and ordering calls act on the active side.

Physical registration, cradle clearance and actual tab survival require review.
Simulate each active side in physical order and load the preceding native stock
as described in [native stock](native-stock.md). Unsupported axes, fixtures or
release requirements remain blockers.

For supported Bottom 2D, Relief, Pocket3D and 3D Contour paths, simulation_start
preserves the native Bottom origin and removes redundant identity rotations from
the temporary preview program. Check preview_options.bottom_frame;
unverified_native_3d means this correction has not been established for other
operation kinds. This affects the MCP preview, not stored toolpaths, physical
machine export or the ordinary GUI Preview button. Compare asymmetric landmarks
as well as depth; symmetric hole patterns alone can hide a wrong horizontal flip.
