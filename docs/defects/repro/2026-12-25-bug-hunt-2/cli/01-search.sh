. "$(dirname "$0")/env.sh"
P=$(mktemp -d $TMPDIR/s1-XXXX); cd $P; mkdir -p src docs
node -e '
const fs=require("fs");
// 60 functions that mention invoice a lot, one interface that mentions it once
for(let i=0;i<60;i++)fs.writeFileSync(`src/f${i}.ts`,`export function invoiceStep${i}(invoice: string) { return invoice + invoice; }\n`);
fs.writeFileSync("src/zz.ts",`export interface LedgerRow {\n  a: string; b: string; c: string; d: string; e: string; f: string;\n  /** totals of every quarter and region, long text to dilute the score ${"lorem ipsum dolor ".repeat(20)} */\n  g: string; invoice: string;\n}\n`);
fs.writeFileSync("src/uni.ts",`export function größeBerechnen(x: number) { return x; }\nexport const label = "請求書を印刷する";\nexport function café() { return 1; }\nexport function id() { return 1; }\nexport function db(){ return 2; }\n`);
fs.writeFileSync("src/a.tsx",`export function PanelView() { return null; }\n`);
fs.writeFileSync("docs/x.md",`# Größe\n\n請求書を印刷する方法 текст документа\n`);
'
mast index . 
echo "--- interface filter"; mast search invoice -t interface; echo "exit $?"
echo "--- same with limit 50"; mast search invoice -t interface -n 50 | head -3
for q in größeBerechnen 請求書 текст документа café id db '"' '*' 'NEAR(' 'a:b' '' ; do echo "--- q=[$q]"; mast search "$q" -n 2 | grep -v '^    ' ; echo "exit ${PIPESTATUS[0]}"; done
echo "--- globs for PanelView/invoiceStep3"
for g in 'src/**/*.{ts,tsx}' 'src/a.tsx' './src/a.tsx' 'src' 'src/' '**/*.ts?' 'src/[a-z].tsx' "$P/src/a.tsx" '!docs/**'; do echo "[$g]"; mast search PanelView -f "$g" -n 2 | grep -v '^    '|head -4; done
