#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEENSY_INDEX_URL="${TEENSY_INDEX_URL:-https://www.pjrc.com/teensy/package_teensy_index.json}"
FQBN="${TEENSY_FQBN:-teensy:avr:teensy41}"
PORT="${TEENSY_PORT:-}"
SKETCH_DIR="$ROOT_DIR/firmware/unified_ecu"
AUTO_SETUP=0
LIST_PORTS=0
VERIFY_ONLY=0

usage() {
  cat <<USAGE
Usage:
  scripts/flash-teensy.sh [options]

Options:
  --port <PORT>         Serial port (or set TEENSY_PORT)
  --fqbn <FQBN>         Board FQBN (default: teensy:avr:teensy41)
  --sketch <DIR>        Sketch directory (default: firmware/unified_ecu)
  --verify-only         Compile only, do not upload
  --list-ports          List ports and exit
  --auto-setup          Run scripts/setup-teensy-cli.sh before compile/upload
  -h, --help            Show this help

Examples:
  npm run flash:board -- --port /dev/cu.usbmodem1234561
  npm run flash:board -- --port /dev/cu.usbmodem1234561 --fqbn teensy:avr:teensy41
  npm run flash:board -- --verify-only
USAGE
}

require_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required command: $cmd"
    exit 1
  fi
}

teensy_core_installed() {
  arduino-cli core list | awk '{print $1}' | grep -qx "teensy:avr"
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --port)
        PORT="$2"
        shift 2
        ;;
      --fqbn)
        FQBN="$2"
        shift 2
        ;;
      --sketch)
        SKETCH_DIR="$2"
        shift 2
        ;;
      --verify-only)
        VERIFY_ONLY=1
        shift
        ;;
      --list-ports)
        LIST_PORTS=1
        shift
        ;;
      --auto-setup)
        AUTO_SETUP=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        echo "Unknown argument: $1"
        usage
        exit 1
        ;;
    esac
  done
}

main() {
  parse_args "$@"
  require_cmd arduino-cli

  if [[ "$AUTO_SETUP" -eq 1 ]]; then
    "$ROOT_DIR/scripts/setup-teensy-cli.sh"
  fi

  if ! teensy_core_installed; then
    echo "Teensy core (teensy:avr) is not installed."
    echo "Run: npm run flash:setup"
    exit 1
  fi

  if [[ "$LIST_PORTS" -eq 1 ]]; then
    arduino-cli board list
    exit 0
  fi

  if [[ ! -d "$SKETCH_DIR" ]]; then
    echo "Sketch directory not found: $SKETCH_DIR"
    exit 1
  fi

  echo "Compiling ECU sketch $SKETCH_DIR ($FQBN)..."
  arduino-cli compile \
    --fqbn "$FQBN" \
    --warnings default \
    --additional-urls "$TEENSY_INDEX_URL" \
    "$SKETCH_DIR"

  if [[ "$VERIFY_ONLY" -eq 1 ]]; then
    echo "Verify-only complete."
    exit 0
  fi

  if [[ -z "$PORT" ]]; then
    echo "Missing port. Use --port <PORT> or set TEENSY_PORT."
    echo "Tip: npm run flash:ports"
    exit 1
  fi

  echo "Uploading ECU firmware to $PORT..."
  arduino-cli upload \
    --fqbn "$FQBN" \
    --port "$PORT" \
    --additional-urls "$TEENSY_INDEX_URL" \
    "$SKETCH_DIR"

  echo "Flash complete."
}

main "$@"
