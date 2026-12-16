/**
 * Tool input schemas use ECMAScript regular expressions. A client that checks
 * schemas with RE2 (the Antigravity CLI, a Go program) refuses `\uXXXX`
 * escapes and with them its whole toolbox. This rewrites those escapes to the
 * equivalent RE2 form `\x{...}` in a copy of the schema served to such a
 * client. Calls are still validated by the Runner against the original schema.
 */

type Json = unknown;

const HEX4 = /^[0-9a-fA-F]{4}$/;

/**
 * The first construct in `pattern` that RE2 refuses (lookaround, backreference,
 * a \u or \c escape), or null. Conservative: it does not prove a pattern valid.
 */
export function re2Incompatibility(pattern: string): string | null {
  for (let index = 0; index < pattern.length; index++) {
    if (pattern[index] !== "\\") continue;
    const next = pattern[index + 1] ?? "";
    if (next === "u") return "\\u escape";
    if (/[1-9]/.test(next)) return "backreference";
    if (next === "k") return "named backreference";
    if (next === "c") return "control escape";
    index++;
  }
  if (/\(\?<?[=!]/.test(pattern)) return "lookaround";
  return null;
}

/**
 * The RE2 form of an ECMAScript pattern, or null when it has none (a lone
 * surrogate, lookaround, a backreference). A schema served without such a
 * pattern is looser for the client only; the Runner validates the original.
 */
export function re2PortablePattern(pattern: string): string | null {
  const portable = escapesToRe2(pattern);
  return portable !== null && re2Incompatibility(portable) === null ? portable : null;
}

function escapesToRe2(pattern: string): string | null {
  let output = "";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character !== "\\") { output += character; continue; }
    const next = pattern[index + 1];
    if (next !== "u") {
      // Copy any other escape whole, so an escaped backslash never starts a new one.
      output += character + (next ?? "");
      index++;
      continue;
    }
    let codePoint: number;
    let consumed: number;
    const braced = /^\{([0-9a-fA-F]{1,6})\}/.exec(pattern.slice(index + 2));
    if (braced) {
      codePoint = Number.parseInt(braced[1]!, 16);
      consumed = 2 + braced[0].length;
    } else if (HEX4.test(pattern.slice(index + 2, index + 6))) {
      codePoint = Number.parseInt(pattern.slice(index + 2, index + 6), 16);
      consumed = 6;
      if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
        const low = pattern.slice(index + 6, index + 12);
        const lowCode = /^\\u[0-9a-fA-F]{4}$/.test(low) ? Number.parseInt(low.slice(2), 16) : NaN;
        if (!(lowCode >= 0xdc00 && lowCode <= 0xdfff)) return null;
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (lowCode - 0xdc00);
        consumed = 12;
      } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
        return null;
      }
    } else {
      return null;
    }
    output += `\\x{${codePoint.toString(16).padStart(4, "0")}}`;
    index += consumed - 1;
  }
  return output;
}

const LITERAL_DATA_SCHEMA_KEYWORDS = new Set(["enum", "const"]);

const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "$defs",
  "definitions",
]);

/** A copy of `schema` whose `pattern` values and `patternProperties` keys are RE2-portable. */
export function re2PortableSchema(schema: Json): Json {
  if (Array.isArray(schema)) return schema.map(re2PortableSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const result: Record<string, Json> = {};
  for (const [key, value] of Object.entries(schema as Record<string, Json>)) {
    if (LITERAL_DATA_SCHEMA_KEYWORDS.has(key)) {
      result[key] = structuredClone(value);
    } else if (key === "pattern" && typeof value === "string") {
      const portable = re2PortablePattern(value);
      if (portable !== null) result[key] = portable;
    } else if (key === "patternProperties" && value !== null && typeof value === "object" && !Array.isArray(value)) {
      const properties: Record<string, Json> = {};
      for (const [pattern, subschema] of Object.entries(value as Record<string, Json>)) {
        const portable = re2PortablePattern(pattern);
        if (portable !== null) properties[portable] = re2PortableSchema(subschema);
      }
      result[key] = properties;
    } else if (SCHEMA_MAP_KEYWORDS.has(key) && value !== null && typeof value === "object" && !Array.isArray(value)) {
      const entries: Record<string, Json> = {};
      for (const [entryKey, subschema] of Object.entries(value as Record<string, Json>)) {
        entries[entryKey] = re2PortableSchema(subschema);
      }
      result[key] = entries;
    } else {
      result[key] = re2PortableSchema(value);
    }
  }
  return result;
}

const COMPACT_DROPPED_SCHEMA_KEYWORDS = new Set([
  "description",
  "title",
  "$schema",
  "$id",
  "examples",
  "default",
  "format",
  "pattern",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "uniqueItems",
  "allOf",
  "if",
  "then",
  "else",
  "not",
]);

const DEFAULT_COMPACT_DESCRIPTION_MAX_LENGTH = 120;

/**
 * Compact a tool's top-level MCP description for clients with a tight total
 * tool-declaration budget (e.g., Antigravity CLI, which counts full
 * `functionDeclarations` including descriptions and silently drops large tools
 * like `paperclip_finish` / `paperclip_block` when the server overflows).
 */
export function compactToolDescription(
  description: string | undefined,
  maxLength = DEFAULT_COMPACT_DESCRIPTION_MAX_LENGTH,
): string | undefined {
  if (description === undefined) return undefined;
  const normalized = description.trim().replace(/\s+/g, " ");
  if (normalized.length <= maxLength) return normalized;
  const sentenceEnd = normalized.indexOf(". ");
  const firstSentence = sentenceEnd > 0 ? normalized.slice(0, sentenceEnd + 1) : normalized;
  if (firstSentence.length <= maxLength) {
    return firstSentence;
  }
  const withoutParentheticals = firstSentence.replace(/\s*\([^)]*\)/g, "").replace(/\s+([.,;:])/g, "$1").trim();
  if (withoutParentheticals.length > 0 && withoutParentheticals.length <= maxLength) {
    return withoutParentheticals;
  }
  if (maxLength <= 3) return normalized.slice(0, Math.max(0, maxLength));
  const slice = normalized.slice(0, maxLength - 3);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = (lastSpace > Math.floor(maxLength / 2) ? slice.slice(0, lastSpace) : slice).trimEnd();
  return `${trimmed}...`;
}

function literalJsonType(values: Json[]): string | undefined {
  const types = new Set(values.map(value => {
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
    return typeof value === "string" || typeof value === "boolean" ? typeof value : undefined;
  }));
  if (types.size === 2 && types.has("integer") && types.has("number")) return "number";
  if (types.size > 1 && types.has("string")) return "string";
  const [only] = types;
  return types.size === 1 ? only : undefined;
}

// Matches oneOf/anyOf branches that only require one of the parent's properties.
function isRequiredOnlyBranchList(value: Json): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(branch => {
    if (branch === null || typeof branch !== "object" || Array.isArray(branch)) return false;
    const { properties, required, ...rest } = branch as Record<string, Json>;
    if (Object.keys(rest).length > 0 || !Array.isArray(required)) return false;
    if (properties === undefined) return true;
    return properties !== null && typeof properties === "object" && !Array.isArray(properties)
      && Object.values(properties).every(prop => prop !== null && typeof prop === "object" && Object.keys(prop).length === 0);
  });
}

// Gives an enum/const node an explicit `type` and keeps nullability in `type`, as Gemini requires.
function withExplicitLiteralType(node: Record<string, Json>): Record<string, Json> {
  const literals = Array.isArray(node.enum) ? node.enum : "const" in node ? [node.const] : undefined;
  if (!literals) return node;
  const nonNull = literals.filter(value => value !== null);
  const type = literalJsonType(nonNull);
  if (!type) return node;
  if (node.type === undefined && node.anyOf === undefined && node.oneOf === undefined && node.allOf === undefined && node.$ref === undefined) {
    node.type = nonNull.length < literals.length ? [type, "null"] : type;
  }
  // Gemini accepts enum only on strings; non-string literals keep just their type.
  if (type !== "string") {
    delete node.enum;
    delete node.const;
  } else if (Array.isArray(node.enum)) {
    // Gemini rejects a type list beside enum, so string enums advertise one scalar type without null.
    if (Array.isArray(node.type) && node.type.includes("string")) node.type = "string";
    node.enum = literals.filter(value => typeof value === "string");
  }
  return node;
}

/**
 * Compact a JSON Schema for MCP clients with a tight total tool-declaration
 * byte budget (e.g., Antigravity CLI, which packs MCP tools smallest-first and
 * drops large tools like `paperclip_finish` when the server overflows).
 * Drops metadata/format/pattern/range keywords from schema nodes while
 * preserving all property names (including keys named `description` or
 * `title`), nullable types outside string enums, literal string `enum`/`const` values, and `required`
 * lists. Calls are still validated against the original full schema.
 */
export function compactToolInputSchema(schema: Json): Json {
  if (Array.isArray(schema)) return schema.map(compactToolInputSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const record = schema as Record<string, Json>;
  const result: Record<string, Json> = {};
  for (const [key, value] of Object.entries(record)) {
    if (COMPACT_DROPPED_SCHEMA_KEYWORDS.has(key)) continue;
    if (key === "additionalProperties" && typeof value === "boolean") continue;
    if ((key === "oneOf" || key === "anyOf") && isRequiredOnlyBranchList(value)) continue;
    if (LITERAL_DATA_SCHEMA_KEYWORDS.has(key)) {
      result[key] = structuredClone(value);
    } else if ((key === "patternProperties" || SCHEMA_MAP_KEYWORDS.has(key)) && value !== null && typeof value === "object" && !Array.isArray(value)) {
      const entries: Record<string, Json> = {};
      for (const [propName, propSchema] of Object.entries(value as Record<string, Json>)) {
        entries[propName] = compactToolInputSchema(propSchema);
      }
      result[key] = entries;
    } else {
      result[key] = compactToolInputSchema(value);
    }
  }
  return withExplicitLiteralType(result);
}
