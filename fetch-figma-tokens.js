#!/usr/bin/env node
/**
 * fetch-figma-tokens.js
 *
 * Reads all Figma Variables from a file and writes a structured tokens.json.
 *
 * Usage:
 *   FIGMA_TOKEN=<your_personal_access_token> node fetch-figma-tokens.js
 *
 * Requirements:
 *   - A Figma Personal Access Token with "Read Variables" scope
 *     (Account Settings → Personal access tokens → select "Read variables")
 *   - Node.js 18+ (uses built-in fetch)
 *
 * The script maps every variable collection to one of the five canonical groups:
 *   color | typography | spacing | border-radius | shadow
 * Unknown collections are placed under "other".
 */

const FILE_KEY = "6TTQ8Y0uaARx8afWnAQMkr";
const OUTPUT_PATH = "./tokens.json";
const FIGMA_TOKEN = process.env.FIGMA_TOKEN;

if (!FIGMA_TOKEN) {
  console.error(
    "Error: set the FIGMA_TOKEN environment variable before running.\n" +
      "  FIGMA_TOKEN=<token> node fetch-figma-tokens.js"
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function figmaGet(path) {
  const res = await fetch(`https://api.figma.com/v1${path}`, {
    headers: { "X-Figma-Token": FIGMA_TOKEN },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Figma API ${path} → ${res.status}: ${body}`);
  }
  return res.json();
}

/**
 * Resolve a variable alias to its ultimate value across collections/modes.
 * Figma variables can reference other variables; we follow the chain.
 */
function resolveAlias(aliasId, variablesById, modeId) {
  const target = variablesById[aliasId];
  if (!target) return { type: "ALIAS", id: aliasId };
  const val = target.valuesByMode[modeId];
  if (val && val.type === "VARIABLE_ALIAS") {
    return resolveAlias(val.id, variablesById, modeId);
  }
  return val ?? null;
}

/**
 * Format a raw Figma value into something human-readable.
 */
function formatValue(raw, resolvedType) {
  if (raw == null) return null;

  // Colour (RGBA with 0-1 channels)
  if (
    resolvedType === "COLOR" ||
    (typeof raw === "object" && "r" in raw && "g" in raw && "b" in raw)
  ) {
    const r = Math.round(raw.r * 255);
    const g = Math.round(raw.g * 255);
    const b = Math.round(raw.b * 255);
    const a = raw.a !== undefined ? raw.a : 1;
    if (a < 1) {
      return `rgba(${r}, ${g}, ${b}, ${parseFloat(a.toFixed(3))})`;
    }
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }

  // Numeric
  if (typeof raw === "number") {
    return resolvedType === "FLOAT" ? raw : raw;
  }

  // String / boolean passthrough
  return raw;
}

/**
 * Classify a collection name into a canonical group.
 */
function classifyCollection(name) {
  const lower = name.toLowerCase();
  if (/colou?r|palette|hue|brand/.test(lower)) return "color";
  if (/typo|font|text|heading/.test(lower)) return "typography";
  if (/spacing|space|gap|padding|margin/.test(lower)) return "spacing";
  if (/radius|corner|rounded/.test(lower)) return "border-radius";
  if (/shadow|elevation|blur/.test(lower)) return "shadow";
  return "other";
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

(async () => {
  console.log(`Fetching variables from file: ${FILE_KEY} …`);

  const { variables, variableCollections } = (
    await figmaGet(`/files/${FILE_KEY}/variables/local`)
  ).meta;

  // Build a quick lookup map
  const variablesById = Object.fromEntries(
    Object.entries(variables).map(([id, v]) => [id, v])
  );

  // Initialise output structure
  const tokens = {
    color: {},
    typography: {},
    spacing: {},
    "border-radius": {},
    shadow: {},
    other: {},
  };

  // Iterate collections → modes → variables
  for (const [collId, collection] of Object.entries(variableCollections)) {
    const group = classifyCollection(collection.name);

    // Build a mapping of modeId → modeName for this collection
    const modeNames = Object.fromEntries(
      collection.modes.map((m) => [m.modeId, m.name])
    );

    for (const varId of collection.variableIds) {
      const variable = variablesById[varId];
      if (!variable) continue;

      // Build the token entry
      const entry = {
        name: variable.name,
        collection: collection.name,
        type: variable.resolvedType,
        description: variable.description || undefined,
        modes: {},
      };

      for (const [modeId, modeName] of Object.entries(modeNames)) {
        let raw = variable.valuesByMode[modeId];

        // Follow alias chain
        if (raw && raw.type === "VARIABLE_ALIAS") {
          const resolved = resolveAlias(raw.id, variablesById, modeId);
          entry.modes[modeName] = {
            value: formatValue(resolved, variable.resolvedType),
            aliasId: raw.id,
            aliasName: variablesById[raw.id]?.name ?? raw.id,
          };
        } else {
          entry.modes[modeName] = {
            value: formatValue(raw, variable.resolvedType),
          };
        }
      }

      // Flatten single-mode collections (no Light/Dark split) for readability
      const modeEntries = Object.entries(entry.modes);
      if (modeEntries.length === 1) {
        entry.value = modeEntries[0][1].value;
        delete entry.modes;
      }

      // Nest by slash-delimited path  (e.g. "Brand/Primary/500" → Brand.Primary.500)
      const parts = variable.name.split("/");
      let cursor = tokens[group];
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!cursor[part] || typeof cursor[part] !== "object") {
          cursor[part] = {};
        }
        cursor = cursor[part];
      }
      cursor[parts[parts.length - 1]] = entry;
    }
  }

  // Remove empty top-level groups
  for (const key of Object.keys(tokens)) {
    if (Object.keys(tokens[key]).length === 0) {
      delete tokens[key];
    }
  }

  const fs = await import("fs/promises");
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(tokens, null, 2), "utf8");
  console.log(`✓ Written to ${OUTPUT_PATH}`);
  console.log(
    `  Groups: ${Object.keys(tokens)
      .map((k) => `${k} (${Object.keys(tokens[k]).length} top-level entries)`)
      .join(", ")}`
  );
})().catch((err) => {
  console.error("Fatal:", err.message);
  process.exit(1);
});
