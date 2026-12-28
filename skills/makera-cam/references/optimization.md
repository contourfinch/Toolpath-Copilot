# Finish and travel optimization

Use the planning and efficiency checks for every complete proposal. Read the
program comparison guidance for optimization requests or a material travel issue.
Ordinary proposals use targeted trials for dominant operations. Follow the task's budget
and the normal inspection workflow.

Freeze the baseline geometry, placement, stock, material, required features,
accepted approximations and protected surfaces/retention. Preserve its project
and evidence. A faster plan that omits work, changes material assumptions or cuts
farther into protected geometry is not an accepted optimization.

## Planning the first program

For bulk removal, compare the largest material-rated flat end that can enter and
clear a substantial region with the cutter needed for its restricted features.
Check flute reach, holder clearance, entry and protected stock at each depth.
Use the cutter's material profile as the starting point. Record why a setting
changes, such as long reach or limited engagement. Reserve fine finish spacing
for surfaces that need it. Where a downstream cutter requires a light engagement,
compare local preparation of the remaining stock with applying fine layers to
the entire bulk region.

Split a pocket or roughing region where its accessible cross-section or incoming
stock height changes. Start below the original stock top only with a conservative
upper bound on prior **remaining** stock throughout the intended cut and a
verified clear approach to the entry height. Include corners, passage ends and
stock left between previous tracks. A prior operation's end depth alone cannot
establish that bound. Where the incoming height is unknown, program entry from
the original stock top or split off the verified region.

For layered clearing, estimate the number of depth passes from the actual
start/end range and stepdown. Swept area divided by stepover estimates the
parallel travel per layer when the region has a nearly constant section.
Use this to spot expensive repeated coverage before calculation. In the first
calculated program, use the complete motion report to find the longest operations.
Check which material each removes and how its depth range, spacing and entry
affect travel. Resolve avoidable overlap within the task's iteration budget,
or record why that pass remains necessary before saving the proposal or recipe.

After roughing, prefer a dedicated surface-following finish on the required faces
when the remaining stock and entry permit it. Verify the actual native mode in
the saved settings (`finishing:[true]` for Relief, `finshing:[true]` for Pocket).
A ball nose or an operation name alone does not establish finishing mode.
Check the thickest remaining stock at steep transitions, corners and entry.
Use the prior paths and any existing stock sections first. If engagement remains
uncertain and affects the choice, inspect a targeted rough-stock section or a
cumulative roughing preview. Prefer local preparation of heavy areas. Justify
repeated fine depth layers with the residual stock or a specific unresolved
engagement risk. Do not assume a single pass can take unmeasured stock.

## Efficiency review before simulation

Use the calculated motion report and actual tool order. Include these checks in
the existing plan review and test flagged candidates as described below.

- Compare each costly finish with the roughing that prepared it. Investigate
  a dominant local pass, a finish longer than its roughing, and repeated sweeps
  of cleared stock. Check the native mode, depth range, spacing, boundaries and
  entry. Displayed travel alone cannot distinguish cutting from linking moves.
- For each extra cutter or return to an earlier cutter, check whether a compatible
  existing tool, corrected operation or regrouping meets the same requirements.
  Before proposing hypothetical tooling, check why the installed options fail
  and what the change buys in reach, geometry, quality or travel. Preserve
  cutter limits, support and operation dependencies.
- Correct avoidable work within the task budget or record why it remains.
  Recheck affected outputs and the final order after edits. Record dominant
  lengths, actual cutter changes and material tradeoffs briefly in plan.json.

## Comparing a dominant operation

Use the project's assigned material, original scale, stock, registration, tab plan, coverage, release intent and required finish. Preserve a baseline editor save before trials. For an explicit edit respect its scope. For complete proposals do this before committing to each setup.

1. Pass the exact material name to `assign_tool_numbers(include_motion_metrics=true,material=...)`. Reuse motion and travel_review. If numbering is already complete use `review_toolpath_travel(material)`. Null profile means unresolved. The review sorts by measured length, compares depth, spacing, spindle, feed and plunge with the unique catalog profile and flags later Relief passes sharing an outline or overlapping roughing boxes. The layer count uses requested depths. Check actual motion_review too. 30% share, 80% box coverage and 75% of profile depth are triage heuristics. Record which stock the pass really removes. Similar boundaries alone cannot justify deleting a path.
2. When compare_first is set, calculate a competing route before accepting the costly pass. Also challenge a long broad sweep presented as local preparation. Check remaining material, reach, projection, entry, stepovers, allowance and material suitability. Start with one change on the highest-impact feasible operation. Consider a stock-appropriate depth increment within the profile, or split off a genuinely local window. Never increase a setting just because its catalog maximum is higher. Do not spend trials on small incidental moves. If there is no feasible candidate, record the specific physical constraint, native limitation or explicit task restriction. Do not stop at “travel is high”.
3. With Preview closed use `trial_toolpath` for one calculated flat-end layered Relief. Pass id, exact material, proposed stepDown or stepOverMM and two distinct NEW absolute .mks names backup_path and rejected_path. It preserves current settings and order, measures the whole plan and automatically restores the baseline on failed screening or insufficient gain (minimum_saving_pct defaults to 1). Read decision. For restored_baseline proceed with the original. For pending_stock_review the candidate is live. Recheck numbering, motion, order and validation, then save separately. If interrupted inspect the live document before recovery. Never overwrite either project. Other strategies require a separate preserved copy and normal edit guards.
4. For a meaningful gain simulate the baseline and candidate from identical incoming stock. Reuse an existing verified baseline. Use unique snapshot names, the same source, model scale, pitch, tab masks and scope. Stock changes invalidate all downstream snapshots. When testing finish engagement or locating a gouge split the simulation at the rough/finish transition. Simulate the next single ID seeded with the preceding snapshot. Keep the ordered list of snapshot_files in the guide. Never simulate a prefix again on top of itself.
5. For **consecutive** snapshots within one setup call `compare_simulation_stock(before_path,after_path)`. Inspect the maximum and 95th percentile of removed vertical material, sampled thickness, location and extent. Large drops can be thin edges or waste. Check a section at the worst location before judging finisher loading. For a single top-frame flat or ball operation in the current project include motion_id and original STEP model_id to estimate likely air, possible contact and unresolved distance against that stock. Verify unchanged motion. The ordinary motion report estimates only the portion above blank top. Neither estimate identifies actual rapid moves or chip load.
6. For **alternative** endpoints use `compare_stock_snapshots` with baseline_path and candidate_path (absolute stock JSON, never project or plan files), source_step_path, same scope_path, tabs, model_scale, critical passage probes and optional baseline_clusters_path. Keep linked seed files in place. Compare gross new_loss_mm3, recovered_mm3, new_loss_deep_mm3, max depths, new and cleared excess, cluster windows, passages, tab roots and virtual release separately. Never let a better aggregate IoU cancel a new gouge. The default 0.2 mm screen is a diagnostic aid, not a machining tolerance. Window counts can overlap. Trace shows the first affected intervals, with exact operation attribution only for a one-operation interval. Inspect new findings and verify that the accelerated route has not increased finishing risk.
7. To compare and automatically roll back the current active trial in one call, exit Preview and use `check_toolpath_trial` instead of compare_stock_snapshots with the same inputs plus backup_path and rejected_path. It restores on new deep loss or obstruction, loss of a tab root or previously successful release, or lower overlap. A clean screen still needs local review. Reject any other regression. Exit Preview and call `revert_toolpath_trial` with the original backup_path and unused rejected_path to preserve and roll back the active trial. If the project or session changed, open the matching verified baseline with a fresh backup instead. Retain proven savings elsewhere only after replaying affected setups. Update sequence and evidence for the actual chosen version. Record the trial change, both measured lengths, relevant stock differences, decision and rationale. Keep final cumulative review, even when individual trials pass. Follow the task's repair budget.

## Comparing programs

Missing metrics are unknown, not zero; dense meshes can be measured without
regeneration. Compare like representations. Displayed length includes unclassified
linking/decorations, and a nominal single-feed estimate excludes actual machine
dynamics. Rotary display length does not establish controller travel or cycle
time. Keep agent wall-clock time separate.

When programming time is requested, start a continuous elapsed-work ledger before
setup. Include reasoning, software changes, native calls, calculation failures,
corrections and simulation waits. Track shared preparation/reporting and each
candidate separately, but include them all in the overall total. A short create/
calculate window is not total agent programming time. Disclose reuse and trial
order; later replay timings are not independent first-time programming trials.

For a strict horizontal depth floor, verify generated world-Z bounds and completed
native stock below the floor. A reference floor can constrain model-following
work, but calculation success or an endDepth value alone is not proof. For stock
that must remain above excluded faces, preserve its full XY footprint through
stock top. Narrow reference columns alone have shown edge erosion in native
Relief. Use explicit cutter-centre keepouts with cutter-radius clearance and a
declared margin, then inspect the completed stock at boundary samples as well as
column cores. Keep extra corner stock visible as a limitation; do not silently
turn a coarse sampled stock check into exact geometry acceptance.

Choose a concrete hypothesis before changing CAM. Repeated coverage may justify
removing a superseded pass, but two purposeful rough/finish operations are not
redundant merely because they share a region. Prefer plane/constant-section
pockets for suitable planar regions; compare model-aware bounded clearing when
surface geometry makes a contour-offset rough inefficient. Keep islands,
allowances and the actual remaining finish engagement intact. A geometric boundary
does not provide residual-stock awareness, and a relief depth field may not clip
the selected geometry.

When fine roughing layers dominate travel, consider coarser bulk clearing followed
by one local surface-following flat-end refinement. Check the maximum material
handed to that refinement; single-depth cutting requires suitable engagement.
The bulk pass need not prepare the surface for the final small cutter when a
cheaper intermediate pass can do so. Reuse a suitable cutter where it avoids a
tool change; this is a candidate to compare, not a required sequence.

For a dominant curved finish, consider a modest spacing change using the existing
cutter before changing its geometry. Balance curvature, access and the requested
finish; an ideal ball-cusp calculation is only a screening estimate. A larger
ball can leave a larger blend or sweep farther into a shoulder/buffer even when
the main body looks correct. Compare the cutter envelope against every protected
region before accepting an upsize. Keep justified material feeds/layers rather
than inflating them to improve an estimate.

MCP synchronizes explicit flat/ball millimetre and percentage stepover edits.
Inspect returned settings and the regenerated travel: a nominal field change
that leaves the effective path unchanged is not a measured improvement. Do not
reinterpret untouched legacy parameters during unrelated edits.

Test one coherent candidate at a time. Recalculate changed output only, then
compare the complete ordered plan at the same normal simulation pitch using
matching useful stock views, including local transitions and retention. State
the quality assumption if no numerical finish target was supplied. Report
visually equivalent quality at the review resolution honestly; it is not a
physical tolerance certificate. A travel gain with a quality/protection loss is
a trade-off or rejection, not a win. Preserve the baseline when no candidate helps.

Record attempts before calculations, including failures and new baseline or
diagnostic previews. Stop at the task's cap, after two unsuccessful hypotheses,
or when no worthwhile supported candidate remains. Never use every allowed run
just because it is available. If a smaller gain is worth keeping, explain its
concrete process benefit rather than scoring operation count alone.

Promote a general rule only after evidence supports it. Check it on different
geometry in a fresh session without copying tuned face IDs, dimensions, cutter
IDs or operation recipes. Keep model-specific wins and existing limitations in
the evaluation report. An already coherent hold-out may correctly need no change.
