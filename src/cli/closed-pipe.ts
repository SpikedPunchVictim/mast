/**
 * `mast docs spec | head -1` closes the pipe while mast still writes, which is
 * not an error of mast's (D392). The command runs on rather than ending here:
 * `mast index | head` has an index to finish.
 */
export function ignoreClosedPipes(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') throw error;
    });
  }
}
