# makera-planning

Offline nominal stock and tab planning, shared by MCP and the setup
guide renderer. No Studio or machine connection. Six cardinal three-axis
approaches, finite flat/ball cutter profiles, cumulative voxel stock and CAD-rooted
tab proposals. Outputs support planning and comparison with native simulation.

`stock_inspections.inspect_stock(kind, request)` also provides bounded local
inspection of **recorded native** stock: `planar`, `connection` and `sections`.
It shares the native snapshot reader and source-frame sampling with the MCP
tools, checks witnessed completion/source hashes, and emits standard PNG plots,
JSON measurements and full NPZ arrays. It does not simulate material removal.
The caller supplies an empty reserved output directory; the MCP adapter reserves
it exclusively. See the [tool contracts and limits](../skills/makera-cam/references/stock-inspections.md).

Install from this checkout into a Python 3.11+ environment:

```powershell
python -m pip install .
```

```python
from makera_planning import analyze_setup, propose_retention
report = propose_retention(request, new_output_directory, base=request_directory)
report = analyze_setup(request, another_new_output_directory, base=request_directory)
```

`mesh_levels.export_level_boundaries` derives conservative XY pocket islands at
descending world-Z levels from `export_model_snapshot` JSON. It uses Shapely to
clip/project indexed model triangles and ezdxf to retain outer/inner loops. Supply
the verified active import offset explicitly. These are geometric boundaries,
not residual-stock-aware toolpaths, cutter compensation or simulation. Review
native imported loop placement and generated cutting geometry before acceptance.
Run `python tests/mesh-levels-test.py` with the repository on `PYTHONPATH`.
Optional `protected_regions_xy` rectangles are unioned into retained islands at
every level, for explicitly deferred stock. Inspect native imports for tiny
tessellation slivers and unmachinable loops; there is no automatic feature-sized
filter or cutter-aware rest calculation. Boundary margins and final stock checks
must be chosen for the current cutter and job.

Setup reports include component counts, volumes and bounds. `stock_components(grid)`
also provides those diagnostics for an existing `StockGrid` without changing it.
Inspect disconnected waste versus lost retention; coarse grids can miss thin roots.

Tab requests use the [planning contract](../skills/makera-cam/references/planning.md).
`propose_retention` adds only tab boxes with explicit width, height, extension and
root overlap. It exports `tabs.step`, individual tabs and a part-plus-tabs
protection reference. It never generates a perimeter frame, walls, support fingers
or other waste geometry. Old carrier rail/max-span constraints are rejected.
Reuse an already approved tabbed model without another retention proposal.
The planner samples all six cardinal directions, refines a distributed shortlist
with CAD intersections and compares groups using newly blocked space across
the specified straight approaches. The ranking weights access, cleanup, root
section, flatness, extremity and span at 35/20/15/10/10/10 percent before
distribution and joint-access checks. The pitch is recorded separately from
native simulation. See [the planner request](../skills/makera-cam/references/planning.md)
for tool radius, reach, keepouts and omitted-input assumptions.

MCP exposes `propose_workholding`; `analyze_setup` and the older intent-based guide
kernel remain offline compatibility APIs. They are no longer agent-facing MCP tools.

`makera_planning.native_stock` reads captured native material, validates payloads
and completion/seed lineage, reorients stock for reload, and meshes the final guide.
Its shared grid mesher is not a cutter-access prediction. Use the [native stock
workflow](../skills/makera-cam/references/native-stock.md) after simulation.

### Reviewing regions

Use [analyze_stock_clusters](../skills/makera-cam/references/stock-clusters.md)
for the combined full-grid comparison, release test, functional passage checks
and prioritized region viewer. The separate inspect and trace tools consume its
report. All three are offline. Run `tests/stock-clusters-test.py` with the project
interpreter for analytic examples.

### Measuring simulated stock against an original STEP

Run the comparison on the host after capturing a completed sequence of native stock snapshots.

```text
python scripts/compare-stock-to-model.py --plan guide-plan.json --step input.step --scope scope.json --output metrics.json --overlay-input overlay-input.json
```

The CLI checks the STEP hash, ordered operation IDs, completion evidence, and stock seed lineage. It uses the final snapshot’s engine-to-source transform. OpenCASCADE meshes each original solid with a default absolute deflection of 0.015 mm. Column-ray parity fills these solids, including internal voids, at the same sample centres used to evaluate native dexel intervals. The result records the pitch, grid dimensions, and STEP volume so a reader can assess discretization error.

The scope file can specify an axis-aligned source-frame region in `roi_bounds_mm` and authorized stock in `exclude_boxes_mm` or `exclude_step_files`. Each box has `min` and `max` XYZ coordinates in millimetres. Each optional STEP mask supplies its relative `path`, `sha256`, and `model_scale`. The ROI must contain the entire target. Masks suppress excess stock outside the target. Missing target material always counts as overcut. The output also records excluded stock volume and the unmasked full-blank comparison.

IoU is occupied intersection volume divided by occupied union volume. Excess and overcut percentages use occupied target volume as their denominator. Each cubic voxel face contributes its physical area to the two-way nearest exposed-face-centre distance distribution. The report includes P95, the fraction within the selected reporting distance (default 0.2 mm), and the eligible fraction of each surface. Faces beside excluded cells are omitted. An empty eligible surface produces an unknown distance. These estimates depend on pitch, surface orientation, native seed-transfer approximations and the stated scope. The overlay samples visible boundary cells independently of the quantitative calculation.

Part-root sections are geometric checks, not strength or waste-contact certification.
Supplied windows are checked; undisclosed feature corridors remain unreviewed.
The protection STEP must be selected by actual CAM operations. Voxel output is
STL/NPZ, not exact STEP or an NC-swept simulation; holder/entry collision and time
optimization remain native CAM and agent review work. A task may remain incomplete.
