# Toolpath Copilot

Prepare an editable Makera Studio CAM project from a STEP file with a coding agent. Discuss cutters, stock and setup choices in chat. Review the model, placement, simulated stock, cutting events and accuracy in an offline 3D dashboard.

## Give this repository to your agent

> Install Toolpath Copilot from this repository for my current coding agent. Read INSTALL.md, verify my Studio build, install the dependencies and run the offline doctor. Preserve my settings and existing projects.

Use a trusted checkout or give the agent its repository URL. No separate Toolpath Copilot executable or API key is required. Windows x64 and a compatible, separately installed copy of Makera Studio are required. The integration uses temporary Frida instrumentation and checks the exact Studio and dexeltool.dll builds. Review [how the bridge works](docs/trust.md) before installation.

After installation, start a new session if your client needs one to discover skills. Try this prompt.

> Work on my Housing.step file. Ask me before each operation and show me the simulation after roughing.

Each job has its own local Git history, input, native saves and dashboard. Questions and approvals stay in chat. Keep the entire folder, including ignored artifacts, when moving or backing it up. Ask the agent to refresh a moved job or update the installation. Saved projects and dashboards remain local.

## Learn more

- [Installation, supported versions and maintenance](INSTALL.md)
- [Guided workflow](skills/makera-interactive-cam/SKILL.md) and [project tools](skills/makera-interactive-cam/tools.md)
- [CAM capabilities and limitations](docs/capabilities.md)
- [Contributing and offline tests](AGENTS.md)

This unofficial integration supports preparation and review. It does not send jobs to a machine. Review geometry, workholding, tooling and unresolved issues before use. The software cannot certify a physical setup.

MIT for original code. See [third-party notices](THIRD_PARTY_NOTICES.md).
