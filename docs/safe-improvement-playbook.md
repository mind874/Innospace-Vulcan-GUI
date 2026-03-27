# Safe Improvement Playbook

Date: 2026-03-05  
Scope: Bug fixes, UX polish, tests, and docs with **no core behavior changes**

## Goal

Ship low-risk quality improvements while preserving the current control and safety model of the Innospace Stand Console.

## Core Behavior Contract (Must Not Change)

1. **Safety state machine semantics remain unchanged** (`SAFE`, `MANUAL`, `ARM`, `AUTOSEQ_RUNNING`, `ABORTED_SAFE`).
2. **Critical output gating remains enforced** (MOV/MFV + igniters restricted to ARM/AUTOSEQ contexts).
3. **Abort behavior remains immediate and dominant** (all outputs de-energized on `ABORT`).
4. **Packet protocol compatibility remains stable**:
   - Telemetry is newline-delimited JSON from ECU at high rate.
   - Command packet shapes (`SET_RELAY`, `ARM`, `DISARM`, `ABORT`, `SEQ_START`, `SEQ_STOP`, etc.) stay backward compatible.
5. **Firmware remains source of truth for runtime state**; GUI reflects/requests state, but does not redefine safety authority.

## Safe Change Categories

These changes are considered low-risk when they do not violate the contract above:

- UI accessibility improvements (ARIA roles, focus visibility)
- Responsive layout fixes
- Visual status clarity improvements
- Documentation updates
- Test additions/maintenance

## Change Boundaries

- Prefer changes in presentation and docs unless a bug fix is strictly required.
- Avoid modifications to relay gating logic, abort paths, IPC command contracts, or firmware protocol keys unless explicitly requested and validated.
- Keep fixes minimal and isolated.

## Validation Checklist

Run this checklist after each safe-improvement batch:

1. **Type safety**
   - `npm run typecheck`
2. **Automated tests**
   - `npm run test`
3. **Lint/format check for touched docs**
   - `npx --yes prettier --check docs/safe-improvement-playbook.md docs/ui-ux-audit-2026-03-05.md`
4. **Build sanity (renderer + Electron bundles)**
   - `npm run build`
5. **Manual smoke pass (end-to-end)**
   - Launch app with `npm run dev`
   - Verify: connect/disconnect indicator, tab navigation, event visibility behavior, telemetry controls responsiveness.
   - Confirm no unexpected state transitions or command behavior changes.

## Regression Guardrails

Before release, confirm:

- No change to command payload fields sent to ECU
- No change to safety-critical channel gating rules
- No regression in abort/disarm flow
- No duplicate/hidden critical event visibility in normal operator flow

## Related Docs

- `README.md` (architecture, protocol, flashing)
- `docs/ui-ux-audit-2026-03-05.md` (implemented UX fixes and rationale)
