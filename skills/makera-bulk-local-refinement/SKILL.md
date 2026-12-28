---
name: makera-bulk-local-refinement
description: Use for Makera CAM jobs assigned bulk and local refinement or where one roughing operation dominates travel and only selected regions need a fine finish.
---

# Bulk clearing and local refinement

Use the shared Makera CAM workflow for setup, workholding, tool limits and cumulative simulation. On rotary, manual and PCB jobs, apply this strategy within the required setup and process stages. Record applicability and complete the case brief even when these decisions have little effect.

1. Identify the largest connected removable volume. Estimate which cut dominates travel, then compare that estimate with the calculated operation lengths.
2. Compare the travel of a broad material-rated roughing pass plus local preparation with a roughing pass fine enough to feed the finisher directly. Size the bulk cutter and layers for the open stock, accounting for reach, entry, engagement and the allowance needed at the transition.
3. Inspect the thickest material left for each finishing region. Use a bounded flat-end preparation pass where a ledge, a scallop or the entry would overload a surface finish. Apply fine spacing only to the surfaces requiring it. Record the separate lengths of the layered rough and the surface-following finish.
4. Check motion_review on each calculated route before adding dependent work. Verify critical passages against the incoming stock and cavity, using local probes at the earliest useful checkpoint. Inspect the transition on both sides of each local boundary. A boundary offset can leave a ledge or sweep across a sharp edge. Check preserved geometry and check the inside floor of bores in section.
5. For modeled tabs, compare the new obstruction across the planned approaches. Preserve only actual tabs and necessary tip waste. Schedule local clearing above or below overhangs before access is lost. During the shared STEP review inspect the highest priority clusters and virtual release. Trace suspected gouges to saved intervals. Preserve bore passages separately from wider recesses.
6. For every setup check the actual cutting windows, number of depth layers and catalog material ratios in travel_review. A smaller tool using the same full window is still a broad pass. For compare_first or an expensive repeated sweep, calculate a feasible alternative before accepting that pass. Follow the CAM skill's [trial and rollback procedure](../makera-cam/references/optimization.md#comparing-a-dominant-operation). Measure what the finisher inherits. Preserve the good operations and reject local regressions even when net overlap improves. Do not generalize a setting from one orientation to another.
7. Record roughing travel, local travel and the features that needed cleanup. Accept a shorter dominant pass only after the combined operations meet the same cumulative geometry and engagement checks.
