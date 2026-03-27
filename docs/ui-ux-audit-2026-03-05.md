# UI/UX Audit — Innospace Stand Console

Date: 2026-03-05  
Scope: `src/App.tsx`, `src/styles.css` (tab shell, global interaction styles, responsive behavior)

## Summary

- Reviewed the top-level navigation, event visibility, responsive control layouts, and keyboard interaction affordances.
- Implemented low-risk UI/UX fixes directly in this pass.

## Findings and Actions

### 1) Duplicate event surfaces in Events view

- **Issue:** When the **Events** tab is active, users saw both the full Events panel and the bottom event strip, creating repeated information and reducing usable vertical space.
- **Impact:** Medium (visual noise, reduced focus on primary event list).
- **Fix implemented:** Bottom event strip now hides while `activeTab === "events"`.
- **Files:** `src/App.tsx`

### 2) Tabs lacked explicit accessibility semantics

- **Issue:** Tab buttons were visually styled but missing tab roles and relationships (`tablist`, `tab`, `tabpanel`, `aria-selected`, `aria-controls`).
- **Impact:** High for keyboard/screen-reader clarity.
- **Fix implemented:** Added semantic tab roles/IDs and panel linkage for all primary views.
- **Files:** `src/App.tsx`

### 3) Weak keyboard focus visibility

- **Issue:** Interactive controls had no consistent, high-visibility focus ring.
- **Impact:** High for keyboard navigation confidence and accessibility.
- **Fix implemented:** Added global `:focus-visible` treatment for buttons/inputs/selects/textareas.
- **Files:** `src/styles.css`

### 4) Firmware flash layout was crowded/fragile

- **Issue:** Flash control row used a 3-column grid while rendering 5 controls, causing cramped wrapping and alignment instability.
- **Impact:** Medium (form readability and action discoverability).
- **Fix implemented:** Switched to responsive auto-fit grid and stabilized flash button alignment.
- **Files:** `src/styles.css`

### 5) Telemetry controls mobile breakpoint mismatch

- **Issue:** Mobile media query referenced `.telemetry-toolbar` but the component uses `.telemetry-head-controls`, so intended stacking behavior did not apply.
- **Impact:** Medium on narrow widths.
- **Fix implemented:** Updated media-query selector to `.telemetry-head-controls` and adjusted status alignment rules accordingly.
- **Files:** `src/styles.css`

### 6) Connection state chip lacked strong visual status cue

- **Issue:** Header connection chip text changed, but visual state (online/offline) was subtle.
- **Impact:** Medium for at-a-glance operations awareness.
- **Fix implemented:** Added explicit online/offline chip variants and polite live-region update.
- **Files:** `src/App.tsx`, `src/styles.css`

## Follow-up Recommendations (not yet implemented)

1. Add arrow-key navigation across top tabs (roving tabindex pattern).
2. Increase minimum typography size for dense control areas (especially telemetry selectors).
3. Add visual legend toggles for telemetry plots to support faster interpretation.
