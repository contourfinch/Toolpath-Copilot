# Executable CAM workflow for Codex evaluations

Use the attached task, input manifest, CAM and strategy skills. Write a custom
Node program in output/ for this job. The same MCP connection handles direct
calls and programs. Run scripts from the workspace with `node output/name.mjs`.
Use a generous shell timeout for long calculations and wait on the same
command. Never open a second connection or run simultaneous programs.

## 1. Survey

Call get_studio_state once via normal MCP to initialize the server. Prepare
the stock, import and position the part or artwork using the correct native
workflow. You may include those calls at the start of the survey program.
Use fresh absolute backup paths. Read relevant workholding, rotary or PCB
notes before committing to a setup. Inspect fixtures through their small
metadata files. This is a minimal survey after positioning.

```js
import {run} from '../input/cam.mjs';
await run('survey', async cam => {
  await cam.dossier({mode:'step',views:['isometric','top']});
});
```

- mode step gathers all feature pages from a single scan, mesh matrices,
  orientation groups and coverage. Use model_id to target one model. Rounded
  descriptions need full detail for dimensions. Review lateral approaches
  and confirm real accessibility and retention independently.
- mode rotary gathers model and paged face records. Use drawing for 2D layers,
  PCB or imported outlines. Choose useful view presets. Set material to the
  actual catalog substring for filtered cutters. Without it all cutters are
  included. The optional profiles array contains selected tool IDs.
- The script prints a brief. Inspect the returned PNGs with the image viewer.
  Use small queries on output/program-survey/dossier.json for complete
  features, catalog, views with cameras and state. No arbitrary truncation of
  the saved inventory. IDs are local to this document and setup. Refresh
  after repositioning, replacement, reimport or a setup change.

## 2. Program, then execute

Write the plan and an executable output/build.mjs covering as much of the
workflow as the evidence supports. Use normal JavaScript loops, arithmetic,
assertions and branches on actual results. Keep dependent stages together.
The agent chooses operations and writes the logic. No automatic choice of
cutter, allowance, depth, workholding, coverage or verdict is made for you.

```js
import {run,input,output} from '../input/cam.mjs';
import {readFile} from 'node:fs/promises';
const load=async file=>JSON.parse(await readFile(output(file),'utf8'));
const dossier=await load('program-survey/dossier.json');
await run('build',async ({call,check,cuts,file,simulate})=>{
  // Provide your own validated specifications for this part.
  const specs=await load('operations.json');
  const generated=await cuts(specs);
  const ids=generated.map(r=>r.path.id);
  console.log(generated.map(r=>[r.path.name,r.motion_review?.actual_max_depth_mm]));
  // For this example the project is a single setup, initially empty.
  const validation=await call('validate_cam_plan',{recommended_sequence:ids});
  if(!validation.configuration_valid)throw Error('Inspect failed validation');
  await call('save_project',{path:file('calculated.mks')});
  // Add real coverage, tool numbering, travel and stock checks as required.
});
```

The example shows the interface only. Include dependencies, coverage,
required sequencing, approved backup paths, numbering, measured travel,
verification and saves for the actual job. Preserve the final result.mks.
Read exact tool schemas through the registered MCP descriptions.

- `await call(tool,args)` returns the usual structured MCP result. Exact
  original schemas and guards apply. Use serial await. Never use Promise.all.
  Image bytes stay out of the reply. Inspect the actual PNG paths separately.
- `await check(tool,args)` checks the input schema without invoking the tool.
  `await cuts(specs)` prechecks every create_toolpath input, then calculates
  in order. It returns full results. Runtime failure can leave completed
  earlier cuts. Use call for conditional work and intermediate checkpoints.
- `input('input.step')`, `output('result.mks')` and `file('new.mks')` resolve
  paths in input, output and this program's folder. Use actual manifest names.
  Write only to output. Keep script logs compact. Do not print the environment.
- `await simulate(args)` accepts simulate_setup arguments. It follows at most
  four continuation waits on the same preview. Verify completed, stock files,
  passage results and live evidence before proceeding. Inspect each preview
  required by the task, preserve incoming stock, and leave the final completed
  preview open. A flagged passage is a decision point. Never automatically
  deepen based on stock alone. Do not promote an experiment without comparing
  new loss, excess, release and critical features. Bound any trials and retain
  rollback evidence. No machine exports or physical actions.
- Use export_cam_records after saving. Generate reports from the verified
  data and your observations. Complete the required visual critique yourself.

## 3. Handle exceptions

A new run label creates output/program-LABEL/ with actions.jsonl, numbered
request/result files, and done.json only on normal return. A failed call,
invalid configuration, invalidated paths or flagged motion stops dependent
work. No automatic rollback or mutation retry. Inspect the failing record and
live state. A started action without a result has uncertain effects. Follow
project-integrity.md on a generation exit. On pending Preview continue the
same preview and verify its completion before downstream work.

Write a small continuation with a fresh label for remaining steps only.
Use direct MCP for diagnosis and unexpected decisions. Never replay a
partially applied program. If program transport is unavailable use the
normal direct MCP workflow and record the reason. No connection secrets
belong in files. A program is limited to 400 serial requests including
prechecks. No program can certify machining success.
