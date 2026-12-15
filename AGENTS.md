# Agents – MMM-SynPhotoSlideshow

Multi-agent workflow for the reliable-playback redesign. Details live in:

- `.cursor/rules/` – always-on and file-scoped project rules
- `.cursor/agents/` – reusable subagent definitions (invoke with `/name` or by delegation)
- `docs/IMPLEMENTATION_PLAN.md` – gates and ownership
- `docs/ARCHITECTURE.md` – target interfaces

## Roles

| Agent          | Definition                       | Owns                                                                          |
| -------------- | -------------------------------- | ----------------------------------------------------------------------------- |
| Lead Architect | (this session)                   | Shared interfaces, `src/test-utils/**`, `scripts/**`, docs, `.cursor/**`      |
| A Catalog      | `/catalog-engineer`              | Synology client/manager, catalog service, `src/regression/catalog/**`         |
| B Playback     | `/playback-engineer`             | Playback engine/store, SlideshowController, `src/regression/playback/**`      |
| C Frontend     | `/frontend-diagnostics-engineer` | ModuleController, node_helper, ACK, diagnostics, `src/regression/frontend/**` |
| D Perf/Sec     | `/performance-security-engineer` | Cache, ImageProcessor, MemoryMonitor, Exif, Config, Logger, security hygiene  |
| E QA           | `/qa-engineer` (readonly)        | Independent verification; may add `src/regression/qa/**` when asked           |

Agents must not edit each other’s files without Lead coordination. Parallel work uses separate git worktrees.

## Safety (non-negotiable)

No real NAS, no production MagicMirror changes, no `git push`, no secrets in tests/docs/commits. Synthetic data only. See `.cursor/rules/project-safety.mdc`.
