# H: a folder with build/ (a build of mast) and repo/ (a checkout of it). See README.md.
: "${H:?set H to the folder described in README.md}"
export H TMPDIR="$H/tmp" HOME="$H/tmp/home" NO_COLOR=1
mkdir -p "$HOME"
mast(){ node "$H/build/dist/cli/index.js" "$@"; }
