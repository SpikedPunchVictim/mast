. "$(dirname "$0")/env.sh"
P=$(mktemp -d "$TMPDIR/s2 sp-XXXX"); cd "$P"
echo "=== A: CLAUDE.md whose END marker was lost"
printf '# Mine\n\n' > CLAUDE.md; mast skill --install >/dev/null
sed -i '' '/END mast skill/d' CLAUDE.md
printf '\n## My rules\n\nNever delete production.\n' >> CLAUDE.md
grep -c 'Never delete production' CLAUDE.md
mast skill --install; echo "exit $?"; echo "user lines after run 1: $(grep -c 'Never delete production' CLAUDE.md)"
sed -i '' 's/mast_search/mast_search /' CLAUDE.md
mast skill --install; echo "exit $?"; echo "user lines after run 2: $(grep -c 'Never delete production' CLAUDE.md)"
echo "=== A2: stray END first (block grows)"
printf '<!-- END mast skill -->\n# Mine\n' > CLAUDE.md
for i in 1 2 3; do mast skill --install >/dev/null; echo "run $i: $(grep -c 'BEGIN mast skill' CLAUDE.md) blocks $(wc -c < CLAUDE.md) bytes"; done
echo "=== A3: zed --remove with lost END then install"
rm CLAUDE.md; printf '# Z\n' > .rules; mast setup zed >/dev/null; sed -i '' '/END mast skill/d' .rules; printf '\nMY ZED RULE\n' >> .rules
mast setup zed; echo "exit $? rule: $(grep -c 'MY ZED RULE' .rules)"; mast setup zed --remove; echo "exit $? rule: $(grep -c 'MY ZED RULE' .rules)"; cat .rules | head -5; rm .rules
echo "=== B: Latin-1 AGENTS.md"
printf '# R\xe8gles\n' > AGENTS.md; mast skill --install; echo "exit $?"; head -1 AGENTS.md | xxd
echo "--- UTF-16"; printf '# Rules\nkeep\n' | iconv -t UTF-16 > AGENTS.md; mast skill --install; head -c 24 AGENTS.md | xxd; rm AGENTS.md
echo "=== C: JSON numbers"
mkdir -p .cursor; printf '{\n  "version": 1,\n  "id": 12345678901234567890,\n  "ratio": 1.0,\n  "s": "caf\\u00e9",\n  "hooks": {}\n}\n' > .cursor/hooks.json; mast setup cursor | head -3; cat .cursor/hooks.json | head -6
echo "=== D: setup on a missing folder"
mast setup cursor ./nope-typo; echo "exit $?"; find nope-typo -type f
mast setup windsurf ./nope2; echo "exit $?"; find nope2 -type f
mast skill --install ./nope3; echo "exit $?"
echo "=== E: init options"
mkdir -p e/src/gen e/src/tmp; cd e; echo 'export const a=1' > src/a.ts; echo 'export const g=1' > src/gen/g.ts; echo 'export const t=1' > src/tmp/t.ts
mast init --exclude '**/{gen,tmp}/**'; echo "exit $?"; mast walk --files | tail -4; mast walk | grep exclude; rm -rf .mast
mast init --extensions '*.ts'; echo "exit $?"; rm -rf .mast; mast init --extensions ''; echo "exit $?"; mast search 'const' ; echo "exit $?"; mast status | grep -E 'fresh|indexed_files'; rm -rf .mast
echo '{"exclude_patterns":["**/{gen,tmp}/**"]}' > mast.config.json; mast index; mast walk --files | tail -2
echo "file_pattern with same glob: $(mast search 'const a' -f 'src/{a,b}.ts' | head -1)"
