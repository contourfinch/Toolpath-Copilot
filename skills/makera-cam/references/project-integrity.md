# Machining references and Studio recovery

## Auxiliary geometry

Prefer native face selection and operation boundaries. When a reference solid is necessary, preserve the original project and CAD, name the helper, and record its transform, setup, purpose and every operation that selects it. Apply the existing tab-only retention rules. Verify cutter-radius clearance around stock that must stay untouched.

Keep the helper individually selectable. Save a clean CAD view with the helper hidden and a separate cumulative stock view. Reopen the saved project and check that all consuming operations retain their references and generated motion. Compare simulated stock to the original CAD plus explicitly retained stock, with close-ups across helper boundaries. In multi-setup work transfer the actual incoming stock and inspect the same boundary in the next setup. Record unresolved erosion or excess stock before comparing efficiency metrics.

If a reference adds machining allowance to protect a finished plane, preserve the
other intended slopes, proportions and fillets; uniform scaling is not a local
offset. Record which later pass removes each added region and compare that result
to the immutable target. Preserving the target from gouging does not establish
completion if helper allowance remains on a required finished surface.

## Recover an owned session

### Calculation failures

On Windows, automatic generation checkpoints are enabled by the evaluation
launcher or by `enable_generation_recovery(directory)`. Each protected
creation with immediate calculation, standalone generation or travel trial
saves a fresh native `before.mks` and a hashed manifest. Ordinary validation
errors and zero-motion results do not trigger restart. Preserve the most recent
accepted project separately before a destructive settings edit. A standalone
generation checkpoint already contains the operation definition.

After an unexpected exit, MCP requires a detached owner and an empty Studio
process list. Keep the hashed checkpoint and interruption evidence. Interactive
work pauses until the operator explicitly approves restart and restoration of
that checkpoint. Pass its exact path to `resume_generation_recovery` with
`confirm_restore=true` on this connection. Seek direction for the alternative.
An unattended evaluation permits one automatic restart per run and one
materially different follow-up after verified restoration. Stop on a failed
alternative or repeated exit. Never switch directories or sessions to reset it.
The pinned launcher preserves the autosave pair before accepting a recognized
prompt. A failed restore, changed file or unknown prompt stops recovery.
Any live recovered project is backed up before opening the checkpoint.
Verify active side, stock, model placement, ordered IDs and owned motion before
continuing. A combined creation is rolled back. Reuse earlier accepted work.
Never treat a checkpoint or an interrupted operation as final simulation evidence.

When diagnosing a lost operation, record the operation type, tool, boundary,
setup, strategy, spacing, available memory, last native stage and checkpoint.
For Parallel Relief failures, inspect the clipping outline and actual target
overlap. Prefer an eligible Offset route, a simpler local bound or a
feature-specific operation if it can meet the same coverage and engagement
requirements. Empty output demands a geometry check before changing strategy.
For rotary finishing verify the axis, diameter, end buffers, cutter envelope
and preceding roughing stock. Try a different supported cutter or a defensible
spacing change only if reach and finish still meet the brief. If an alternative
requires intermediate stock removal, plan and verify that work too. Preserve
the roughing checkpoint and mark unsupported finishing unresolved. Never
silently replace finishing with roughing or count a fresh-blank simulation as
cumulative. Respect the original repair budget.

### Manual fallback and Preview

Checkpoint to a new native project before costly calculations and Preview. Record the input identity, setup, ordered operations, outputs already verified, next stage, elapsed time and checkpoint path/hash. Keep a durable copy when running on a disposable worker.

Use the event cursor and the Preview recovery criteria in [simulation inspection](inspection.md) to distinguish slow progress from a stall. With operator authorization, inspect the identified Studio session and accept its recognized project recovery prompt. On an irrecoverable stall, close or terminate only that session's identified Studio PID, relaunch the pinned executable, and reconnect with a single bridge owner. Preserve any recoverable work before replacing the document. An unknown dialog requires its own diagnosis.

Verify recovered document identity, placement, stock, setups, operation order and generated output against the checkpoint. Reopen the verified checkpoint if Studio offers a different project. Resume at the first unfinished stage, retaining recovery time and lost work in the record. Change or isolate a repeatedly failing operation within the case's repair budget.
