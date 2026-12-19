import { buildRequestSignature, createRequestMatcher } from "./matcher.js";
import { createSanitizer } from "./sanitizer.js";

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options"
]);

function resolveRef(spec, ref, seen = new Set()) {
  if (!ref || typeof ref !== "string" || !ref.startsWith("#/")) {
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

  let current = spec;
  for (const part of parts) {
    if (current && typeof current === "object" && part in current) {
      current = current[part];
    } else {
      return null;
    }
  }

  if (current && typeof current === "object" && current.$ref) {
    return resolveRef(spec, current.$ref, seen);
  }
  return current;
}

function synthesizeFromSchema(spec, schema, seenRefs = new Set()) {
  if (!schema || typeof schema !== "object") {
    return {};
  }

  if (schema.$ref) {
    if (seenRefs.has(schema.$ref)) {
      return {};
    }
    const nextSeen = new Set(seenRefs);
    nextSeen.add(schema.$ref);
    const resolved = resolveRef(spec, schema.$ref);
    return resolved ? synthesizeFromSchema(spec, resolved, nextSeen) : {};
  }

  if (schema.example !== undefined) {
    return schema.example;
  }
  if (schema.default !== undefined) {
    return schema.default;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const merged = {};
    for (const part of schema.allOf) {
      const val = synthesizeFromSchema(spec, part, seenRefs);
      if (val && typeof val === "object" && !Array.isArray(val)) {
        Object.assign(merged, val);
      }
    }
    return merged;
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return synthesizeFromSchema(spec, schema.oneOf[0], seenRefs);
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return synthesizeFromSchema(spec, schema.anyOf[0], seenRefs);
  }

  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;

  if (type === "object" || schema.properties) {
    const obj = {};
    if (schema.properties && typeof schema.properties === "object") {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        obj[key] = synthesizeFromSchema(spec, propSchema, seenRefs);
      }
    }
    return obj;
  }

  if (type === "array" || schema.items) {
    const item = schema.items ? synthesizeFromSchema(spec, schema.items, seenRefs) : {};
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
    switch (schema.format) {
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

function materializePathParams(urlPath, parameters = [], spec = {}) {
  const paramMap = new Map();
  for (const rawParam of parameters) {
    const param = rawParam?.$ref ? resolveRef(spec, rawParam.$ref) : rawParam;
    if (param && param.in === "path" && param.name) {
      const sample =
        param.example ??
        param.schema?.example ??
        (param.schema?.type === "integer" || param.schema?.type === "number" ? "1" : "123");
      paramMap.set(param.name, String(sample));
    }
  }

  return urlPath.replace(/\{([^}]+)\}/g, (_, name) => paramMap.get(name) ?? "123");
}

function extractRequestBodyExample(spec, operation) {
  // OpenAPI 3.x
  if (operation.requestBody) {
    const rb = operation.requestBody.$ref
      ? resolveRef(spec, operation.requestBody.$ref)
      : operation.requestBody;
    const jsonMedia = rb?.content?.["application/json"];
    if (jsonMedia) {
      if (jsonMedia.example !== undefined) return jsonMedia.example;
      if (jsonMedia.examples) {
        const first = Object.values(jsonMedia.examples)[0];
        const resolved = first?.$ref ? resolveRef(spec, first.$ref) : first;
        if (resolved?.value !== undefined) return resolved.value;
      }
      if (jsonMedia.schema) {
        return synthesizeFromSchema(spec, jsonMedia.schema);
      }
    }
  }

  // Swagger 2.0 body parameter
  if (Array.isArray(operation.parameters)) {
    for (const rawParam of operation.parameters) {
      const param = rawParam?.$ref ? resolveRef(spec, rawParam.$ref) : rawParam;
      if (param && param.in === "body" && param.schema) {
        return synthesizeFromSchema(spec, param.schema);
      }
    }
  }

  return null;
}

function extractResponseVariants(spec, statusCode, responseObj) {
  const resolved = responseObj?.$ref ? resolveRef(spec, responseObj.$ref) : responseObj;
  if (!resolved) return [];

  const status = Number(statusCode);
  if (Number.isNaN(status)) return [];

  if (status === 204 || status === 304) {
    return [{ scenarioHint: status >= 400 ? "error" : "default", status, body: null }];
  }

  // OpenAPI 3.x
  const jsonMedia = resolved.content?.["application/json"];
  if (jsonMedia) {
    if (jsonMedia.examples && typeof jsonMedia.examples === "object") {
      const variants = [];
      for (const [exampleName, rawExample] of Object.entries(jsonMedia.examples)) {
        const ex = rawExample?.$ref ? resolveRef(spec, rawExample.$ref) : rawExample;
        if (ex && ex.value !== undefined) {
          variants.push({
            scenarioHint: exampleName,
            status,
            body: ex.value,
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
export function createSeedFixture(input, options = {}) {
  const method = (input.method || "GET").toUpperCase();
  const url = input.url || "/";
  const requestHeaders = input.headers || {};
  const requestBody = input.body ?? null;

  const status = options.status ?? 200;
  const statusText = options.statusText ?? (status === 204 ? "No Content" : "OK");
  const responseHeaders = options.responseHeaders ?? {
    "content-type": options.contentType || "application/json"
  };
  const responseBody = options.responseBody ?? null;
  const scenario = options.scenario && options.scenario !== "default" ? options.scenario : undefined;

  const sanitizer = createSanitizer(options.sanitization ? { sanitization: options.sanitization } : {});
  const safeReq = {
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
  const protocol = detected?.protocol && detected.protocol !== "rest" ? detected.protocol : undefined;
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
export function generateFixturesFromOpenApi(spec, options = {}) {
  if (!spec || typeof spec !== "object" || !spec.paths) {
    throw new Error("[Mock & Replay Harness] Invalid OpenAPI specification: missing 'paths' object.");
  }

  const basePath = typeof spec.basePath === "string" && spec.basePath !== "/" ? spec.basePath.replace(/\/+$/, "") : "";
  const includeErrors = options.includeErrors ?? true;
  const explicitScenario = options.scenario;
  const fixtures = [];

  for (const [rawPath, pathItem] of Object.entries(spec.paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const pathParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const [methodKey, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(methodKey.toLowerCase()) || !operation || typeof operation !== "object") {
        continue;
      }

      const method = methodKey.toUpperCase();
      const allParams = [...pathParams, ...(Array.isArray(operation.parameters) ? operation.parameters : [])];
      const materializedPath = `${basePath}${materializePathParams(rawPath, allParams, spec)}`;
      const requestBody = extractRequestBodyExample(spec, operation);
      const responses = operation.responses || {};

      let hasDefaultSuccess = false;
      for (const [statusCode, responseObj] of Object.entries(responses)) {
        const numericStatus = Number(statusCode);
        if (Number.isNaN(numericStatus)) continue;
        if (!includeErrors && numericStatus >= 400) continue;

        const variants = extractResponseVariants(spec, statusCode, responseObj);
        for (const variant of variants) {
          let scenario = explicitScenario;
          if (!scenario) {
            if (variant.scenarioHint && variant.scenarioHint !== "default" && variant.scenarioHint !== "success") {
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
