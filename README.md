# Innospace Vulcan GUI

Electron + React + TypeScript control software for the Innospace Vulcan stand controller connected directly to the stand-side laptop over USB serial.

## Current Architecture

- Stand laptop runs this app locally
- Operator accesses that laptop by remote desktop
- Stand controller connects to the stand laptop over direct USB
- Newline-delimited JSON packets
- ECU sends telemetry at 100 Hz
- GUI sends event-driven commands
- ECU firmware is safety authority
- DAQ-forwarded channels supported over the controller's local `Serial1` feed (`p1_v..p9_v`, `tc1_C..tc4_C`)

## Features

- Stand modes: `SAFE`, `MANUAL`, `ARM`, `AUTOSEQ_RUNNING`, `ABORTED_SAFE`
- Output controls for 6 channels:
  - Ox Tank Press (CH8), MOV (CH2), Igniter 1 (CH5)
  - Fuel Tank Press (CH7), MFV (CH1), Igniter 2 Backup (CH6)
- Manual vent valves assumed (no vent outputs in software)
- Critical output gating (MOV/MFV + igniters restricted to ARM/AUTOSEQ)
- Abort-to-safe behavior
- Autosequence editor and execution
- Session logging for telemetry/events/autosequence
- Two-point per-channel pressure calibration (raw volts -> engineering units)
- Low-voltage sensor fault detection (0 V threshold configurable)

Default sensor naming in GUI:

- Pressure:
  - `p1_v`: Chamber Pressure
  - `p2_v`: Fuel Injection Pressure
  - `p3_v`: Ox Injection Pressure
  - `p4_v`: Fuel Upstream
  - `p5_v`: Ox Upstream
  - `p6_v`: Fuel dp
  - `p7_v`: Ox dp
  - `p8_v`: Ox Tank Pressure
  - `p9_v`: Fuel Tank Pressure
- Thermocouples:
  - `tc1_C`: Ox Flow Temperature
  - `tc2_C`: Fuel Flow Temperature
  - `tc3_C`: Chamber Temp 1
  - `tc4_C`: Chamber Temp 2

## Project Layout

- `electron/` desktop backend (serial, state machine, IPC)
- `src/` renderer UI (React)
- `shared/` shared types, logic, defaults, validation
- `firmware/unified_ecu/unified_ecu.ino` single-board Teensy firmware
- `ECU3.21.v1.ino` direct-USB stand firmware that speaks the app's JSON protocol on `Serial` and reads DAQ CSV on `Serial1`
- `scripts/` Teensy CLI setup and flashing helpers

## App Development

```bash
npm install
npm run dev
```

Production build:

```bash
npm run build
```

## Packaging

Distributable builds are produced with `electron-builder` and written to `release/`.

Windows portable `.exe`:

```bash
npm run dist:win
```

macOS distributables:

```bash
npm run dist:mac
```

Unsigned unpacked app bundle for quick local validation:

```bash
npm run dist:dir
```

Notes:

- Signing is disabled by default for these scripts.
- The packaged app icon comes from `build/icon.png`.
- `build/icon.png` is currently copied from `~/Downloads/chimp-photo.png`.

## Firmware Flashing (Optional)

This repo supports flashing via `arduino-cli`.

### 1) Install Teensy core

```bash
npm run flash:setup
```

Skip sensor libs only if you are compiling a different sketch:

```bash
bash scripts/setup-teensy-cli.sh --skip-sensor-libs
```

### 2) Find serial port

```bash
npm run flash:ports
```

### 3) Compile + upload firmware

```bash
npm run flash:board -- --port /dev/cu.usbmodemXXXX
```

Default unified firmware pin map:

- Relay CH1..CH8 -> D2..D9
- HX711 DT/SCK -> D14/D15
- MAX31856 CS -> D16
- ADS1115 -> I2C (`0x48`)

Optional:

- `--fqbn teensy:avr:teensy41`
- `--verify-only` (compile only)
- `--sketch <DIR>` (override sketch path)

Environment variables:

- `TEENSY_PORT`
- `TEENSY_FQBN` (default: `teensy:avr:teensy41`)

Example:

```bash
TEENSY_PORT=/dev/cu.usbmodemXXXX TEENSY_FQBN=teensy:avr:teensy41 npm run flash:board
```

## Direct USB Stand Firmware

Direct-USB sketch:

- `ECU3.21.v1.ino`

Notes:

- It speaks the same JSON host protocol as the Electron app expects.
- It reads DAQ CSV on `Serial1` at `460800`.
- If you use an Arduino Due native USB port, set `HOST_PORT` to `SerialUSB`.

## Unified ECU Packet Protocol

Telemetry packet (`ECU -> GUI`, 100 Hz):

```json
{
  "p1": 0.0,
  "p2": 0.0,
  "p3": 0.0,
  "p4": 0.0,
  "p5": 0.0,
  "p6": 0.0,
  "p7": 0.0,
  "dp1": 0.0,
  "dp2": 0.0,
  "t1": 0.0,
  "t2": 0.0,
  "t3": 0.0,
  "t4": 0.0,
  "l1": 0.0,
  "manual_mode": 0,
  "abort": 0,
  "armed": 0,
  "seq_state": 0
}
```

DAQ-forwarded raw channels may also be included:

```json
{
  "p1_v": 1.234,
  "p2_v": 1.221,
  "p3_v": 0.842,
  "p4_v": 0.801,
  "p5_v": 0.755,
  "p6_v": 0.700,
  "p7_v": 0.655,
  "p8_v": 0.602,
  "p9_v": 0.581,
  "tc1_C": 31.2,
  "tc2_C": 30.7,
  "tc3_C": 29.8,
  "tc4_C": 30.1
}
```

Command packets (`GUI -> ECU`):

- `{ "cmd": "SET_RELAY", "ch": 1..8, "val": 0|1 }`
- `{ "cmd": "ARM" }`
- `{ "cmd": "DISARM" }`
- `{ "cmd": "ABORT" }`
- `{ "cmd": "SEQ_START" }`
- `{ "cmd": "SEQ_STOP" }`

GUI extension commands also accepted by firmware:

- `{ "cmd": "SET_MANUAL", "val": 0|1 }`
- `{ "cmd": "CLEAR_ABORT" }`
- `{ "cmd": "PING" }`

## Safety Notes

- `ABORT` de-energizes all relay channels immediately.
- Critical relay channels are blocked unless armed/sequence-active.
- GUI should treat ECU telemetry as the source of truth for state.
- Pressure channels at/below low-voltage threshold are flagged as sensor faults.
