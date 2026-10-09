import { describe, expect, it } from 'vitest';
import { safeNextPath } from './paths';

describe('safeNextPath', () => {
  it.each([
    ['/organization?tab=agents', '/organization?tab=agents'],
    ['/a/b#frag', '/a/b#frag'],
    ['//evil.example', '/'],
    ['https://evil.example', '/'],
    ['/\\evil.example', '/'],
    ['/\t/evil.example', '/'],
    ['/\n/evil', '/'],
    ['/\t\\evil', '/'],
    ['/ /x', '/'],
    ['/\u0000x', '/'],
    [new URLSearchParams('next=/%09/evil.example').get('next'), '/'],
    [null, '/'],
    [undefined, '/'],
    [42, '/'],
    ['', '/'],
  ])('%j → %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});
