#!/bin/sh
# Build, validate, fit-test and render reward accessories: the named ones, or every build_*.py.
#   sh characters/blender/rewards/check.sh [names]
# Build scripts kept elsewhere (another repository) are checked the same way:
#   REWARD_SCRIPTS   the folder holding build_<name>.py        (default: this folder)
#   REWARD_OUT       where <name>/asset.glb and asset.md go    (default: characters/rewards)
#   REWARD_PREVIEWS  where <name>.png, dodi wearing it, goes   (default: $REWARD_OUT/previews)
# A line "# preview: VIEW [SCALE]" in a build script picks the side its tile is rendered from.
set -e
KIT=$(cd "$(dirname "$0")" && pwd)
APP=$(cd "$KIT/../../.." && pwd)
SCRIPTS=$(cd "${REWARD_SCRIPTS:-$KIT}" && pwd)
OUT=${REWARD_OUT:-$APP/characters/rewards}
PREVIEWS=${REWARD_PREVIEWS:-$OUT/previews}
mkdir -p "$OUT" "$PREVIEWS"
OUT=$(cd "$OUT" && pwd)
PREVIEWS=$(cd "$PREVIEWS" && pwd)
export REWARD_OUT="$OUT"
cd "$APP"
[ $# -gt 0 ] || set -- $(ls "$SCRIPTS"/build_*.py | sed 's/.*build_\(.*\)\.py/\1/')
status=0
for name in "$@"; do
  glb=$OUT/$name/asset.glb
  log=$PREVIEWS/.fit-$name.log
  rm -f "$glb"  # a failed build must not be judged by an older file
  blender --background --python-exit-code 1 --python "$SCRIPTS/build_$name.py" 2>&1 | grep "^\[$name\]\|Error\|Traceback\|^  File\|RuntimeError\|no reward kit" || true
  [ -f "$glb" ] || { echo "FAIL  $name: the build wrote no asset.glb"; status=1; continue; }
  python3 characters/validate.py "$glb" | tail -n 1
  blender --background --python-exit-code 1 --python characters/tests/accessory_fit.py -- characters/dodi/dodi.glb "$glb" 2>&1 \
    > "$log" || status=1
  grep "^FAIL" "$log" | sed 's/, [a-z]* @ [0-9.]*s\(, jaw [0-9]*°\)\?:/, in a clip:/' | sort | uniq -c | sort -rn | head -4
  grep "^PASS.* rest:\|failing pose" "$log"; rm -f "$log"
  socket=$(python3 -c "import json,struct,sys;d=open(sys.argv[1],'rb').read();n=struct.unpack('<I',d[12:16])[0];print(json.loads(json.loads(d[20:20+n])['scenes'][0]['extras']['accessory'])['socket'])" "$glb")
  case $socket in
    socket_back) view=back; target=0,0.1,0.56; scale=0.95 ;;
    socket_neck) view=three-quarter; target=0,-0.16,0.6; scale=0.85 ;;
    *) view=three-quarter; target=0,-0.2,0.76; scale=0.72 ;;
  esac
  hint=$(sed -n 's/^# preview: *\([a-z-]*\) *\([0-9.]*\).*/\1 \2/p' "$SCRIPTS/build_$name.py" | head -n 1)
  if [ -n "$hint" ]; then  # an item that shows best from another side
    set_view=${hint%% *}; set_scale=${hint#* }
    view=$set_view; [ -z "$set_scale" ] || scale=$set_scale
  fi
  work=$PREVIEWS/.work-$name
  blender --background characters/dodi/dodi.blend --python-exit-code 1 --python characters/blender/preview.py -- \
    --views $view --accessory "$glb" --out "$work" --target=$target --scale $scale >/dev/null 2>&1
  mv "$work/$view.png" "$PREVIEWS/$name.png" && rm -rf "$work"
  echo "      $name: $PREVIEWS/$name.png"
done
exit $status
