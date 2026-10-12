/**
 * REQ-27 (A-14): Codex's `--output-schema` follows OpenAI's strict structured-output subset: every object lists all of
 * its properties in `required` and sets `additionalProperties: false`, and value constraints (lengths, patterns,
 * formats, bounds) are not all accepted. The transport therefore sends a compatible variant of each role's JSON Schema:
 *
 * - only structural keywords are kept (`type`, `properties`, `required`, `additionalProperties`, `items`, `enum`,
 *   `const`, `anyOf`, `description`); constraints are dropped, because Zod stays the only judge of validity (an output
 *   that breaks one gets the run's single corrective call);
 * - a property that was optional becomes required and nullable (`anyOf: [<schema>, { type: 'null' }]`), and the
 *   transport removes those nulls from the answer before Zod sees it (`stripOptionalNulls`).
 */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };

const KEPT_KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'anyOf', 'description']);

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function codexOutputSchema(schema: object): Schema {
  return strict(schema as Schema);
}

function strict(node: Schema): Schema {
  const out: Schema = {};
  for (const [key, value] of Object.entries(node)) {
    if (!KEPT_KEYWORDS.has(key)) continue;
    if (key === 'properties' && isSchema(value)) {
      const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
      const properties: Schema = {};
      for (const [name, child] of Object.entries(value)) {
        if (!isSchema(child)) continue;
        const converted = strict(child);
        properties[name] = required.has(name) ? converted : { anyOf: [converted, { type: 'null' }] };
      }
      out.properties = properties;
      out.required = Object.keys(properties);
    } else if (key === 'items' && isSchema(value)) {
      out.items = strict(value);
    } else if (key === 'anyOf' && Array.isArray(value)) {
      out.anyOf = value.filter(isSchema).map(strict);
    } else if (key === 'required' || key === 'additionalProperties') {
      // Rewritten below for objects.
    } else {
      out[key] = value as Json;
    }
  }
  if (out.type === 'object' || out.properties !== undefined) {
    out.properties ??= {};
    out.required ??= [];
    out.additionalProperties = false;
  }
  return out;
}

/**
 * Removes the nulls the strict variant forced into optional properties, walking the answer alongside the original
 * schema, so the answer Zod validates has the shape of the role's real schema. Values are never added or changed.
 */
export function stripOptionalNulls(value: unknown, schema: object): unknown {
  const node = schema as Schema;
  if (Array.isArray(value)) {
    const items = isSchema(node.items) ? node.items : null;
    return items ? value.map((entry) => stripOptionalNulls(entry, items)) : value;
  }
  if (typeof value !== 'object' || value === null) return value;
  const properties = isSchema(node.properties) ? node.properties : null;
  if (!properties) return value;
  const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null && !required.has(key)) continue;
    const child = properties[key];
    out[key] = isSchema(child) ? stripOptionalNulls(entry, child) : entry;
  }
  return out;
}

/** The compatibility check of AC-20: only kept keywords; every object closed, with all of its properties required. */
export function isCodexCompatibleSchema(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(isCodexCompatibleSchema);
  if (!isSchema(node)) return true;
  for (const key of Object.keys(node)) if (!KEPT_KEYWORDS.has(key)) return false;
  if (node.type === 'object' || node.properties !== undefined) {
    if (node.additionalProperties !== false || !isSchema(node.properties) || !Array.isArray(node.required)) return false;
    const keys = Object.keys(node.properties);
    if (keys.length !== node.required.length || !keys.every((k) => (node.required as string[]).includes(k))) return false;
    if (!Object.values(node.properties).every(isCodexCompatibleSchema)) return false;
  }
  if (node.items !== undefined && !isCodexCompatibleSchema(node.items)) return false;
  if (node.anyOf !== undefined && !isCodexCompatibleSchema(node.anyOf)) return false;
  return true;
}
