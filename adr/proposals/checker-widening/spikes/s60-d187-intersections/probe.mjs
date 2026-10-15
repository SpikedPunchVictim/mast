import ts from 'typescript';
const src = `
class Tool { run(): void {} runT(a: string): void {} }
class Other { run(): void {} runT(a: number): void {} }
class Holder { tool!: Tool; name!: string }
interface Extra { tool: Other }
export function sameSig(x: Holder & { tool: Other }): void { x.tool.run(); }
export function diffSigStr(x: Holder & { tool: Other }): void { x.tool.runT('a'); }
export function diffSigNum(x: Holder & { tool: Other }): void { x.tool.runT(1); }
export function named(x: Holder & Extra): void { x.tool.run(); }
export function omit(x: Omit<Holder,'tool'> & { tool: Other }): void { x.tool.run(); }
export function anyP(x: Holder & { tool: any }): void { x.tool.run(); }
export function unk(x: Holder & { tool: unknown }): void { (x.tool as any).run(); }
export function nev(x: Holder & { tool: never }): void { x.tool.run(); }
export function extraOnly(x: Holder & { extra: number }): void { x.tool.run(); }
export function opt(x: Holder & { tool?: Other }): void { x.tool.run(); }
export function method(x: Tool & { run(): string }): void { x.run(); }
export function methodNum(x: Tool & { runT(a: number): void }): void { x.runT(1); }
`;
const host = ts.createCompilerHost({});
const f = 'a.ts';
const orig = host.getSourceFile.bind(host);
host.getSourceFile = (n, l) => n === f ? ts.createSourceFile(n, src, l) : orig(n, l);
host.fileExists = (n) => n === f || ts.sys.fileExists(n);
host.readFile = (n) => n === f ? src : ts.sys.readFile(n);
const prog = ts.createProgram([f], { strict: true, noEmit: true }, host);
const ck = prog.getTypeChecker(); const sf = prog.getSourceFile(f);
const visit = (n, fn) => { if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) { const s = ck.getResolvedSignature(n); const d = s?.declaration; console.log(fn, '->', d ? ck.getSymbolAtLocation(n.expression.name) && d.parent.name?.text + '.' + (d.name?.text ?? '?') : 'none', ck.typeToString(ck.getTypeAtLocation(n.expression.expression))); } ts.forEachChild(n, (c) => visit(c, fn)); };
ts.forEachChild(sf, (n) => { if (ts.isFunctionDeclaration(n)) visit(n, n.name.text); });
for (const d of ts.getPreEmitDiagnostics(prog)) console.log('DIAG', ts.flattenDiagnosticMessageText(d.messageText, ' '));
