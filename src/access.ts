/**
 * read | write classification of a recorded call, by method name.
 *
 * The rule is the one Skuld's FLOW-016 uses for "mutating port methods", with a longer verb
 * list: a method is a write when one of its camelCase (or snake_case) words is a write verb.
 * `save`, `updateOne`, `findOneAndUpdate`, `deleteMany`, `sendMail` are writes;
 * `findOne`, `getSettings`, `info`, `now` are reads.
 */
export type Access = 'read' | 'write';

/**
 * The write verbs. FLOW-016's defaults (create, insert, update, delete, send, charge, post,
 * enqueue) plus the common storage, messaging and UI verbs.
 */
export const WRITE_VERBS: readonly string[] = Object.freeze([
  'save', 'create', 'insert', 'update', 'upsert', 'delete', 'remove', 'destroy', 'drop', 'clear',
  'set', 'put', 'patch', 'post', 'send', 'publish', 'emit', 'dispatch', 'push', 'write', 'add',
  'append', 'replace', 'enqueue', 'charge', 'claim', 'commit', 'increment', 'decrement',
]);

const VERBS = new Set(WRITE_VERBS);

/** 'findOneAndUpdate' => ['find', 'one', 'and', 'update'] */
export function methodWords(method: string): string[] {
  return method
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

/** True when the method name holds a write verb as one of its words. */
export function isWriteMethod(method: string): boolean {
  return methodWords(method).some((w) => VERBS.has(w));
}

/**
 * Per-path override of the verb list: `{ 'models.*': ['save', 'create'] }`.
 * The key is matched against the path of the object that owns the method (`models.Note` for
 * `models.Note.save`); `*` matches any run of characters. For a path that matches, a method is
 * a write exactly when it is in the list. The first matching key wins.
 */
export type MutatingOverride = Readonly<Record<string, readonly string[]>>;

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`);
}

export function createAccessClassifier(override?: MutatingOverride): (path: readonly string[]) => Access {
  const rules = Object.entries(override ?? {}).map(([pattern, methods]) => ({
    test: patternToRegExp(pattern),
    methods: new Set(methods),
  }));

  return (path) => {
    const method = path[path.length - 1] ?? '';
    const owner = path.slice(0, -1).join('.');

    for (const rule of rules) {
      if (rule.test.test(owner)) return rule.methods.has(method) ? 'write' : 'read';
    }
    return isWriteMethod(method) ? 'write' : 'read';
  };
}

/** `res` methods that only read. Every other call on `res` is a response write. */
export function responseAccess(method: string): Access {
  return /^(get|has|is)([A-Z_]|$)/.test(method) ? 'read' : 'write';
}
