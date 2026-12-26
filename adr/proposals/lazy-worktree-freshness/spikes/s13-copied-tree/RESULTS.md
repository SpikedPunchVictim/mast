# s13 — A copy of the syntax tree in plain objects (T-21)

**Question.** Extraction took 1.7 to 2.2 ms per KB of source, about 0.08 of it parsing. A CPU profile put
most of the rest in calls into the tree-sitter binding, one for nearly every read of a node, and in
collecting the wrapper objects it hands out. Would one walk that copies the tree into plain objects cost
less, and would the copy say the same?

**Cost.** Copying took 0.17 ms per KB (704,881 nodes in 2,731 KB of vscode). On 199 vscode files,
extraction with the copy took 0.50 ms per KB with the profiler on.

**Same answers.** `outcmp.mjs` compares the whole result of `extractFile`, old build against new:

| Repository | Files | Different | Old, ms | New, ms |
|---|---:|---:|---:|---:|
| nest | 1,731 | 0 | 8,871 | 3,659 |
| mast | 554 | 0 | 6,279 | 2,700 |
| n8n, all | 19,638 | 0 | 278,349 | 127,573 |
| vscode, a third | 5,553 | 0 | 369,263 | 156,607 |

Files over 1.5 MB were left out. Up to six of these ran at once on a loaded machine, so the times compare
with each other in a row and with nothing else.

**The one difference between the trees.** `treecmp.mjs` compares every node: type, position, lines,
children, and the fields the extractor asks for. All of nest and mast, an eighth of n8n and a fifth of
vscode agree, except that for `typeof import('y')`, `typeof a.b` in some places and negative number types
tree-sitter's field lookup returns a grandchild and the copy returns none. No extraction above changed by it.

**Full index of nest**, three runs each, alternating, load about 16: 7.5 to 8.0 s of user CPU before and
5.2 to 5.5 s after; peak memory 592 to 610 MB before and 489 to 524 MB after; the graphs are equal.

**Not settled.** Time to answer "who calls this?" after an edit of vscode's `agentService.ts`. Two servers
of each build, three edits each, gave 7.4 to 15.9 s before and 4.4 to 10.8 s after at a load of 16 to 18.
The ranges overlap and need a quieter machine.
