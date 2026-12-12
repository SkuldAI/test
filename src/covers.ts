/**
 * covers(tagLine, fn): ties a test case to a tag line of the action's doc comment.
 *
 * It returns `fn` wrapped. When the wrapped function runs inside a case, that case is marked as
 * proving `tagLine` in the effects report:
 *
 *   it('stores the account once', covers('@effect models.Account.create', async () => { ... }));
 *
 * A case whose name starts with the tag line (`it('@effect models.Account.create - once')`)
 * needs no covers(): the reporter reads the tag from the name.
 */
import { currentTest, emit, reportEnabled } from './channel.js';

export function covers<F extends (...args: any[]) => any>(tagLine: string | readonly string[], fn: F): F {
  const tags = (typeof tagLine === 'string' ? [tagLine] : [...tagLine]).map((t) => String(t).trim()).filter(Boolean);
  if (tags.length === 0) throw new Error('covers: a tag line is required, e.g. covers(\'@effect models.Note.save\', fn).');
  if (typeof fn !== 'function') throw new Error('covers: the second argument is the test function.');

  const wrapped = function coversCase(this: unknown, ...args: unknown[]) {
    if (reportEnabled()) {
      const { file, name } = currentTest();
      if (file && name) for (const tag of tags) emit({ t: 'c', file, name, tag });
    }
    return fn.apply(this, args);
  };
  // jest reads the function's length to decide whether the case takes a `done` callback
  Object.defineProperty(wrapped, 'length', { value: fn.length, configurable: true });
  return wrapped as unknown as F;
}
