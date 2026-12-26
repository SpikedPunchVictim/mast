# Changelog

All notable changes to `@spikedpunch/mast` are recorded here, for someone running the CLI or the
MCP tools on their own repository. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Ids in parentheses, such as (D215), are rows of `docs/defects/LEDGER.md`, which says what was
wrong and what output it gave. The index schema is versioned apart from the package, and 0.5.0
and 1.0.0 change it.

## [Unreleased]

## [1.0.0] - 2026-12-26

**One server now answers for every git worktree of a repository, and nothing watches your files.** Each
question brings the index up to date first, so many worktrees and sessions can be open without file
watchers slowing the machine down. After an edit, only the files that use what changed are linked again.
Two bug hunts over the code went into this release, and most of the fixes are for answers that were wrong
or incomplete and did not say so.

**Before you upgrade:**

- **Your index is rebuilt once.** The index schema goes from 1.4.0 to 1.8.0. Run `mast index` before
  you open an agent session: it took about 2 s on nest, 36 s on n8n and 105 s on VS Code. `mast serve`
  also does it by itself, in the background, but takes longer. Nothing is lost: the index is made from your files.
- **`mast serve` no longer watches files.** Pass `--watch` to get that back.
- **`mast index --checker` needs TypeScript 7**, which comes with mast where there is a build for your platform.
- **Settings that cannot work are now errors**, and a setting deleted from `mast.config.json` goes back to its
  default. If an old one stays in force, delete `.mast/config.json`.
- **Some commands exit 1 where they exited 0**: `mast init`, `mast status --json`, `mast setup` and
  `mast skill --install`, when they could not do what was asked.

### Changed

- **An edit that other files cannot see no longer makes them be linked again.** When a file is saved with its
  declarations and exports as they were, or with some added, the links into it are kept. In recent
  commits that was 68% of the edits to files others use on VS Code, and 58% on n8n. After editing a VS Code file that 1,120
  others use and then a second one, "who calls this?" takes 2.1 to 2.2 s, from 3.2 to 3.3 s, and no
  longer leaves files that name the function unlinked, where it left 251. The index is 0.5% larger.
- **An edit that other files can see makes only the files that use what changed be linked again.** Before,
  it was every file that used the edited one. Changing the signature of a method in a VS Code file that 1,120 others use
  takes 3.5 to 4.7 s to index if few call it and 6.8 to 8.9 s if many do, from 29 to 38 s. "Who calls this?" about
  another method of that file, asked straight after, finds all 474 callers, where it found 97 and said
  278 files were left.
- **Adding, removing or renaming a method makes only the files that name it be linked again.** Before, it
  was every file that imported the class. Renaming a method in a VS Code file that 1,120 others use links
  63 files again instead of 1,188. "Who calls this?" about another method of that file, asked straight
  after, finds all 474 callers, where it found 46 and then 85. Changing a field of a class still links
  every file that uses the class.
- **`mast serve` no longer watches files unless `--watch` is given.** Each question first compares the files
  on disk with the index and indexes what changed, so an idle session holds no watcher and uses no CPU,
  however many worktrees or sessions are open. Pass `--watch` to get the watcher back in the main
  checkout; a config that already passes it keeps it. With it, an answer can miss an edit of the last second without
  saying so (D344).
  `--no-startup-reindex` alone now skips only the startup run; with `--no-watch` it still serves the
  index exactly as it is.
- **`mast index --checker` uses TypeScript 7** in place of 5, and installing mast no longer installs
  TypeScript 5. On n8n the pass takes 41 to 44 s, from 94 to 103 s. The compiler is a program built for
  each platform; where there is none, `--checker` says so and exits 1, and everything else works.
  `peak_rss_mb` does not count the compiler's process.
- **The first `mast index` of a repository is faster**, because it saves about every 2 seconds instead of
  after each file. Against saving 16 files at a time, which was itself about a fifth faster on n8n: nest
  2.0 s from 2.8, n8n 36 s from 52, VS Code 105 s from 119. A file that cannot be saved still costs only
  itself. If SQLite loses the open transaction, as on a full disk, the run fails and the next starts over.
- **Extracting a file takes less than half the time.** The syntax tree is copied once into plain
  objects instead of being read through the parser's binding. The output is the same for all of nest and
  n8n and a third of VS Code. A full index of nest uses about 30% less CPU and 14% less memory.
- **The first questions about a large index are answered sooner.** `mast serve` reads the index into memory
  when the first one arrives. On VS Code, "who calls this?" as the first question on a new copy took 5.1 to
  6.2 s, from 6.0 to 9.4 s. On n8n, whose index is a third of the size, there was no difference.
- **Every MCP answer returns about 25 ms sooner.** The tokenizer that counts an answer's size was built
  again for each count.
- **"Who calls this?" straight after an edit asks the database less than half as many questions**: 29,860
  from 68,174 for one on VS Code. `mast_status` and `mast status` now count the chunks each time.
- **An edit no longer reads the whole index for a few rows**, such as class parents and exported
  namespaces. On VS Code that saves about 0.8 s when the index is not in memory, and
  close to nothing when it is.
- **A search no longer waits for the links of the edit before it.** `mast serve` stops linking when a
  search, `mast_exports` or `mast_project_skeleton` arrives, answers, and finishes the links after. On
  VS Code the slowest search after ten edits went from 7.0 s to 1.6 s. The work is moved, not saved:
  a `mast_callers` asked right after took about 10 s, from about 3 s, and is never interrupted itself.
- **`mast serve` keeps the parse results of files that re-export code between edits**, up to 4 MB of
  source, and hands large files to threads even when they are few. On VS Code an edit that needs them
  is answered about 1.5 s sooner from the second one on.
- **Indexing compiles each SQL statement once** instead of on every query. Indexing 251 changed
  files of n8n took about 13 s, from 14 to 16 s; what is stored is the same.
- **Files are parsed in up to four threads** when a run has 16 or more of them. Catching up 50
  commits of n8n took 24 s, from 47 s, and stored the same graph. A run uses more memory at its
  peak (about 0.95 GB instead of 0.65 GB for those 251 files), and the threads stop when idle.
- **Files left waiting after a large change no longer hold up an answer.** `mast_callers`,
  `mast_implementors` and `mast_rename_impact` first resolve the waiting files that name the
  symbol asked about, for up to 2 s, and a new field, `pending_edge_repairs_naming_symbol`,
  says how many of those are left. `mast serve` finishes the rest in the background; before,
  they waited for the next change or for `mast_reindex`.
- **`mast_dependencies` and `mast_signature` are right straight after an edit.** They link the file asked
  about first, and carry `pending_edge_repairs` when they cannot. `mast_callers` no longer says that an
  answer is "not expected to change" while files wait.
- **`mast_callers` finds callers through a file that does not name the method, straight after an edit.**
  When a base class was moved to another file, for example, the callers of its inherited methods were
  missing until the background had caught up. For a method, the waiting files that name its class, a
  subclass or a constant it is bound to are now linked before the answer too.
- **`mast install-hooks` keeps every byte of a hook that is not UTF-8.**
- **Searches no longer read every chunk to match a declaration's name.** On a repository of 14,000
  files each symbol-like word took about 50 ms, and over a second right after an edit; it now takes
  about 13 ms. An existing index gains the new database index the first time it is opened.
- **The MCP SDK and zod are at least 1.32.0 and 4.6.6.** Older versions have known vulnerabilities. Most are in web
  server and OAuth code that mast does not load.

### Added

- **`mast setup claude` also writes the repository's `.mcp.json`**, with a server that runs this version of
  mast through `npx`. Commit it, and every clone and every worktree has mast with nothing to install. Other
  servers are kept, and so is a `mast` entry that starts it some other way.
- **A new worktree is searchable from the command line straight away.** The first `mast search` or `mast query`
  copies the main checkout's index and brings it up to date, as `mast serve` does. It used to say there was no
  index.
- **Git ignores the index by itself.** mast puts a `.gitignore` in `.mast/`, and in a directory of another name
  that it makes. `git worktree remove` no longer needs `--force` because of the index.
- **Calls made at the top level of a file have a caller.** Code outside every function and class,
  such as `registerThing(...)` as a statement or `export const x = make(...)`, was only ever a possible
  match. `mast_callers` and `mast_rename_impact` now list it as a verified caller named `<top level>`,
  with the file and line. On vscode this adds about 13,000 callers; `registerSingleton` went from 5 to
  444. A file that calls one function many times there is listed once.
- **One server answers for every git worktree of a repository.** Every MCP tool takes an optional
  `root`, the path of a worktree, and answers from that worktree's own index. Another repository's
  path is refused. `mast_status` reports `project_root` and `watch_mode`.
- **Without a watcher, each question brings the index up to date first.** In a worktree and with
  `--no-watch`, a file created or edited is seen by the next call; `mast_reindex` is not needed. A
  call waits up to 10 s, and says so in a second text block if the index was still behind.
- **A new worktree starts from a copy of the main checkout's index** and parses only the files
  that differ.
- **`mast serve --no-watch` in the main checkout indexes worktrees before they are asked about**,
  one at a time, pausing while a question is being answered. Worktrees git has not touched for three
  days are left until someone asks.
- **Calls on a parameter of a function in a class field** are found when they are made inside a
  callback passed to a function of another file (D330).
- **`respect_gitignore`** leaves out the files git ignores (D068). It is off by default, so nothing
  changes unless you set it. Tracked files are kept whatever `.gitignore` says.
- **A callback parameter with no annotation is read from the declaration it is passed to.**
  `withTool(t, (x) => x.run())` stores the call to `Tool.run` when `withTool` declares
  `done: (t: Tool) => void`: a parameter the function writes no type for takes the one the
  callee writes for the argument at that position. A declaration in another file is read too:
  what it writes for its parameters is stored on its own symbol row (the `fields` column, no
  schema change), and the call is placed from it in the declaring file's scope, so an imported
  helper, a method of an imported class and an imported interface's method all resolve. A chain
  from the parameter (`x.make().run()`) still stores nothing, because what the first call
  returns is not known here (D314).
- **A callback parameter passed to an array method takes the array's element type.**
  `tools.forEach((t) => t.run())` stores the call to `Tool.run` when `tools` is a `Tool[]`,
  `readonly Tool[]`, `Array<Tool>` or `ReadonlyArray<Tool>` — the four forms the element rule
  already reads for `tools[i]` and `for (const t of tools)` — whether the array is a parameter, a
  field or a constructor parameter property. It covers the methods whose first callback
  parameter is one element (`forEach`, `map`, `filter`, `some`, `every`, `find`, `sort` and their
  relatives). `reduce` is left alone, because its first parameter is the accumulator, and so is
  a `Set` or `Map`, whose first parameter is a value no annotation here names (D315).
- **A listener passed to an `Event<X>` member takes the event's type.**
  `this.onEvent((e) => e.run())` stores the call to `Tool.run` when `onEvent` is declared
  `Event<Tool>`: `Event`'s call signature hands the listener one `X`, so the member's own
  annotation names the callback parameter's type. It reads a field, an interface property and a
  constructor parameter property, in the calling file or another one: a member declared elsewhere
  carries its type argument on its own symbol row (the `fields` column, no schema change), and a
  caller that reaches it through a barrel is repaired when the declaring file changes (D316,
  D319).
- **A `.then` callback takes the value its promise is declared to hold.**
  `p.then((t) => t.run())` stores the call to `Tool.run` when `p` is a `Promise<Tool>` — a
  parameter, a field or a constructor parameter property. `catch`'s callback is given the
  rejection reason and `finally`'s nothing, so neither is read, and a file that declares or
  imports its own `Promise` is read by that declaration instead (D317).
- **A function written as a property of an object-literal argument takes that property's
  parameter type.** `configure({ onReady: (t) => t.run() })` stores the call to `Tool.run` when
  the parameter is written `{ onReady: (t: Tool) => void }`: the type literal is the only place
  the property's name and type are written. It reads an object type, an intersection's literal
  parts, a union every member agrees on, and a named type, in the calling file or another one: the
  declaring declaration stores its function-valued properties on its own symbol row (the `fields`
  column, no schema change), and a named type's row is read in the declaring file's scope (D318,
  D320).
- **A union reached through a chain reads every member.** `f.when.own()`, `f.get().own()` and
  `const c = f.get(); c.own()` store one edge to each member's declaration when the property, the
  return or the initializer is written with a union alias whose members declare the method
  separately, marked `(one of N)` as a union written on the receiver already is. A member that
  lacks the method stores nothing, and a receiver tested before the call keeps storing nothing
  (R-23, D322).

### Fixed

- **An empty answer says so when the question could not have found anything.** A `file_path` that is not in
  the index, a `file_pattern` or `directory` no file matches, and a query without a word all gave a plain
  empty list, which read as "nothing there". The answer now has `empty_because`. A path may also be absolute,
  start with `./` or use `\` (D365, D366).
- **`file_pattern` takes `{a,b}`**, a leading `./` and a trailing `/` (D366).
- **`mast_search` with `chunk_type` or `only_exported` no longer misses matches** that ranked behind many of
  another kind (D363).
- **Names of one or two letters and names in any script can be searched for** (D364).
- **`mast_signature` and `mast_project_skeleton` include constants and enums** (D367).
- **`mast_project_skeleton` with `directory: "src/api"` no longer lists `src/api-old`**, and `max_depth` works
  without a `directory` (D383).
- **A default export without a name is indexed.** `export default defineConfig({…})`, an object, an arrow
  function, an unnamed function or class, and `export = {…}` were left out: search found nothing in such a
  file, and nothing called it. They now go by the name of the file (D360).
- **`mast_exports` lists all a file exports.** It gave `[]` for a file that only re-exports, and lost `b` of
  `export const a = 1, b = 2`. Re-exported names now come with the module they are `from`, the modules of
  `export *` are in `exports_all_of`, and a namespace has its name. A constant and a type of one name no
  longer both show the type (D361, D379).
- **JSX in `.js` and `.jsx` files is read.** Most of such a component file was lost (D362).
- **Half-written files say so.** When the parser cannot read part of a file, what is declared there may be
  missing. `mast_exports`, `mast_status` and an empty `mast_signature` answer now report it, and calls in a
  class's `static {}` block are kept (D381).
- **Names in any alphabet count as names** in the lists behind possible matches (D364, in part).
- **Markdown: a code fence on the line of a list item is seen.** A comment in it became a heading, and the
  next real heading was lost (D380).
- **Two rare wrong callers are gone:** a call between two blocks of one namespace, and a cast to a type
  parameter or local type that shares an imported class's name (D372, D373).
- **A server no longer answers from an index that is gone.** After a worktree was removed and made again
  at the same path, or `git clean -xdf` deleted `.mast/`, `mast serve` went on answering from the old
  index and said nothing. It now opens the index that is there, or makes one (D350).
- **Links follow a change to `tsconfig.json` or a workspace package.** When `paths` or a package's entry
  file changed, callers went missing until a full index. The files that import by a name that now leads
  elsewhere are linked again at the next question or `mast index` (D351).
- **An import through an alias or of a workspace package may come before its file.** It was not linked
  when the file was made (D358).
- A `declare module './box.js'` block indexed before `box.ts` was made, or whose file was replaced by
  another of that name, is now taken into account at the next question or `mast index`. Until a full
  index, `mast_callers` kept showing a caller it cannot be sure of as verified (D354).
- **A `tsconfig.json` that cannot be read, at the root, is reported and passed over**, as one in a
  subdirectory was.
- **Two index runs at once no longer lose callers.** They took turns in one index, and one could link a
  file through a class the other was in the middle of rewriting. The link was then missing until the
  next full index, with nothing to say so. Runs now wait for each other, and a server started during the
  first `mast index` waits for that index in place of building a second one. An index that may have
  lost links this way is repaired by one `mast index` (D348, D349).
- **Servers that start at the same moment on a new index all stay up.** Now and then one ended with
  `Unexpected end of JSON input` or `database is locked` (D356, D357).
- **`mast install-hooks` says what is wrong when git is missing or refuses the checkout**, and no longer prints a
  stack trace (D343). Everything else in mast works without git, apart from `respect_gitignore`, which says so.
- **Links are no longer lost when a file changes and then changes back while mast is linking** (D342). A file
  linked from a text that was gone a moment later, as after an undo or a branch switch, counted as
  unchanged and kept the links of that text, with nothing to say so.
- **`mast install-hooks` no longer replaces your git hooks** (D338). It wrote over an existing `post-commit` or
  `post-checkout` without a word. It now adds its lines to a shell hook and leaves any other alone, saying so.
  It also works in a linked worktree, where it crashed, and with `core.hooksPath` or Husky, where it reported
  success for a directory git does not read. Run it again to update hooks it installed before.
- **`npx @spikedpunch/mast setup` no longer writes hooks that cannot run** (D339). They called `mast`, which npx
  does not leave installed.
- **An edit of `mast.config.json` applies at the next question (D374).** A running server read it once and
  removed from the index files a newer setting had added. With `--watch`, the first such edit ends watching.
- **A setting deleted from `mast.config.json` goes back to its default (D375).** A saved copy in `.mast/config.json`
  kept it in force. If that happened to you before 1.0.0, delete that file.
- **Settings that cannot work are refused, in both files (D384, D385).** `file_extensions: ["ts"]` works, `"*.ts"` is an
  error and no longer indexes nothing, and `mast init --exclude "**/*.{a,b}.ts"` is one pattern.
- **`--watch` follows a folder that is renamed or moved (D368).** Answers named the old paths until another file changed.
- **`mast metrics` counts what it left out (D387, D388).** Searches made from the command line are recorded, and days
  rolled up with `--rollup` stay in the summary. `--keep-days` with a negative number deleted everything; it is an error now.
- **Exit codes (D389, D391, D393).** `mast init` exits 1 when a file could not be indexed, `mast status --json` when there
  is no index, and `mast setup` for a folder that does not exist, which it used to create.
- **A damaged index file is named or repaired (D382).** A cut-short `file_manifest.json` made every reindex fail.
- **Smaller ones.** `mast upgrade` puts `beta.10` after `beta.2` (D386). One unreadable Markdown file no longer fails a whole
  `mast_outline` or `mast_section` call (D390). `mast docs spec | head` and a mistyped `--since` end without a stack trace
  (D392). `mast_efficiency` follows `since_minutes` for a session too (D394).
- **`mast skill --install` and `mast setup` leave a file they cannot change exactly (D376 to D378).** They
  could delete your text after a damaged mast block, garble a file that is not UTF-8, and round a very
  long number in a settings file, all reported as success. They now name the file, change nothing in it
  and exit 1.
- **`mast index --checker` no longer drops real uses or credits a neighbour (D369 to D371).** It judged only
  the first call of a name in a function, and dismissed `<View />`, `f!()`, `map(f)`, `@dec` and
  `extends Base` as "not a call site", so `mast_rename_impact` could say there was nothing to change. A
  call of one declaration was also credited to a same-named one up to three lines away. Run
  `mast index --checker` again to replace the results of an earlier run.
- **A class with a decorator is listed for that decorator (D395).** `@Injectable` without parentheses, or a
  decorator mast could not link, was in no answer to "who uses this?". The class is now a potential match.
- **`mast index --checker` no longer hides a call it is unsure of (D332).** On a value of type `A | B`, a
  call of a method both declare was given to one class and dropped from the callers of the other. It now
  stays listed to review for both. Calls of an overloaded function are no longer dismissed either.
- **A call that `--checker` confirms in top-level code is a verified caller (D333).** It was taken off the
  list to review and added to nothing.
- **`mast_callers` and `mast_rename_impact` say when several files declare the name (D331).** With no
  `file_path` they answer for one of them, and could report 0 callers of a test fixture's copy with
  nothing about the function that had 196. `answered_for` now names the file, and
  `other_declarations` lists the others with how many callers each has.
- **A mast installed with pnpm 10 or later says why it cannot start (D398).** pnpm skips the script that fetches the
  database library's binary, and every command ended in a stack trace. Install with
  `--allow-build=better-sqlite3`; the README's commands now do.
- **The same two tools say when calls of a method could not be linked (D397).** Asked for `Draft.save`, they said
  nothing of `raw.save()` where `raw` is `any`, so a method in use could look unused. `unlinked_calls` now
  counts such lines, and lists them when there are 10 or fewer. Of a sample of methods with no verified caller, 40% on nest,
  47% on n8n and 43% on VS Code have some.
- **The same two tools no longer make a constant look unused (D341).** For one that is not a function, such as
  `export const LIMIT = 5`, they answered 0 callers and "nothing to rename". They now list the places that
  write the name, and `no_entry_hint` says why none is verified. For a constant bound to a method,
  `calls_recorded_under` names the method its calls are recorded under.
- **An index run that is stopped halfway no longer loses calls.** Each changed file is written
  before the files that call it are resolved again, and until every changed file was written
  nothing recorded which those were. A run killed in between, such as when a session ended during
  a large catch-up, left callers missing for good with no sign of it; a query during that time
  could miss them too. They are now recorded first (D327), also by a full `mast index` over an
  existing index, which lost every call this way (D328).
- **An edit that keeps a file's size and modified time is noticed.** mast now also compares the
  time of the last status change, which no program can set back, and reads the file when only
  that differs. A `chmod` is therefore not taken for an edit.
- **A call through a member is not lost while other files wait to be resolved again.** Changing a
  file dropped the types unchanged files store about it (`engine: Engine`), and the parents their
  classes name in it (`extends Engine`), until each was parsed again. After a large change, a
  running server could answer without callers that go through such a member. Both are now kept
  when the changed file still declares the type (D326).
- **Reading a file's symbols and calls is faster.** Extraction had become about five times slower
  in 0.5.0, most of all on large files. It takes a little over half the time it did in 0.6.0 on
  936 files of vscode, with the same output (D325).
- **The same file always gives the same calls.** Whether some calls were stored depended on when
  the garbage collector ran, so two indexes of one tree could differ and neither said so. In
  0.5.0 and 0.6.0 this could drop a call made on an awaited generic call,
  `(await client.fetch<T>()).open()`. Run `mast index` once after upgrading to pick up a call an
  earlier run dropped (D324).
- **A file replaced by one with an older modified time is indexed.** `cp -p`, `mv`, `tar` and
  `rsync -t` can put different content at a path under an earlier mtime. mast asked only whether
  the file was newer, so search kept answering with the old content while `mast status` said
  `index_fresh: true`, and a full `mast index` did not repair it. Any difference in mtime now
  counts. An index copied to another checkout or container whose files carry other mtimes is
  re-read once on the next run (D323).
- **A call inside a callback passed to another file keeps the parameters of the functions around
  it.** `const report = (progress: Progress) => subscribe((s) => progress.report(s))` stored the
  outer call but not `Progress.report`: a callback whose declaration is another file is read again
  on its own, and the scope of the functions it is written inside was dropped. It now keeps them,
  including a destructured parameter's members, so a callback written inside a constructor or a
  helper no longer loses the calls its neighbours keep (D321).

## [0.6.0] - 2026-10-18

**The file watcher is one subscription over your project, where it used to be one OS watch per
file and directory.** On a large repository that is the difference between 17,182 OS watches and
one, and between nine minutes and two seconds before `mast serve` says it is watching. It is also
what stops several servers from exhausting the machine's file handles, which they did on
2026-10-09 (D158). Nothing about what is indexed changed: the watch covers the same files by the
same rules.

### Changed

- **The watch is one `@parcel/watcher` subscription over the project root**, where chokidar held
  one OS watch for every file and directory it watched. Measured with `lsof` and the count
  `mast_status` reports: on nest (2,228 files) a server held 1,334 open files and took 15.6 s to
  report it was watching; it now holds one and takes about 1.5 s. On n8n (32,760 files) the same
  figures were 17,182 OS watches and 9.2 minutes, against one and about 2 s (D158).
- **`mast serve` closes its watch on the way out.** On stdin close, SIGTERM or SIGINT it stops
  watching, waits for an index run in flight, closes the index, releases the watch and exits —
  measured at 9 to 20 ms on nest, where closing a per-file watch took 23 to 25 seconds and the
  server left the watches open rather than pay it (D161). The wait is announced once, and a second
  SIGTERM or SIGINT ends the server at once rather than being left to the exit hook (D259).
- **A `--no-watch` server that starts within the staleness window of a killed writer takes the
  lease and indexes.** It used to make one attempt, lose it to the stale lock, and then wait
  forever with an empty index; it now takes the lease once and runs the startup work (D258).
- **A project root reached through a symlink is watched.** `@parcel/watcher` answers with the
  canonical spelling of a path (`/private/var/…` for `/var/…`), and the scope test compared
  strings, so every event was rejected; the root and the state directory are now canonicalised
  once, where the watch starts, rather than tolerated at every comparison (D282).
- **The schema warning `mast upgrade` prints is about the index, not about versions you have not
  run.** It compares the running build's schema with the index's, so it cannot reach anyone who
  has not upgraded yet; these notes are the only channel that does (D266).
- **A batch the operating system reports as dropped is recovered rather than lost.** When the file
  system says events were dropped and it must be re-scanned, the project is walked and every
  in-scope file is queued for one incremental run. Measured to happen on a subscription made
  within about half a minute of a large write, and not on the same tree thirty seconds later.
- **`watched_paths` in `mast_status` is the number of OS watches the file watch holds** — one for
  the whole project — and `null` when the answering server holds no watch. It is not the size of
  the project, which is `indexed_files`, and it is `null` and never `0`, because zero would read
  as a watch holding nothing. It also no longer answers `0` while the subscription is still being
  made, or after the watch has closed (D293).

### Added

- `mast_status` reports which build wrote the index (`index_mast_version`), so an index written by
  a different version is visible rather than inferred (D277).
- **`.mjs` and `.cjs` files are indexed as JavaScript**, so a JSDoc `@type` cast and a
  `this.name = …` assignment in them resolve as they do in a `.js` file. Neither extension was
  registered with any extractor before (D308).
- **More call edges, each one the compiler agrees with.** A call on an element of a written array
  type — `tools[0].run()`, a `for (const t of tools)` over it, written `Tool[]`, `readonly Tool[]`,
  `Array<Tool>` or `ReadonlyArray<Tool>` — is stored on the element's type (D311). A chain that
  starts at a namespace import is read: `ns.Tool.create()`, `new ns.Tool().run()` and a constant
  made with `new ns.Tool()` (D312). A constant set from a cast, `const x = e as C`, is read as a
  `C` (D313), and `const that = this` is read where the constant is declared, so a nested function,
  function expression or object-literal getter reaches the outer class through it (D309).

### Fixed

- A `mast serve` in a git worktree writes only its own index. A state directory given as an
  absolute path, or one outside the worktree, could make a worktree's server index that worktree
  into another checkout's index (D279).
- A lease that had already lost its lock no longer releases it, which removed the **successor's**
  lock directory and its `writer.json` (D274).
- The `structure` lock proves it still owns the lock before releasing it, rather than trusting a
  handle it may have lost (D275).
- A star barrel that declares a name itself is no longer listed as a barrel exporting that name,
  so `mast_rename_impact` stops listing it (D254).
- A rowless export behind a star chain no longer blanks a name that a nearer file declares — in
  the call graph, and in the constant a name resolves to (D253, D268).
- A barrel whose only export of a name is its default export no longer stops the shadow walk
  (D295), and which of two exporters shadows the other is decided by whether a star path reaches
  it, not by counting hops, so a file below one barrel is no longer read as shadowed by a file
  below another (D296).
- On SIGTERM or SIGINT, mast removes only the lock directories whose marker names its own
  process, so a successor's lock and `writer.json` survive (D290).
- `mast init` refuses a state directory outside the worktree before it writes anything, rather
  than printing `Initialised` and leaving lock markers and a state config behind (D291). The
  worktree check no longer mistakes a directory named `..cache` inside the worktree for one
  outside it (D292).
- A `--no-watch` server that loses the lease says it does not wait, since it never watched (D260).
- `mast upgrade` names a 406 as the request mast builds and a 5xx as the registry failing, and
  prints the status for anything else, instead of calling every non-OK answer a bug in mast
  (D297). The text it prints over an index of another schema names which tools stop — the ones
  that read stored rows — and says that `mast_status` and `mast_outline` still answer (D263).
- A `chunk_split_threshold` that is not a whole number of 1 or more is refused by name when the
  config is read, instead of exhausting the heap during an index (D264).
- A Markdown heading made only of `#` characters is read as empty, so it can be found by its text
  (D256).
- A file the index no longer has a `files` row for still has its full-text rows removed, so a heal
  no longer leaves a duplicate search result (D269).
- `mast_section` can fetch a heading whose text starts with `#`, by that text (D257).
- The ambiguity hint a section request returns names a request that will work (D255).
- `mast upgrade` reads the version the npm registry answers with, instead of reporting a registry
  failure as your network (D265).

## [0.5.0] - 2026-10-15

**Upgrading rebuilds your index once.** The index schema goes from 1.3.0 to 1.4.0. The first
`mast serve` or `mast index` after the upgrade empties the existing index and builds it again
from scratch, and says so in one line. Until then `mast search` and `mast query` stop with an
error naming both versions, rather than answering from rows the old version wrote. Usage
metrics are kept. Nothing is lost that cannot be rebuilt. For scale: three full indexes of
vscode (10,180 files) recorded while 0.5.0 was built took 364 s, 421 s and 509 s. When several
servers share the state directory, the writer's startup run does the emptying (D243). Rows that
a `mast serve` of an older version, left running, writes into the rebuilt index are read again
rather than trusted (D142). `mast upgrade` reports when the index was built by another schema
version.

### Added

- No file watcher in a git worktree. `mast serve` started in a checkout made by
  `git worktree add` builds and serves an index of its own but does not watch, even with
  `--watch`, so a repository with several worktrees runs one watcher instead of one each.
  Call `mast_reindex` after creating or renaming files there.
- One writer per index. Only one `mast serve` per state directory runs the startup reindex and
  the file watcher. The others answer reads, run `mast_reindex` when asked, and poll for the
  writer lease every 5 s. When a waiting server takes the lease it catches up with an incremental
  reindex before it starts watching; a writer that loses the lease stops watching and waits
  again. A server started with `--no-watch` (or in a worktree) holds the lease only for its
  startup reindex, polling for it until it has had it once and never after, so it cannot keep
  a watching server from watching (D247, D258). Several sessions on one repository no longer
  run several watchers. `mast_status` names the writer (`writer`: pid, start time, versions,
  and whether the answering server is it), from `writer.json` in the state directory. See
  ADR 021.
- `mast_outline` and `mast_section`, two MCP tools for reading large Markdown files in parts.
  `mast_outline` gives every heading of a `.md` file with its line range and size in characters,
  and its front matter, or one line per `.md` file under a directory with its title and status
  fields. `mast_section` returns parts of `.md` files, several per call, by heading
  (`"Install"`, or `"Guide > Install"` when the name repeats) or by exact line range. A heading
  that names more than one section is reported with its candidates rather than guessed. Both read
  the file from disk, so a server answers them whatever the index state (`mast query` still
  needs an index to exist), and a directory with no walked `.md` file is reported as an error.
  Their descriptions say to use them only for a file of about 6,000 characters or more that would otherwise be read whole:
  estimated from one project's recorded whole-file reads, the pair was no larger than the whole
  file in 66 of 73 such reads, and larger in 10 of 16 reads of files under 3,000 characters.
- `include_dot_dirs` in `mast.config.json`: dot directories (`.agents`, `.storybook`) were never
  indexed and no setting could change that. List them as paths relative to the project root
  (not globs); each is walked recursively, but a dot directory inside one is skipped unless it is
  listed too. It is opt-in because a dot directory often holds editor history or a second
  checkout of your source (D071).
- `mast walk [path]` shows which directories and files the config makes mast walk, without an
  index, so a config change can be checked before paying for an index run. Options: `--depth`,
  `--files`, `--state-dir`, `--json`. It flags an `include_dot_dirs` entry that matched
  nothing and says why, and notes when a config saved in the state directory supplies keys
  `mast.config.json` does not set.
- `mast status` and `mast_status` name the stale files (up to 20 per category: changed,
  unindexed, deleted) and report `stale_breakdown`, `stale_paths` and `index_schema_version`
  beside `schema_version`. An index built by another schema version is never reported fresh;
  its `freshness_cause` is `index_version`.
- Call edges, so `mast_callers`, `mast_rename_impact` and transitive caller walks find more real
  callers. The new edges are those the TypeScript compiler agrees with, measured on n8n, nest
  and vscode (the per-rule counts are in the commit messages). A call is now linked when it is:
  - `new X()` (stored against the class, or against its constructor when it declares one), and
    a caller of `X` now includes the callers of its constructor (so a class constructed
    everywhere no longer shows no callers);
  - a static call, `X.make()`;
  - `this.m()` of a method the class inherits from its direct parent, and a call of an
    inherited member that lands on the class that declares it;
  - a method called through an interface (`store.get()` with `store: Store`); each method of an
    interface now has a symbol, `Interface.method`, and a member that a second declaration of
    the receiver's type declares as a property stops the walk to an inherited method (D168);
  - a call through a namespace import, or through a namespace another file exports (D167);
  - a call nested in a function, a default value or a field initializer (D098, D101), and an
    awaited call with type arguments (D103);
  - a decorator written as a call (D157, D159);
  - a method called on a receiver typed `X | null`, `= new X()`, `readonly`, a type alias, or a
    union whose members share one declaration, or several declarations (an edge to each
    declaration a call may run, D197, D233);
  - a method called through a chain of fields, on `new X()`, on a local or exported constant,
    on what a function or a generic call returns, on a member typed with an intersection, or
    on a class passed as an argument or by `InstanceType` (the fixed rows among
    D177 to D214);
  - a method of a `this` parameter (D170).
  - a method called through a member of an object type written in the receiver's annotation:
    `o.a.m()` for a parameter `o: { a: Uri }`, and `this.state.a.m()` for a field annotated
    `{ a: Uri }`, nested literals included. On vscode this added 65 edges the compiler agrees with
    and no wrong one.
  - a call written in a class declared inside a function, a method or a class expression, as a call
    from the declaration around the class (the compiler's caller); `this` and `super` there give no
    edge, and the class itself is still not a symbol. On vscode this added 1,228 edges the compiler
    agrees with and no wrong one.
  - a method called on a class field with no type annotation that is set from a call of a function
    (`private readonly x = obs(1)`, then `this.x.get()`), read from the return type the function
    declares; on vscode this added 901 edges the compiler agrees with and no wrong one.
- `mast_signature` gives type context for a type imported under an alias or through a
  re-export, and for a type name however it is spelled (D114, D149).
- `mast_search`'s description, the server instructions, `mast prime` and the skill say how to
  control Markdown in results: `language: 'typescript'` leaves docs out (and `.js`/`.jsx`), and
  `language: 'markdown'` returns docs only. The description adds that `chunk_type: 'doc'` filters
  after ranking, so it can return fewer than `limit`. Search itself is unchanged.
- `pending_edge_repairs`: when a background index run stops at its time budget with some files'
  call and inheritance edges not yet resolved again, `mast_callers`, `mast_implementors` and
  `mast_rename_impact` carry the count and a `pending_edge_repairs_hint` (run `mast_reindex`, then
  ask again). `mast_status` and `mast status` report it, `index_fresh` is false while it is above
  zero, and `freshness_cause` is `edge_repair_pending` when it is the only thing behind.
  `mast_reindex` and `mast index` report the count that remains.
- The `--checker` pass's results do not outlive the tree. The next index run that writes or deletes
  a file removes every `checker` edge and verdict; `mast index` says so on stderr, and `mast index`
  and `mast_reindex` report `checker_edges_removed` and `checker_verdicts_removed`. A `--checker`
  pass that finds a file indexed again while it works stores nothing, says so and exits 1. The
  pass builds each program from the files its project is given, so it finishes on n8n, where it ran
  out of memory before (D150, D151, D153).
- `mast serve` leaves quickly when its client goes away: 22 to 25 s on nest became 9 to 16 ms
  (D161).

### Changed

- Index schema 1.4.0, described at the top of this section. An import keeps its local name
  (`import { a as b }`), which `mast_signature` reads.
- `mast index` over an index of another version always runs as a full index, and prints one line
  on stderr naming both versions. The readers (`mast_search`, `mast_callers` and the other tools that
  answer from stored rows) refuse such an index with an error naming both versions (D113, D129,
  D138). An index built by a newer mast is never emptied; the older one stops and says to upgrade.
- A rejected config is printed as one line and the command exits 1: `mast: <message>`, except
  that `mast search`, `mast query` and `mast upgrade` print the message without the prefix and
  `mast walk` prefixes it `mast walk:`. Every key of `mast.config.json` is now type-checked,
  and a wrong one (`"exclude_patterns": "**/docs/**"`) names the file and the key; before,
  `mast index` exited 0 having indexed `node_modules`, and a string `file_extensions` threw a
  stack trace (D236).
  `mast index` and `mast init` refuse a project path that does not exist or is not a directory,
  where they previously indexed it as empty and created a state directory there (D075).
  `mast metrics` on a project that was never indexed says `no index found` and exits 1, instead of
  creating an empty database (D077).
- `mast prime` says a stale index is still usable, gives the stale count beside the indexed
  count, and names up to three files per category (D234). `mast upgrade` and `mast prime` over an
  index a newer mast built say it is left as it is and to use the newer mast (D235).
- README: states that dot directories are skipped unless named, and documents `mast walk` and
  the schema rebuild.

### Fixed

- `mast serve` stopped by SIGTERM or SIGINT exited 1 at once (D246). A handler in the lock code
  ended the process before the server's own shutdown ran, cutting off any index run in flight
  and leaving `writer.json` and an uncheckpointed `graph.db-wal` behind. A signal now ends the
  server the way closing stdin does: it waits for the run, releases the lease, closes the
  database and exits 0. That holds with `--no-watch` too. While it waits it says so on stderr,
  and a second signal leaves at once with exit code 1, releasing the lease (D259).
- A `--no-watch` server started within 10 s of a killed writer never indexed (D258), a
  regression from the D247 fix in this release. Its one attempt at the lease found the dead
  writer's lock still fresh, and it never tried again: an empty index, nothing on stderr. It
  now polls until it has held the lease once. A `--no-watch` server that loses the lease no
  longer says it is waiting for it again (D260).
- `chunk_split_threshold` of 0 or less passed the config check and `mast index` ran out of
  memory (exit 134). It must now be a whole number of 1 or more (D264).
- A heading made only of a closing sequence (`### ###`) kept it as its text instead of being
  empty, a regression from D245 in this release (D256).
- `mast upgrade` said every `mast query` tool stops over an index of another schema;
  `mast_status` and `mast_outline` still answer, and it now says so (D263).
- The graph scorecard (`eval-suite/`), the instrument behind the release regression checks:
  a re-export marker whose edge leads back to itself or into its own chain was hidden by the
  D225 fix (D248); a card with no `meta` passed every comparison (D250); an empty first card
  was refused for the wrong reason (D252); a file mast stopped indexing, or a key gaining a
  repeated symbol row, passed against a baseline of an older corpus (D249); and when mast
  dropped a file the comparison blamed the reference and hid the losses (D251). Cards now
  record the files scored and the repeated keys, and a card without them is refused.
- An index that never read fresh again (D224). A file that left the walk without being deleted
  (an exclude added, a dot directory dropped) and was missing from `file_manifest.json` kept its
  rows, and its symbols, through every incremental run, while `mast status` counted it deleted.
  Every run now removes such rows, and an incremental run repairs the edges that went through
  them, as it does for a deleted file. Seen on this repository as `deleted: 85` that
  `mast_reindex` did not clear.
- Wrong or missing answers after an incremental run. Several ways an incremental run left the
  graph different from a full index, with `stale_files: 0`, are closed: editing a callee dropped
  its callers' edges (D081); a file that re-exports, or changes where a re-export points, was
  skipped as unchanged (D079, D089); a change in one file that alters what another resolves to
  was not applied (D084, D090 to D095); and a first index that was killed left files with no
  edges (D137). A full index also no longer depends on the order files are walked (D083, D094).
- `mast status` no longer reports files as stale that an incremental run will not reindex
  (D072).
- Wrong edges removed. A call was linked to a declaration it does not call when: a local name
  hid an imported one (D104, D117, D123, D163); the first `new` bound a name for a whole
  function (D116); a field or a static member of one name hid or was confused with a method
  (D115, D118, D179); a barrel re-exported a name it does not export (D120); a barrel's own
  export of a name was replaced by a declaration of that name behind its `export *` (D242); a
  re-export was stored on a private declaration of the same name (D146); or two declarations in
  a file shared a name (D121).
- Missing edges added. Names were not found through: an aliased import (D106); an import then
  exported (D108); `export { a as b }` (D124); a default import or default export (D130, D148,
  D164); `export * as ns from` (D096); a path alias in a package's own `tsconfig.json` (D087); a
  workspace package imported by name, or by subpath (D100, D119); a `declare` declaration or a
  method with no body (D107, D109); a variable holding a function expression (D144); and a
  function longer than one chunk, which had one symbol row per chunk (D097). A class with a method
  named `[Symbol.for('…')]` or `[Symbol('…')]` no longer hides every chained call that ends on
  it (D218).
- A type written `ns.T`, with `ns` from `import * as ns`, in a parameter, field or variable
  annotation, or in `extends` and `implements`, is placed on the declaration it names, so calls
  through it, and the class's parents, have their edges. On vscode this added 718 call edges
  that agree with the compiler, 24 `EXTENDS` and 37 `IMPLEMENTS`. Three calls on an editor
  narrowed by `hasModel()` gain an edge to the declared type's method, the known narrowing
  limit (L2).
- A type alias whose union is written in parentheses, `type X = (\n  A\n  | B\n)` or
  `(A | B) | C`, is read as the union it is, so a call on a value of that type has an edge to each
  member's method. It had none. On vscode this added 128 edges the compiler agrees with and no
  wrong one (D223).
- `mast index --checker` finds a project's `@types` beside its own tsconfig, not from the
  directory mast was launched in, so its verdicts no longer change with where you run it (D221).
- A name imported with `import type` (or `import { type X }`) is no longer read as the class when
  the file also declares a value of that name, so a call on the value no longer gets an edge to
  the imported class. Type annotations still resolve through the import (D178).
- A value typed `Omit<X, 'm'> & { m: Y }`, `Pick<X, …> & {…}` or `X & { m: any }` is no longer read
  as `X` for a method called on `m`, which gave an edge to the wrong class. Such a call now has no
  edge (D187).
- A JSDoc cast in a JavaScript file (`/** @type {T} */ (x).m()`, or `@satisfies`) is no longer read
  as the expression it casts, which gave an edge to that expression's class. Such a call now has no
  edge (D188).
- A method or overload that a `declare module` block in another file adds to a class, an
  interface or a function is no longer missed. A call that would have been read from the
  declaring file alone, and given an edge to the wrong method or return type, now has no edge
  (D186, D192).
- `(await x).m()` no longer gets an edge to `m` of the type `x` is declared as when that type, or
  one above it, has a `then`: awaiting it gives what the `then` passes on. This covers a parameter,
  a local, a field, and a field set from a method of its class. Such a call now has no edge
  (D185, D222).
- A file skipped as unchanged kept `is_exported` from before the edit (D132).
- `mast_callers` and `mast_rename_impact` no longer list a caller as both verified and a
  potential match (D156), and the compiler pass (`--checker`) names the correct caller and no
  longer keeps edges after a third file changes (D150, D154, D155, D159).
- Watching: a `mast serve` held one open file per watched file, including files it never
  indexes, and several together exhausted a machine's file table; it now watches far fewer
  (this repository 1,026 to 219 open files, nest 1,658 to 1,334) (D158). A symbolic link is no
  longer watched (D160). Edits under a directory whose name starts with two dots are heard
  (D073), and the walker and the watcher now agree on a state directory with no leading dot
  or one above the project root (D076, D078).
- Markdown: YAML comments in front matter are no longer heading chunks, a fence closes only on a
  bare fence of the same character at least as long as its opener, a leading byte-order mark no
  longer hides front matter or a first-line heading, and a tab-indented ``` is no longer read
  as a fence, as in CommonMark (D215, D216, D217, D219). A heading that ends in `#` (`## Learn C#`)
  keeps it in its chunk name (D245).

## [0.4.1] - 2026-10-04

### Fixed

- `mast setup` finds a project dependency's binary below the project root, so it works when mast
  is installed in a subdirectory (`typescript/node_modules/.bin/mast`). Previously it refused
  and told you to install mast, which was already installed (D070).

## [0.4.0] - 2026-10-04

### Added

- `mast setup <harness> [path]` installs the session-primer and search-reminder hooks for Claude
  Code, Cursor and VS Code, with `--global`, `--check`, `--remove` and `--dry-run`. For
  Windsurf, Zed and Claude Desktop, which have no usable hooks, it installs static
  instructions only and says so.
- `mast prime` prints the rules for choosing mast over grep, followed by the live index health.
  It exits 0 in every state.
- `mast hook` is the hook entry point. Its reminder to use `mast_search` follows the project's own
  `file_extensions`, and stays quiet when the search is for a language mast does not index.
- `mast docs signals` prints the signal reference. The skill text is shorter.

### Changed

- The MCP server sends instructions to the client, and reports the real package version in the
  handshake instead of `0.1.0` (D066).

### Fixed

- `mast serve` announced watcher readiness before it held, so a file created just after the
  announcement could stay unindexed; under load 12 of 550 files were lost, and 0 of 250 after
  the fix (D067).
- The repository's own index no longer covers harness output under `integration/results/`
  (D068).

## [0.3.0] - 2026-09-04

### Added

- `mast serve` watches for changes by default. `--no-watch` opts out and `--watch` is still
  accepted.
- `unindexed_files` appears on every result-set tool, not only `mast_search`, when the index is
  behind: a caller no longer reads an empty answer as "not there" for a file mast never saw
  (D054).
- `--reindex` on `mast search` and `mast query` refreshes the index incrementally before the
  query. It does not create an index that was never built.
- `mast serve` writes `[mast] watch: watching for changes` to stderr when the initial scan has
  finished (D061).
- `freshness_cause` gains `root_mismatch`, for a status measured against a project root the
  index was not built for (D048).

### Fixed

- A directory-only import specifier (`./routes/`) resolved to a sibling `Routes.ts`, leaving
  `routes/index.ts` with no recorded importers (D047).
- A file created while `mast serve` ran was invisible to every read tool for the rest of the
  session (D054).
- The cached freshness count could outlive a reindex and warn about files just indexed, and
  was kept when a watch batch failed (D055, D060).

## [0.2.0] - 2026-08-20

First release after mast was split out of the kluster monorepo on 2026-08-19 (see
`docs/provenance/`). No earlier tag exists, so earlier changes are not recorded here.

[Unreleased]: https://github.com/SpikedPunchVictim/mast/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/SpikedPunchVictim/mast/compare/v0.6.0...v1.0.0
[0.6.0]: https://github.com/SpikedPunchVictim/mast/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/SpikedPunchVictim/mast/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/SpikedPunchVictim/mast/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/SpikedPunchVictim/mast/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/SpikedPunchVictim/mast/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/SpikedPunchVictim/mast/releases/tag/v0.2.0
