#!/bin/sh
# usage: scen.sh <label> <file> <new content> [<file2> <content2>]  : base -> edit -> incremental+compare -> restore -> incremental+compare
S=<scratch>
$S/mk6.sh $S/p6 >/dev/null
cd $S/p6
label="$1"; shift
rm -rf $S/_orig; mkdir $S/_orig
files=""
while [ $# -gt 0 ]; do
  f="$1"; c="$2"; shift 2; files="$files $f"
  [ -f "src/$f" ] && cp "src/$f" "$S/_orig/$f"
  if [ "$c" = "__DELETE__" ]; then rm "src/$f"; else printf '%s\n' "$c" > "src/$f"; fi
done
$S/inc.sh $S/p6 "$label [edit]"
for f in $files; do if [ -f "$S/_orig/$f" ]; then cp "$S/_orig/$f" "src/$f"; else rm -f "src/$f"; fi; done
$S/inc.sh $S/p6 "$label [restore]"
