# Toolchain maintenance

The current version pins live in [package.json](../package.json),
[.nvmrc](../.nvmrc), and [pnpm-workspace.yaml](../pnpm-workspace.yaml).
These files are authoritative; historical upgrade reports are not version
requirements for the current checkout.

## Updating pins

- Change `engines.node`, `devEngines.runtime.version`, and `.nvmrc` together.
- Change `engines.pnpm` and the integrity-pinned `packageManager` together.
- Use the direct Node installation and install the pinned pnpm version.
- Refresh the lockfile, then verify `pnpm install --frozen-lockfile` and
  `pnpm verify:environment` before running relevant tests, lint, and builds.
- Shell Node/pnpm, Electron's embedded Node, and native build tools are
  separate runtimes. Electron's embedded Node does not follow the shell pin.

## Compatibility exceptions

Strict engine and peer checks remain enabled. `pnpm-workspace.yaml` contains
narrow version-specific exceptions for `nx-electron` Nx peers, plus its build
dependency extensions, and for the `@emnapi` peers of the optional wasm32
fallback of `oxc-parser` (never installed on darwin-arm64).
The local `nx-electron` patch is registered there as well. Review those
exceptions when upgrading the named packages; do not broaden them globally.

`overrides` pins patched versions of transitive packages that have security
advisories. Entries keyed by an exact old version stop matching once the parent
upgrades; `pnpm install` reports those, and they should then be removed. The
range and parent-scoped entries lift build and test tooling (`minimatch`,
`glob`, `tar`, `serialize-javascript`, and `esbuild` under the deprecated
`@esbuild-kit` loader used by `drizzle-kit`) to patched majors with the same
API. `tar` 8 is applied only under `app-builder-lib`: `node-gyp` 12/13 still
extract Electron headers through the stream form that `tar` 8 removed ("extract
needs input or file"). Local builds hide that because cached headers or the
`better-sqlite3` prebuilds skip extraction; CI does not. The remaining
`pnpm audit` findings are `tar@7` under `node-gyp` and `glob@7` inside
`@electron/asar` and `rimraf`; both need upstream releases.

## Native artifacts

Use `pnpm dev` for ordinary development. The existing fingerprint checks reuse
native player artifacts when their inputs and toolchains are unchanged.
After changes to Electron, native dependencies, Swift/Metal/MPV inputs, or
relevant build configuration, run the applicable rebuild and verify the
packaged application. Production lifecycle commands may perform native
checks/rebuilds; see the project README for current commands.

Record actual verification and outstanding failures in the current handoff.
The archived upgrade report retains the earlier migration and test history.
