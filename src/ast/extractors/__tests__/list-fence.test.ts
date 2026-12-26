import { describe, expect, it } from 'vitest';
import { scanMarkdown } from '../markdown.js';

const headings = (...lines: string[]): string[] => scanMarkdown(lines.join('\n') + '\n').headings.map((h) => h.text);

describe('a code fence opened on the line of a list item (D380)', () => {
  it.each([
    ['a bullet', ['- ```sh', '  # comment', '  ```']],
    ['a number', ['10. ```sh', '    # comment', '    ```']],
    ['a nested bullet', ['- a', '  - ```sh', '    # comment', '    ```']],
    ['two markers on one line', ['- - ```sh', '    # comment', '    ```']],
    ['tildes', ['* ~~~', '  # comment', '  ```', '  # more', '  ~~~']],
    ['a blank line in the code', ['- ```sh', '', '  # comment', '  ```']],
    ['no closing fence before the item ends', ['- ```sh', '  # comment']],
  ])('hides what is in it, for %s, and not the heading after it', (_, block) => {
    expect(headings('# One', ...block, '# Two')).toEqual(['One', 'Two']);
  });

  it('leaves code text in a list item alone', () => {
    expect(headings('# One', '- ```inline``` text', '# Two')).toEqual(['One', 'Two']);
  });
});
