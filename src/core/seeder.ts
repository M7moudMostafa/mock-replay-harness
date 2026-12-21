import { buildRequestSignature, createRequestMatcher } from "./matcher.js";
import { createSanitizer } from "./sanitizer.js";
import { isPlainObject, normalizeHeaders } from "./shared.js";
import type {
  FixtureEntry,
  OpenApiImportOptions,
  OpenApiSpec,
  RequestInput,
  SeedFixtureOptions
} from "./types.js";

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options"
]);

interface OpenApiSchemaNode {
  $ref?: string;
  example?: unknown;
  default?: unknown;
  enum?: unknown[];
  allOf?: OpenApiSchemaNode[];
  oneOf?: OpenApiSchemaNode[];
  anyOf?: OpenApiSchemaNode[];
  type?: string | string[];
  properties?: Record<string, OpenApiSchemaNode>;
  items?: OpenApiSchemaNode;
  format?: string;
}

interface OpenApiParameter {
  $ref?: string;
  in?: string;
  name?: string;
  example?: unknown;
  schema?: OpenApiSchemaNode;
}

interface OpenApiExample {
  $ref?: string;
  value?: unknown;
}

interface OpenApiMediaType {
  example?: unknown;
  examples?: Record<string, OpenApiExample>;
  schema?: OpenApiSchemaNode;
}

interface OpenApiRequestBody {
  $ref?: string;
  content?: Record<string, OpenApiMediaType>;
}

interface OpenApiResponse {
  $ref?: string;
  description?: string;
  content?: Record<string, OpenApiMediaType>;
  examples?: Record<string, unknown>;
  schema?: OpenApiSchemaNode;
}

interface OpenApiOperation {
  parameters?: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  responses?: Record<string, OpenApiResponse>;
}

interface ResponseVariant {
  scenarioHint: string;
  status: number;
  body: unknown;
  contentType?: string;
}

function resolveRef(spec: Record<string, unknown>, ref: string, seen = new Set<string>()): unknown {
  if (!ref.startsWith("#/")) {
    return null;
  }
  if (seen.has(ref)) {
    return null;
  }
  seen.add(ref);

  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));

  let current: unknown = spec;
  for (const part of parts) {
    if (isPlainObject(current) && part in current) {
      current = current[part];
    } else {
      return null;
    }
  }

  if (isPlainObject(current) && typeof current.$ref === "string") {
    return resolveRef(spec, current.$ref, seen);
  }
  return current;
}

function synthesizeFromSchema(
  spec: Record<string, unknown>,
  schema: OpenApiSchemaNode | undefined,
  seenRefs = new Set<string>()
): unknown {
  if (!isPlainObject(schema)) {
    return {};
  }

  const node = schema as OpenApiSchemaNode;
  if (node.$ref) {
    if (seenRefs.has(node.$ref)) {
      return {};
    }
    const nextSeen = new Set(seenRefs);
    nextSeen.add(node.$ref);
    const resolved = resolveRef(spec, node.$ref);
    return isPlainObject(resolved)
      ? synthesizeFromSchema(spec, resolved as OpenApiSchemaNode, nextSeen)
      : {};
  }

  if (node.example !== undefined) {
    return node.example;
  }
  if (node.default !== undefined) {
    return node.default;
  }
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    return node.enum[0];
  }

  if (Array.isArray(node.allOf) && node.allOf.length > 0) {
    const merged: Record<string, unknown> = {};
    for (const part of node.allOf) {
      const val = synthesizeFromSchema(spec, part, seenRefs);
      if (isPlainObject(val)) {
        Object.assign(merged, val);
      }
    }
    return merged;
  }

  if (Array.isArray(node.oneOf) && node.oneOf.length > 0) {
    return synthesizeFromSchema(spec, node.oneOf[0], seenRefs);
  }
  if (Array.isArray(node.anyOf) && node.anyOf.length > 0) {
    return synthesizeFromSchema(spec, node.anyOf[0], seenRefs);
  }

  const type = Array.isArray(node.type) ? node.type[0] : node.type;

  if (type === "object" || node.properties) {
    const obj: Record<string, unknown> = {};
    if (isPlainObject(node.properties)) {
      for (const [key, propSchema] of Object.entries(node.properties)) {
        obj[key] = synthesizeFromSchema(spec, propSchema as OpenApiSchemaNode, seenRefs);
      }
    }
    return obj;
  }

  if (type === "array" || node.items) {
    const item = node.items ? synthesizeFromSchema(spec, node.items, seenRefs) : {};
    return [item];
  }

  if (type === "integer" || type === "number") {
    return 1;
  }
  if (type === "boolean") {
    return true;
  }
  if (type === "null") {
    return null;
  }

  if (type === "string" || !type) {
    switch (node.format) {
      case "uuid":
        return "00000000-0000-4000-8000-000000000000";
      case "email":
        return "user@example.com";
      case "date-time":
        return "2026-01-01T00:00:00.000Z";
      case "date":
        return "2026-01-01";
      case "uri":
      case "url":
        return "https://example.com";
      default:
        return "string";
    }
  }

  return null;
}

function materializePathParams(
  urlPath: string,
  parameters: readonly OpenApiParameter[],
  spec: Record<string, unknown>
): string {
  const paramMap = new Map<string, string>();
  for (const rawParam of parameters) {
    const resolved = rawParam?.$ref ? resolveRef(spec, rawParam.$ref) : rawParam;
    const param = isPlainObject(resolved) ? (resolved as OpenApiParameter) : null;
    if (param && param.in === "path" && param.name) {
      const sample =
        param.example ??
        param.schema?.example ??
        (param.schema?.type === "integer" || param.schema?.type === "number" ? "1" : "123");
      paramMap.set(param.name, String(sample));
    }
  }

  return urlPath.replace(/\{([^}]+)\}/g, (_, name: string) => paramMap.get(name) ?? "123");
}

function extractRequestBodyExample(
  spec: Record<string, unknown>,
  operation: OpenApiOperation
): unknown {
  // OpenAPI 3.x
  if (operation.requestBody) {
    const resolvedRb = operation.requestBody.$ref
      ? resolveRef(spec, operation.requestBody.$ref)
      : operation.requestBody;
    const rb = isPlainObject(resolvedRb) ? (resolvedRb as OpenApiRequestBody) : null;
    const jsonMedia = rb?.content?.["application/json"];
    if (jsonMedia) {
      if (jsonMedia.example !== undefined) return jsonMedia.example;
      if (jsonMedia.examples) {
        const first = Object.values(jsonMedia.examples)[0];
        const resolvedEx = first?.$ref ? resolveRef(spec, first.$ref) : first;
        if (isPlainObject(resolvedEx) && resolvedEx.value !== undefined) {
          return resolvedEx.value;
        }
      }
      if (jsonMedia.schema) {
        return synthesizeFromSchema(spec, jsonMedia.schema);
      }
    }
  }

  // Swagger 2.0 body parameter
  if (Array.isArray(operation.parameters)) {
    for (const rawParam of operation.parameters) {
      const resolvedParam = rawParam?.$ref ? resolveRef(spec, rawParam.$ref) : rawParam;
      const param = isPlainObject(resolvedParam) ? (resolvedParam as OpenApiParameter) : null;
      if (param && param.in === "body" && param.schema) {
        return synthesizeFromSchema(spec, param.schema);
      }
    }
  }

  return null;
}

function extractResponseVariants(
  spec: Record<string, unknown>,
  status: number,
  responseObj: OpenApiResponse
): ResponseVariant[] {
  const rawResolved = responseObj?.$ref ? resolveRef(spec, responseObj.$ref) : responseObj;
  if (!isPlainObject(rawResolved)) return [];
  const resolved = rawResolved as OpenApiResponse;

  if (status === 204 || status === 304) {
    return [{ scenarioHint: "default", status, body: null }];
  }

  // OpenAPI 3.x
  const jsonMedia = resolved.content?.["application/json"];
  if (jsonMedia) {
    if (isPlainObject(jsonMedia.examples)) {
      const variants: ResponseVariant[] = [];
      for (const [exampleName, rawExample] of Object.entries(jsonMedia.examples)) {
        const resolvedEx = rawExample?.$ref ? resolveRef(spec, rawExample.$ref) : rawExample;
        if (isPlainObject(resolvedEx) && resolvedEx.value !== undefined) {
          variants.push({
            scenarioHint: exampleName,
            status,
            body: resolvedEx.value,
            contentType: "application/json"
          });
        }
      }
      if (variants.length > 0) return variants;
    }

    if (jsonMedia.example !== undefined) {
      return [
        {
          scenarioHint: status >= 400 ? "error" : "default",
          status,
          body: jsonMedia.example,
          contentType: "application/json"
        }
      ];
    }

    if (jsonMedia.schema) {
      return [
        {
          scenarioHint: status >= 400 ? "error" : "default",
          status,
          body: synthesizeFromSchema(spec, jsonMedia.schema),
          contentType: "application/json"
        }
      ];
    }
  }

  // Swagger 2.0
  if (resolved.examples?.["application/json"] !== undefined) {
    return [
      {
        scenarioHint: status >= 400 ? "error" : "default",
        status,
        body: resolved.examples["application/json"],
        contentType: "application/json"
      }
    ];
  }
  if (resolved.schema) {
    return [
      {
        scenarioHint: status >= 400 ? "error" : "default",
        status,
        body: synthesizeFromSchema(spec, resolved.schema),
        contentType: "application/json"
      }
    ];
  }

  return [
    {
      scenarioHint: status >= 400 ? "error" : "default",
      status,
      body: resolved.description ? { message: resolved.description } : null,
      contentType: "application/json"
    }
  ];
}

/**
 * Creates a sanitized, deterministic seeded fixture entry for contract-first development.
 */
export function createSeedFixture(
  input: RequestInput,
  options: SeedFixtureOptions = {}
): FixtureEntry {
  const method = (input.method || "GET").toUpperCase();
  const url = input.url || "/";
  const requestHeaders = normalizeHeaders(input.headers);
  const requestBody = input.body ?? null;

  const status = options.status ?? 200;
  const statusText = options.statusText ?? (status === 204 ? "No Content" : "OK");
  const responseHeaders = options.responseHeaders ?? {
    "content-type": options.contentType || "application/json"
  };
  const responseBody = options.responseBody ?? null;
  const scenario =
    options.scenario && options.scenario !== "default" ? options.scenario : undefined;

  const sanitizer = createSanitizer(
    options.sanitization ? { sanitization: options.sanitization } : {}
  );
  const safeReq: RequestInput = {
    method,
    url: sanitizer.sanitizeUrl(url),
    headers: sanitizer.sanitizeHeaders(requestHeaders),
    body: sanitizer.sanitizeBody(requestBody)
  };

  const matcherOpts = {
    ...(options.matching ? { matching: options.matching } : {}),
    ...(options.protocols ? { protocols: options.protocols } : {})
  };
  const matcher = createRequestMatcher(matcherOpts);
  const detected = matcher.detectProtocol(safeReq);
  const protocol = detected.protocol !== "rest" ? detected.protocol : undefined;
  const protocolMeta = protocol ? matcher.getMetadata(safeReq) : undefined;
  const signature = buildRequestSignature(safeReq, matcherOpts);

  return sanitizer.sanitizeFixture({
    signature,
    recordedAt: new Date().toISOString(),
    ...(protocol ? { protocol, protocolMeta } : {}),
    seeded: true,
    sequenceIndex: options.sequenceIndex ?? 0,
    ...(scenario ? { scenario } : {}),
    request: {
      method,
      url,
      headers: requestHeaders,
      body: requestBody
    },
    response: {
      status,
      statusText,
      headers: status === 204 ? {} : responseHeaders,
      body: status === 204 ? null : responseBody,
      ...(status !== 204 ? { contentType: options.contentType || "application/json" } : {})
    }
  });
}

/**
 * Generates sanitized, seeded fixture entries from an OpenAPI 3.x or Swagger 2.0 JSON specification.
 */
export function generateFixturesFromOpenApi(
  spec: OpenApiSpec,
  options: OpenApiImportOptions = {}
): FixtureEntry[] {
  if (!isPlainObject(spec) || !isPlainObject(spec.paths)) {
    throw new Error(
      "[Mock & Replay Harness] Invalid OpenAPI specification: missing 'paths' object."
    );
  }

  const basePath =
    typeof spec.basePath === "string" && spec.basePath !== "/"
      ? spec.basePath.replace(/\/+$/, "")
      : "";
  const includeErrors = options.includeErrors ?? true;
  const explicitScenario = options.scenario;
  const fixtures: FixtureEntry[] = [];

  for (const [rawPath, pathItem] of Object.entries(spec.paths)) {
    if (!isPlainObject(pathItem)) continue;
    const pathParams = Array.isArray(pathItem.parameters)
      ? (pathItem.parameters as OpenApiParameter[])
      : [];

    for (const [methodKey, rawOperation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(methodKey.toLowerCase()) || !isPlainObject(rawOperation)) {
        continue;
      }

      const operation = rawOperation as OpenApiOperation;
      const method = methodKey.toUpperCase();
      const allParams = [
        ...pathParams,
        ...(Array.isArray(operation.parameters) ? operation.parameters : [])
      ];
      const materializedPath = `${basePath}${materializePathParams(rawPath, allParams, spec)}`;
      const requestBody = extractRequestBodyExample(spec, operation);
      const responses = operation.responses || {};

      let hasDefaultSuccess = false;
      for (const [statusCode, responseObj] of Object.entries(responses)) {
        const numericStatus = Number(statusCode);
        if (Number.isNaN(numericStatus)) continue;
        if (!includeErrors && numericStatus >= 400) continue;

        const variants = extractResponseVariants(spec, numericStatus, responseObj);
        for (const variant of variants) {
          let scenario = explicitScenario;
          if (!scenario) {
            if (
              variant.scenarioHint !== "default" &&
              variant.scenarioHint !== "success"
            ) {
              scenario = variant.scenarioHint;
            } else if (numericStatus >= 400) {
              scenario = "error";
            } else if (hasDefaultSuccess) {
              scenario = `status-${numericStatus}`;
            } else {
              scenario = "default";
              hasDefaultSuccess = true;
            }
          }

          fixtures.push(
            createSeedFixture(
              {
                method,
                url: materializedPath,
                headers: requestBody !== null ? { "content-type": "application/json" } : {},
                body: requestBody
              },
              {
                status: variant.status,
                responseBody: variant.body,
                contentType: variant.contentType || "application/json",
                scenario,
                matching: options.matching,
                sanitization: options.sanitization
              }
            )
          );
        }
      }
    }
  }

  return fixtures;
}
