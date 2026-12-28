# Architecture and permissions

This page describes the local software boundary for operators and maintainers.

## Local processes and data

The Node process serves MCP over standard input/output. It validates requests, checks the configured Studio executable's exact SHA-256 and path, and obtains an exclusive connection lock. Frida temporarily loads bridge code into the running application. Native requests run serially on Studio's Qt UI thread.

The bridge reads supplied geometry, projects and the local cutter database. It can modify the active project and write requested project copies, geometry reports and screenshots. The tool catalog is read-only. Proposed project-local drill geometry uses a distinct interface and must be identified as proposed tooling.

The bridge installs no startup task or persistent service. Dependency installation may use the network. The selected agent client determines which prompts, tool results and images are sent to its model provider. Review that client's permissions and privacy settings for confidential designs.

Offline planning and guide tools run fixed Python helpers and do not attach to Studio. Their CAD parsers and dependencies still process supplied local files.

## Operational controls

- Attachment requires the supported executable and a single Studio instance.
- Project replacement, deletion and reordering use explicit native backup and state checks.
- File-writing tools reject existing destinations where their contracts require a fresh output.
- Unknown dialogs and uncertain native failures require inspection. A timeout does not establish that a mutation was cancelled.
- Safe disconnect waits for native callbacks to unwind. Restart Studio when ownership or process state is uncertain.
- The public tools provide CAM preparation and simulation. Machine-code export, machine-job submission and physical probing are outside the exposed tool surface.

Backups support recovery, but a sequence of native edits has no transactional rollback. A bridge defect can crash Studio. Calculated output, visual simulation, fixture suitability and dimensional acceptance each require their own checks. Preserve a reviewable project and report unresolved requirements.

Raw research probes use the maintained withDebugBridge entry point and can execute injected diagnostic code. Treat their source as trusted local development code and apply the same connection and executable checks.
