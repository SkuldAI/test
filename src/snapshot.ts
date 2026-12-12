/**
 * Argument snapshots: JSON-safe, capped and redacted, taken at call time.
 * They never go to the committed report; they only help assertions and error messages.
 */
export const DEFAULT_ARG_CAP = 2048;
export const REDACTED = '[redacted]';

const SECRET_KEY = /authorization|token|password|secret|cookie/i;
const MAX_DEPTH = 6;
const MAX_ENTRIES = 50;

function describeFunction(fn: Function): string {
  return `[function ${fn.name || 'anonymous'}]`;
}

function toSafe(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value ?? null;

  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'bigint':
      return `${value}n`;
    case 'symbol':
      return value.toString();
    case 'function':
      return describeFunction(value as Function);
    default:
      break;
  }

  const obj = value as object;
  if (seen.has(obj)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[deep]';

  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? '[invalid date]' : obj.toISOString();
  if (obj instanceof RegExp) return obj.toString();
  if (obj instanceof Error) return `[${obj.name}: ${obj.message}]`;
  if (obj instanceof Map) return `[Map ${obj.size}]`;
  if (obj instanceof Set) return `[Set ${obj.size}]`;
  if (ArrayBuffer.isView(obj)) return `[binary ${obj.byteLength} bytes]`;
  if (obj instanceof ArrayBuffer) return `[binary ${obj.byteLength} bytes]`;
  if (typeof (obj as { then?: unknown }).then === 'function') return '[promise]';

  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const items = obj.slice(0, MAX_ENTRIES).map((item) => toSafe(item, depth + 1, seen));
      if (obj.length > MAX_ENTRIES) items.push(`[${obj.length - MAX_ENTRIES} more items]`);
      return items;
    }

    const out: Record<string, unknown> = {};
    const keys = Object.keys(obj);
    for (const key of keys.slice(0, MAX_ENTRIES)) {
      out[key] = SECRET_KEY.test(key) ? REDACTED : toSafe((obj as Record<string, unknown>)[key], depth + 1, seen);
    }
    if (keys.length > MAX_ENTRIES) out['[more keys]'] = keys.length - MAX_ENTRIES;
    return out;
  } finally {
    seen.delete(obj);
  }
}

/** One argument: redacted, JSON-safe, and replaced by a note when its JSON is over `cap` bytes. */
export function snapshotValue(value: unknown, cap: number = DEFAULT_ARG_CAP): unknown {
  let safe: unknown;
  try {
    safe = toSafe(value, 0, new WeakSet());
  } catch {
    return '[unserializable]';
  }

  let json: string;
  try {
    json = JSON.stringify(safe) ?? 'null';
  } catch {
    return '[unserializable]';
  }

  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= cap) return safe;

  const note = `[truncated ${bytes} bytes] `;
  return note + json.slice(0, Math.max(0, cap - note.length));
}

export function snapshotArgs(args: readonly unknown[], cap: number = DEFAULT_ARG_CAP): unknown[] {
  return Array.from(args, (arg) => snapshotValue(arg, cap));
}
