# Toolpath Copilot

If asked to install or maintain this project, follow [INSTALL.md](INSTALL.md). Use the current coding client. Do not configure unrelated harnesses. Create jobs outside this repository.

For machining requests, begin with [the entry skill](skills/toolpath-copilot/SKILL.md) and the project-specific instructions. Read [CAM](skills/makera-cam/SKILL.md) before Studio work. For a complete proposal apply [bulk clearing and local refinement](skills/makera-bulk-local-refinement/SKILL.md) unless another strategy was requested. Respect interactive checkpoints. Preserve manual work. Do not run physical machine jobs.

Keep Studio operations serial. Preserve executable pins and document ownership checks. Keep dependency installation, datasets, user projects, credentials and personal configuration out of Git. Maintain standalone offline tests with synthetic inputs. Run npm test from a prepared checkout. Use tests/install-test.ps1 with a compatible installation to verify onboarding without a live attachment. Update docs/capabilities.md for behavior changes.
