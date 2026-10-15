#!/bin/zsh
# ADR 021 live check: A holds, B waits; A quits cleanly (pipe closes), B takes over;
# then B is SIGKILLed and a third server C must take over after the stale window.
L=$SCRATCH
CLI=<mast>/dist/cli/index.js
P=$L/proj; S=$P/.mast; cd $P; export NO_COLOR=1; unset FORCE_COLOR
rm -rf $S
( sleep 8 ) | node $CLI serve --state-dir $S > /dev/null 2> $L/a.err &
sleep 3
( sleep 60 ) | node $CLI serve --state-dir $S > /dev/null 2> $L/b.err &
sleep 3
echo "t=6 writer: $(cat $S/writer.json)"
echo "  A: $(cat $L/a.err | tr '\n' '|')"; echo "  B: $(cat $L/b.err | tr '\n' '|')"
sleep 9
echo "t=15 (A's pipe closed at t=8) writer: $(cat $S/writer.json 2>&1)"
echo "  B: $(cat $L/b.err | tr '\n' '|')"
B=$(pgrep -f "serve --state-dir $S" | head -1); echo "  running serves: $(pgrep -f "serve --state-dir $S" | tr '\n' ' ')"
kill -9 $B; echo "t=15 SIGKILL B ($B)"
( sleep 40 ) | node $CLI serve --state-dir $S > /dev/null 2> $L/c.err &
sleep 2
echo "t=17 writer.json: $(cat $S/writer.json 2>&1)"
sleep 16
echo "t=33 writer: $(cat $S/writer.json 2>&1)"; echo "  C: $(cat $L/c.err | tr '\n' '|')"
for p in $(pgrep -f "serve --state-dir $S"); do kill -9 $p; done
