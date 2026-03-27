#!/usr/bin/env bash
set -euo pipefail

TEENSY_INDEX_URL="${TEENSY_INDEX_URL:-https://www.pjrc.com/teensy/package_teensy_index.json}"

REQUIRED_LIBS=(
  "Adafruit ADS1X15"
  "Adafruit MAX31856 library"
  "HX711 Arduino Library"
)

require_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required command: $cmd"
    echo "Install arduino-cli first: https://arduino.github.io/arduino-cli/latest/installation/"
    exit 1
  fi
}

core_installed() {
  arduino-cli core list | awk '{print $1}' | grep -qx "teensy:avr"
}

usage() {
  cat <<USAGE
Usage:
  scripts/setup-teensy-cli.sh [--skip-sensor-libs]

Options:
  --skip-sensor-libs   Skip ADS1115/MAX31856/HX711 libraries.
USAGE
}

INSTALL_SENSOR_LIBS=1

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --skip-sensor-libs)
        INSTALL_SENSOR_LIBS=0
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

  echo "Updating core index..."
  arduino-cli core update-index --additional-urls "$TEENSY_INDEX_URL"

  if core_installed; then
    echo "Teensy core already installed (teensy:avr)."
  else
    echo "Installing Teensy core (teensy:avr)..."
    arduino-cli core install teensy:avr --additional-urls "$TEENSY_INDEX_URL"
  fi

  if [[ "$INSTALL_SENSOR_LIBS" -eq 1 ]]; then
    echo "Installing sensor libraries..."
    for lib in "${REQUIRED_LIBS[@]}"; do
      echo "  - $lib"
      arduino-cli lib install "$lib"
    done
  else
    echo "Skipping sensor libraries (--skip-sensor-libs)."
  fi

  echo "Done."
  echo "You can now flash firmware with:"
  echo "  npm run flash:board -- --port <PORT>"
}

main "$@"
