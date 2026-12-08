# Documentation guide

| Document | Purpose |
| --- | --- |
| [Project README](../README.md) | Supported features, source types, routes, and development commands |
| [Current handoff](NEXT-SESSION.md) | Installed build, recent verification, limitations, and remaining work |
| [Toolchain maintenance](toolchain.md) | Version pins, native rebuild policy, and compatibility exceptions |
| [Playback diagnostics](playback-diagnostics.md) | Local logs, replay/export commands, and interpreting failures |
| [CDN cookie playback](cdn-cookie-playback.md) | Cookie isolation, redirect behavior, and transport boundaries |
| [Player reliability](player-reliability/IMPLEMENTATION.md) | Automatic playback recovery and evidence |
| [Release notes](releases/) | Per-version change summaries |

## Keeping this small

- Update an existing guide when behavior changes. Add a guide only for a
  distinct, durable topic that does not fit one of these documents.
- Replace the current handoff; do not append superseded "current" sections.
- Keep per-run logs, screenshots, fixture outputs and scratch work outside the
  repository (`tmp/` is ignored).

## Historical records

Earlier plans, delivery manifests, design reviews, screenshots and session
notes were consolidated on 18 October 2026 into the local sibling archive:
[ARM-Nator documentation archive](../../ARM-Nator-documentation-archive-2026-10-18/README.md).
It is outside this Git checkout.

## Folder organization and local artifacts

- `apps/` contains application entry points and native integrations; `libs/`
  contains shared and domain libraries. `tools/` contains repository automation,
  including the optional production launcher `tools/build_and_run.sh`.
- `dist/apps/` and `dist/libs/` contain generated build output.
  `dist/executables/` contains the current packaged app.
- Native caches under `apps/electron-backend/ksplayer-metal/.build/` and
  `apps/electron-backend/native/build/`, dependencies and the vendored runtime
  are needed for normal development; keep them.
