import { describe, expect, it } from 'vitest';
import { lookup, references, render, renderText } from '../../apps/server/src/workflows/template.js';

const scope = {
  input: { topic: 'Rust', n: 3 },
  tasks: {
    items: [{ title: 'A', done: false }, { title: 'B' }],
    text: 'line1\n   line2   \n\n',
    count: 2,
  },
  list: ['a', 'b', 'c'],
  s: 'hi',
  empty: null,
  nothing: '',
};

describe('template: single expression', () => {
  it('returns the raw value for a field that is exactly one expression', () => {
    expect(render('{{ input.topic }}', scope)).toBe('Rust');
    expect(render('{{input.n}}', scope)).toBe(3);
    expect(render('{{tasks.items}}', scope)).toEqual(scope.tasks.items);
  });

  it('renderText stringifies raw values (objects as pretty JSON)', () => {
    expect(renderText('{{input.n}}', scope)).toBe('3');
    expect(renderText('{{tasks.items}}', scope)).toBe(JSON.stringify(scope.tasks.items, null, 2));
    expect(renderText('{{nothing_here}}', scope)).toBe('');
  });

  it('quoted literal expressions are returned as strings', () => {
    expect(render('{{"hello"}}', scope)).toBe('hello');
  });

  it('non-string templates pass through unchanged', () => {
    expect(render(42, scope)).toBe(42);
    expect(render(null, scope)).toBe(null);
  });
});

describe('template: interpolation', () => {
  it('interpolates multiple expressions inside text', () => {
    expect(render('Topic: {{input.topic}}, n={{input.n}}', scope)).toBe('Topic: Rust, n=3');
  });

  it('missing paths render as empty text inside a sentence', () => {
    expect(render('x {{nope.a}} y', scope)).toBe('x  y');
    expect(render('x {{input.missing.deep}} y', scope)).toBe('x  y');
  });

  it('a missing path as the whole field is undefined, not a throw', () => {
    expect(render('{{nope.a.b}}', scope)).toBeUndefined();
    expect(lookup(scope, 'input.missing.deep.x')).toBeUndefined();
  });

  it('a path through a null value is undefined', () => {
    expect(lookup(scope, 'empty.anything')).toBeUndefined();
  });
});

describe('template: filters', () => {
  it('json filter pretty prints', () => {
    expect(render('{{tasks.items | json}}', scope)).toBe(JSON.stringify(scope.tasks.items, null, 2));
    expect(render('{{empty | json}}', scope)).toBe('null');
  });

  it('join with a custom separator; \\n is decoded to a newline', () => {
    expect(render('{{list | join:", "}}', scope)).toBe('a, b, c');
    expect(render('{{list | join:"\\n"}}', scope)).toBe('a\nb\nc');
  });

  it('join stringifies object elements as JSON', () => {
    expect(render('L: {{tasks.items | join:"; "}}', scope)).toBe('L: {"title":"A","done":false}; {"title":"B"}');
  });

  // BUG (see report): evaluate() splits the expression on every "|", so a filter argument that
  // contains "|" is cut in half and the join filter is dropped entirely.
  it('filter arguments may contain a pipe character', () => {
    expect(render('L: {{list | join:" | "}}', scope)).toBe('L: a | b | c');
  });

  it('first and last on arrays', () => {
    expect(render('{{list | first}}', scope)).toBe('a');
    expect(render('{{list | last}}', scope)).toBe('c');
    expect(render('{{list | last}}', { list: [] })).toBeUndefined();
  });

  it('length on arrays and strings, 0 for other values', () => {
    expect(render('{{list | length}}', scope)).toBe(3);
    expect(render('{{s | length}}', scope)).toBe(2);
    expect(render('{{input | length}}', scope)).toBe(0);
  });

  it('lines splits text, trims and drops blank lines', () => {
    expect(render('{{tasks.text | lines}}', scope)).toEqual(['line1', 'line2']);
  });

  it('default fills null, undefined and empty string', () => {
    expect(render('{{empty | default:"none"}}', scope)).toBe('none');
    expect(render('{{nothing | default:"none"}}', scope)).toBe('none');
    expect(render('{{nope | default:"none"}}', scope)).toBe('none');
    expect(render('{{tasks.count | default:"0"}}', scope)).toBe(2);
    expect(render('x {{empty | default:"none"}}', scope)).toBe('x none');
  });

  it('upper and lower', () => {
    expect(render('{{s | upper}}', scope)).toBe('HI');
    expect(render('{{input.topic | lower}}', scope)).toBe('rust');
  });

  it('filters chain left to right', () => {
    expect(render('{{list | first | upper}}', scope)).toBe('A');
  });
});

describe('template: array index paths', () => {
  it('resolves items[0].title', () => {
    expect(render('{{tasks.items[0].title}}', scope)).toBe('A');
    expect(render('T={{tasks.items[1].title}}', scope)).toBe('T=B');
  });

  it('out-of-range or missing index is undefined and does not throw', () => {
    expect(render('{{tasks.items[5].title}}', scope)).toBeUndefined();
    expect(render('T:{{tasks.items[1].done}}', scope)).toBe('T:');
  });

  it('lookup supports bracket-only and mixed paths', () => {
    expect(lookup({ a: [[1, 2], [3, 4]] }, 'a[1][0]')).toBe(3);
  });
});

describe('template: references (used by validation)', () => {
  it('extracts node ids from expressions, ignoring filters', () => {
    expect(references('{{input.topic}} {{plan.text | json}} {{ tasks.items[0].title }}')).toEqual(['input', 'plan', 'tasks']);
  });

  it('non-string values have no references', () => {
    expect(references(12)).toEqual([]);
    expect(references(undefined)).toEqual([]);
  });

  // BUG (see report): an index directly on the node id yields "tasks[0]" instead of "tasks",
  // so validate() reports a false "reference to a non-existent node tasks[0]".
  it('node id followed by an array index resolves to the node id', () => {
    expect(references('{{tasks[0].title}}')).toEqual(['tasks']);
  });
});
