# Repository Guidelines

## Project Structure & Module Organization
- `src/`: React renderer UI. Main screens live in `src/components/`, shared state hooks in `src/hooks/`.
- `electron/`: Electron main/preload process, serial control, logging, recording, firmware flashing, and the control engine.
- `shared/`: cross-process types, defaults, validation schemas, and control logic used by both renderer and Electron.
- `tests/`: Vitest coverage for logic, control-engine safety flows, replay, config loading, and serial validation. Reusable fakes live in `tests/testDoubles.ts`.
- `firmware/`: Teensy ECU firmware and related hardware-side sketches.
- `scripts/`: flashing and environment setup helpers.

## Build, Test, and Development Commands
- `npm run dev`: starts renderer, Electron main/preload builds, and launches the desktop app.
- `npm test`: runs the Vitest suite.
- `npm run typecheck`: runs strict TypeScript checking with `tsc --noEmit`.
- `npm run build`: produces production renderer and Electron bundles in `dist-renderer/` and `dist-electron/`.
- `npm run flash:ports`: lists available flash ports.
- `npm run flash:board -- --port /dev/cu.usbmodemXXXX`: compiles and uploads the Teensy firmware.

## Coding Style & Naming Conventions
- Use TypeScript with existing strict typing patterns and explicit control/state interfaces.
- Follow the repository’s current formatting: 2-space indentation, semicolons, double quotes, and small focused functions.
- React components use `PascalCase` filenames and exports, hooks use `camelCase` with a `use` prefix, and tests use `*.test.ts`.
- Keep shared protocol and safety logic in `shared/` or `electron/`, not in renderer components.

## Testing Guidelines
- Add or update Vitest coverage for any control-path, replay, schema, or serial-session change.
- Prefer targeted tests near existing patterns, for example `tests/controlEngine.safety.test.ts`.
- Use fakes instead of real hardware during tests; extend `tests/testDoubles.ts` when new serial behaviors are needed.
- Before opening a PR, run: `npm test && npm run typecheck && npm run build`.

## Commit & Pull Request Guidelines
- Git history is not available in this workspace, so use short imperative commit subjects such as `Harden abort fallback` or `Add replay fault coverage`.
- Keep commits scoped to one change area when possible.
- PRs should describe operator impact, note whether ECU wire protocol behavior changed, link related issues, and include screenshots for renderer changes.

## Safety & Configuration Notes
- Treat protocol compatibility with the stand controller as a hard constraint unless a change is explicitly planned across firmware and host.
- Relay mappings are limited to channels `1..8`; preserve safe defaults and validate config changes before applying them.
