// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const sourcePath = "schema/te-hardware/v1/hardware.schema.json";
const root = new URL("../", import.meta.url);
const source = await readFile(new URL(sourcePath, root));
const { $defs: definitions } = JSON.parse(source);
const banner = [
  "// SPDX-License-Identifier: MIT",
  `// Generated from ${sourcePath}. Do not edit.`,
  `// Schema SHA-256: ${createHash("sha256").update(source).digest("hex")}`,
].join("\n");

function reference(node) {
  const [, name] = /^#\/\$defs\/([A-Z][A-Za-z0-9]*)$/.exec(node.$ref) ?? [];
  if (!name || !Object.hasOwn(definitions, name)) throw new Error(`Invalid schema reference: ${node.$ref}`);
  return name;
}

function fields(node) {
  if (node.type !== "object") throw new Error("Expected a record in the hardware schema");
  return Object.entries(node.properties).map(([name, value]) => ({
    name, value, required: node.required.includes(name),
  }));
}

function type(node, language) {
  if (node.$ref) return reference(node);
  if (node.type === "array") {
    const item = type(node.items, language);
    return language === "Swift" ? `[${item}]` : `ReadonlyArray<${item}>`;
  }
  const scalar = {
    Swift: { string: "String", integer: "Int", boolean: "Bool" },
    TypeScript: { string: "string", integer: "number", boolean: "boolean" },
  }[language][node.type];
  if (!scalar) throw new Error(`Unsupported ${language} type: ${JSON.stringify(node)}`);
  return scalar;
}

function ts(name, node) {
  if (node.enum) return `export type ${name} = ${node.enum.map(JSON.stringify).join(" | ")};`;
  if (node.oneOf) return `export type ${name} = ${node.oneOf.map(reference).join(" | ")};`;
  const properties = fields(node).map(({ name, value, required }) =>
    `  readonly ${name}${required ? "" : "?"}: ${value.const === undefined ? type(value, "TypeScript") : JSON.stringify(value.const)};`);
  return [`export interface ${name} {`, ...properties, "}"].join("\n");
}

function swiftUnion(name, members) {
  const variants = members.map((member) => {
    const payload = reference(member);
    const tag = definitions[payload].properties.kind?.const;
    if (!tag || !definitions[payload].required.includes("kind")) throw new Error(`Missing discriminant: ${payload}`);
    return { tag, payload };
  });
  if (new Set(variants.map(({ tag }) => tag)).size !== variants.length) throw new Error(`Duplicate discriminant in ${name}`);
  return [
    `public enum ${name}: Codable, Equatable, Sendable {`,
    ...variants.map(({ tag, payload }) => `  case ${tag}(${payload})`),
    "",
    "  private enum CodingKeys: String, CodingKey { case kind }",
    `  private enum Kind: String, Codable { case ${variants.map(({ tag }) => tag).join(", ")} }`,
    "",
    "  public init(from decoder: Decoder) throws {",
    "    let fields = try decoder.container(keyedBy: CodingKeys.self)",
    "    switch try fields.decode(Kind.self, forKey: .kind) {",
    ...variants.map(({ tag, payload }) => `    case .${tag}: self = .${tag}(try ${payload}(from: decoder))`),
    "    }",
    "  }",
    "",
    "  public func encode(to encoder: Encoder) throws {",
    "    var fields = encoder.container(keyedBy: CodingKeys.self)",
    "    switch self {",
    ...variants.flatMap(({ tag }) => [
      `    case let .${tag}(payload):`,
      `      try fields.encode(Kind.${tag}, forKey: .kind)`,
      "      try payload.encode(to: encoder)",
    ]),
    "    }",
    "  }",
    "}",
  ].join("\n");
}

function swift(name, node) {
  if (node.enum) {
    return [
      `public enum ${name}: String, Codable, Equatable, Sendable {`,
      ...node.enum.map((value) => {
        const key = value === value.toUpperCase() ? value.toLowerCase() : value;
        return `  case ${key}${key === value ? "" : ` = ${JSON.stringify(value)}`}`;
      }),
      "}",
    ].join("\n");
  }
  if (node.oneOf) return swiftUnion(name, node.oneOf);
  // The enum writes the literal discriminant. Its payload exposes only the fields that vary.
  const properties = fields(node).filter(({ value }) => value.const === undefined)
    .map(({ name, value, required }) => ({ name, type: type(value, "Swift") + (required ? "" : "?"), required }));
  return [
    `public struct ${name}: Codable, Equatable, Sendable {`,
    ...properties.map(({ name, type }) => `  public let ${name}: ${type}`),
    "",
    "  public init(",
    properties.map(({ name, type, required }) => `    ${name}: ${type}${required ? "" : " = nil"}`).join(",\n"),
    "  ) {",
    ...properties.map(({ name }) => `    self.${name} = ${name}`),
    "  }",
    "}",
  ].join("\n");
}

const check = process.argv.includes("--check");
// The page validates every input it receives against the schema itself.
const tsDefinitions = `\n\nexport const definitions: Readonly<Record<string, Schema>> = ${JSON.stringify(definitions, null, 2)};`;

for (const [path, compiler, imports, footer] of [
  ["desktop/cockpit/generated/hardware.ts", ts, 'import type { Schema } from "../src/schema.js";\n', tsDefinitions],
  ["desktop/native/ModelPlanTEShell/Sources/ModelPlanShellInterface/HardwareV1.generated.swift", swift, "\nimport Foundation\n", ""],
]) {
  const destination = new URL(path, root);
  const output = `${banner}\n${imports}\n${Object.entries(definitions).map(([name, node]) => compiler(name, node)).join("\n\n")}${footer}\n`;
  if (check) {
    if (await readFile(destination, "utf8") !== output) throw new Error(`Hardware v1 drift: ${path}`);
  } else {
    await writeFile(destination, output);
  }
}
