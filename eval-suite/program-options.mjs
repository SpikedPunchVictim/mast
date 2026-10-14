/**
 * The compiler options the scorecard's program is built with (D203).
 *
 * `configFilePath` is set because `ts.parseJsonConfigFileContent` does not set it when it
 * is given a parsed object, and without it the compiler finds the default `typeRoots`
 * (every `node_modules/@types` above a directory) from the process's current directory,
 * not from the tsconfig. Run from a directory with a `node_modules`, a corpus that has
 * none of its own got that directory's `@types/node` and what it imports, 114 more files
 * on the nest copy (1451 against 1337), and a reference that differed with them.
 *
 * @param {object} options  the `options` of the parsed tsconfig
 * @param {string} configPath  the tsconfig those options came from
 */
export function programOptions(options, configPath) {
  return { ...options, configFilePath: configPath, noEmit: true };
}
