# Agent Note: Resolve native bindings from their entry package

Status: implemented

English | [中文](2026-08-18-pnpm-native-binding-resolution.zh.md)

## Problem

The published `dsh` CLI installs `node-addon-require-builtin`, which delegates platform selection to `node-addon-native-custom-loader` and carries the selected native package as its own optional dependency. The custom loader performs the platform-package `require()` from its own module location. npm and pnpm's local virtual store commonly expose a hoisted copy along that ancestor path, but pnpm's global virtual store gives the custom loader a separate content-addressed package root. The platform package remains installed and visible from `node-addon-require-builtin`, yet is invisible from the custom loader, so the entry throws `No usable native binding found`.

Cordis treated the native bridge as optional and continued without Node's internal ESM loader. Bare plugin imports then resolved from the vendored Loader package instead of the profile or installed application, producing secondary `Cannot find module` errors for packages that were present on disk.

## Decision

`ModuleLoader` keeps the existing resolution order: an explicitly exposed Node internal module wins, followed by the normal `node-addon-require-builtin` entry. If the entry fails, Loader resolves that entry's exported `package.json`, creates a `require` anchored there, asks `node-addon-native-custom-loader` for the current platform package name, and loads that platform package from the entry's dependency directory. Loader calls the resulting binding directly.

The platform package remains an optional dependency of `node-addon-require-builtin`; Cordis does not duplicate the platform matrix in its own manifest. A fixed native entry continues to win on the first attempt, so the anchored path is a compatibility fallback rather than a competing loader.

## Alternatives considered

**Require each platform package directly from Cordis.** Rejected because Cordis would duplicate the native package's platform and libc selection rules and would have to declare every platform artifact itself.

**Require pnpm users to enable hoisting or disable the global virtual store.** Rejected because installation topology is not part of Loader's API, and changing user-level pnpm settings affects unrelated packages.

**Wait for a new native entry release.** Rejected because published DSH versions already accept native-entry releases with this dependency layout. Keeping the fallback in the integration point protects those versions and becomes inert when the entry package resolves its binding itself.

**Relaunch DSH with `--expose-internals`.** Rejected because it makes a Node internal-access flag part of every launcher and subprocess rather than resolving an installed dependency from its declared owner.

## Consequences

The compatibility fallback performs three additional package resolutions only after the normal native entry fails, and it remains inactive when optional-package loading is explicitly disabled. If both native paths fail, Loader retains the ordinary dynamic-import behavior and its existing optional-peer semantics; this change does not broaden native platform support or improve that final diagnostic.

`apps/cli/tests/native-loader-layout.spec.ts` copies the three real packages into separate roots, links the platform package only beneath its declared entry owner, proves the unmodified entry cannot load it, and requires `ModuleLoader.fromInternal()` to succeed without `--expose-internals` or ambient Node search paths.
