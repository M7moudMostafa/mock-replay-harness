import {
  appendMatchedHeadersToSignature,
  cloneDeep,
  isPlainObject,
  normalizeDataValue,
  normalizeHeaderRecord,
  normalizeRequestHeaders,
  normalizeUrl,
  parseBodyForMatching,
  shouldInterceptUrl
} from "../normalize.js";
import type {
  FixtureEntry,
  GraphQLProtocolOptions,
  GraphQLQueryMatchMode,
  NormalizedMatchingConfig,
  NormalizedRequest,
  ProtocolDetectionResult,
  ProtocolMatcher,
  ProtocolMetadata,
  RecordedResponse,
  RequestInput
} from "../types.js";

const SINGLE_PUNCTUATORS = new Set([
  "!",
  "$",
  "&",
  "(",
  ")",
  ":",
  "=",
  "@",
  "[",
  "]",
  "{",
  "|",
  "}"
]);
const OPERATION_KEYWORDS = new Set(["query", "mutation", "subscription"]);

export interface GraphQLToken {
  type: "spread" | "punct" | "string" | "name" | "number";
  value: string;
}

export interface GraphQLOperationDef {
  type: string;
  name: string | null;
}

export interface ParsedGraphQLDocument {
  valid: boolean;
  tokens: GraphQLToken[];
  operations: GraphQLOperationDef[];
  canonical: string;
}

export interface ParsedGraphQLOperation {
  operationType: string;
  operationName: string | null;
  anonymous: boolean;
  query: string;
  canonicalQuery: string;
  persistedHash: string | null;
  variables: unknown;
}

export interface GraphQLDetectionResult extends ProtocolDetectionResult {
  matched: boolean;
  isBatch?: boolean;
  fromQueryString?: boolean;
  operations?: ParsedGraphQLOperation[];
}

interface NormalizedGraphQLOperation {
  operationType: string;
  operationName: string | null;
  anonymous: boolean;
  canonicalQuery: string;
  persistedHash: string | null;
  variables: unknown;
}

interface NormalizedGraphQLRequest extends NormalizedRequest {
  isBatch?: boolean;
  fromQueryString?: boolean;
  operations?: NormalizedGraphQLOperation[];
}

const INVALID_DOC: ParsedGraphQLDocument = {
  valid: false,
  tokens: [],
  operations: [],
  canonical: ""
};

/**
 * Lightweight, zero-dependency GraphQL lexer and structural parser.
 * Strips comments, insignificant whitespace, and commas while preserving
 * string literals and block strings verbatim.
 */
export function parseGraphQLDocument(source: string): ParsedGraphQLDocument {
  if (typeof source !== "string" || source.trim() === "") {
    return { ...INVALID_DOC, tokens: [], operations: [] };
  }

  const tokens: GraphQLToken[] = [];
  const len = source.length;
  let i = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let sawSelectionSet = false;

  while (i < len) {
    const ch = source[i];

    // Whitespace, BOM, and insignificant commas
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "\uFEFF" ||
      ch === ","
    ) {
      i += 1;
      continue;
    }

    // Comment until end of line
    if (ch === "#") {
      while (i < len && source[i] !== "\n" && source[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    // Spread operator `...`
    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      tokens.push({ type: "spread", value: "..." });
      i += 3;
      continue;
    }

    // Single-character punctuators
    if (SINGLE_PUNCTUATORS.has(ch)) {
      if (ch === "{") {
        braceDepth += 1;
        sawSelectionSet = true;
      } else if (ch === "}") {
        braceDepth -= 1;
        if (braceDepth < 0) return { ...INVALID_DOC, tokens: [], operations: [] };
      } else if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        parenDepth -= 1;
        if (parenDepth < 0) return { ...INVALID_DOC, tokens: [], operations: [] };
      } else if (ch === "[") {
        bracketDepth += 1;
      } else if (ch === "]") {
        bracketDepth -= 1;
        if (bracketDepth < 0) return { ...INVALID_DOC, tokens: [], operations: [] };
      }
      tokens.push({ type: "punct", value: ch });
      i += 1;
      continue;
    }

    // Block string """..."""
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      const start = i;
      i += 3;
      let closed = false;
      while (i < len) {
        if (
          source[i] === "\\" &&
          source[i + 1] === '"' &&
          source[i + 2] === '"' &&
          source[i + 3] === '"'
        ) {
          i += 4;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { ...INVALID_DOC, tokens: [], operations: [] };
      }
      tokens.push({ type: "string", value: source.slice(start, i) });
      continue;
    }

    // Standard string "..."
    if (ch === '"') {
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        const c = source[i];
        if (c === "\n" || c === "\r") {
          return { ...INVALID_DOC, tokens: [], operations: [] };
        }
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === '"') {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { ...INVALID_DOC, tokens: [], operations: [] };
      }
      tokens.push({ type: "string", value: source.slice(start, i) });
      continue;
    }

    // Names: [_A-Za-z][_0-9A-Za-z]*
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      const start = i;
      i += 1;
      while (
        i < len &&
        ((source[i] >= "A" && source[i] <= "Z") ||
          (source[i] >= "a" && source[i] <= "z") ||
          (source[i] >= "0" && source[i] <= "9") ||
          source[i] === "_")
      ) {
        i += 1;
      }
      tokens.push({ type: "name", value: source.slice(start, i) });
      continue;
    }

    // Numbers: IntValue / FloatValue
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
        source.slice(i)
      );
      if (!match) {
        return { ...INVALID_DOC, tokens: [], operations: [] };
      }
      tokens.push({ type: "number", value: match[0] });
      i += match[0].length;
      continue;
    }

    // Any unexpected token means this is not valid GraphQL
    return { ...INVALID_DOC, tokens: [], operations: [] };
  }

  if (
    !sawSelectionSet ||
    braceDepth !== 0 ||
    parenDepth !== 0 ||
    bracketDepth !== 0
  ) {
    return { ...INVALID_DOC, tokens: [], operations: [] };
  }

  // Extract top-level executable definitions (operations and fragments)
  const operations: GraphQLOperationDef[] = [];
  let depth = 0;
  let idx = 0;
  let awaitingBody = false;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (depth === 0) {
      if (tok.type === "punct" && tok.value === "{") {
        if (!awaitingBody) {
          operations.push({ type: "query", name: null });
        }
        awaitingBody = false;
        depth += 1;
        idx += 1;
        continue;
      }

      if (!awaitingBody && tok.type === "name" && OPERATION_KEYWORDS.has(tok.value)) {
        const opType = tok.value;
        const next = tokens[idx + 1];
        const opName = next && next.type === "name" ? next.value : null;
        operations.push({ type: opType, name: opName });
        awaitingBody = true;
        idx += opName ? 2 : 1;
        continue;
      }

      if (!awaitingBody && tok.type === "name" && tok.value === "fragment") {
        awaitingBody = true;
        idx += 1;
        continue;
      }

      if (!awaitingBody) {
        return { ...INVALID_DOC, tokens: [], operations: [] };
      }
    }

    if (tok.type === "punct") {
      if (tok.value === "{") depth += 1;
      else if (tok.value === "}") depth -= 1;
    }
    idx += 1;
  }

  if (operations.length === 0 || awaitingBody) {
    return { ...INVALID_DOC, tokens: [], operations: [] };
  }

  const canonical = formatCanonicalTokens(tokens);
  return { valid: true, tokens, operations, canonical };
}

function isWordToken(tok: GraphQLToken): boolean {
  return tok.type === "name" || tok.type === "number";
}

function formatCanonicalTokens(tokens: readonly GraphQLToken[]): string {
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;

    if (prev) {
      const needsSpace =
        (isWordToken(prev) && isWordToken(cur)) ||
        (prev.type === "string" && isWordToken(cur)) ||
        (isWordToken(prev) && cur.type === "spread") ||
        (prev.type === "spread" && cur.type === "name" && cur.value === "on") ||
        (prev.type === "punct" &&
          (prev.value === ")" || prev.value === "]") &&
          isWordToken(cur));
      if (needsSpace) {
        out += " ";
      }
    }
    out += cur.value;
  }
  return out;
}

/**
 * Produces a whitespace-, comment-, and comma-normalized GraphQL query string.
 * Falls back to collapsed whitespace if the input is not a parseable document.
 */
export function canonicalizeGraphQLQuery(query: string): string {
  if (typeof query !== "string") return "";
  const parsed = parseGraphQLDocument(query);
  if (parsed.valid) {
    return parsed.canonical;
  }
  return query.replace(/\s+/g, " ").trim();
}

function parseOperationObject(obj: unknown): ParsedGraphQLOperation | null {
  if (!isPlainObject(obj)) return null;

  const hasQuery = typeof obj.query === "string" && obj.query.trim() !== "";
  const persistedHash =
    isPlainObject(obj.extensions) &&
    isPlainObject(obj.extensions.persistedQuery) &&
    typeof obj.extensions.persistedQuery.sha256Hash === "string"
      ? obj.extensions.persistedQuery.sha256Hash
      : null;

  if (!hasQuery && !persistedHash) {
    return null;
  }

  let parsedDoc: ParsedGraphQLDocument | null = null;
  if (hasQuery) {
    parsedDoc = parseGraphQLDocument(obj.query as string);
    if (!parsedDoc.valid) {
      return null;
    }
  }

  const explicitOpName =
    typeof obj.operationName === "string" && obj.operationName.trim() !== ""
      ? obj.operationName.trim()
      : null;

  let operationType = "query";
  let operationName: string | null = explicitOpName;

  if (parsedDoc && parsedDoc.operations.length > 0) {
    if (explicitOpName) {
      const found = parsedDoc.operations.find((op) => op.name === explicitOpName);
      if (found) {
        operationType = found.type;
        operationName = found.name;
      } else {
        operationType = parsedDoc.operations[0].type;
      }
    } else {
      operationType = parsedDoc.operations[0].type;
      operationName = parsedDoc.operations[0].name;
    }
  }

  let variables: unknown = {};
  if (obj.variables !== undefined && obj.variables !== null && obj.variables !== "") {
    if (typeof obj.variables === "string") {
      try {
        variables = JSON.parse(obj.variables);
      } catch {
        variables = obj.variables;
      }
    } else {
      variables = obj.variables;
    }
  }

  return {
    operationType,
    operationName: operationName || null,
    anonymous: !operationName,
    query: hasQuery ? (obj.query as string) : "",
    canonicalQuery: parsedDoc ? parsedDoc.canonical : "",
    persistedHash,
    variables
  };
}

/**
 * Detects whether an HTTP request carries a GraphQL single or batch operation
 * (via POST JSON, POST application/graphql, or GET query parameters).
 */
export function detectGraphQLRequest(
  input: RequestInput | null | undefined,
  protocolCfg: GraphQLProtocolOptions = {}
): GraphQLDetectionResult {
  if (!input) return { matched: false };

  if (Array.isArray(protocolCfg.endpoints) && protocolCfg.endpoints.length > 0) {
    if (
      !shouldInterceptUrl(input.url || "", protocolCfg.endpoints, undefined, protocolCfg.baseUrl)
    ) {
      return { matched: false };
    }
  }

  const method = (input.method || "GET").toUpperCase();
  const headers = normalizeHeaderRecord(input.headers);
  const contentType = (headers["content-type"] || "").toLowerCase();

  // 1. GET GraphQL request: ?query=...&operationName=...&variables=...
  if (method === "GET" && typeof input.url === "string" && input.url.includes("?")) {
    try {
      const parsedUrl = new URL(input.url, protocolCfg.baseUrl || "http://localhost");
      const queryParam = parsedUrl.searchParams.get("query");
      const opNameParam = parsedUrl.searchParams.get("operationName");
      const varsParam = parsedUrl.searchParams.get("variables");
      const extParam = parsedUrl.searchParams.get("extensions");

      if (queryParam || extParam) {
        let extensions: unknown;
        if (extParam) {
          try {
            extensions = JSON.parse(extParam);
          } catch {
            extensions = undefined;
          }
        }
        const parsedOp = parseOperationObject({
          query: queryParam,
          operationName: opNameParam,
          variables: varsParam,
          extensions
        });
        if (parsedOp) {
          return {
            matched: true,
            isBatch: false,
            fromQueryString: true,
            operations: [parsedOp]
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 2. POST with Content-Type: application/graphql and raw GraphQL query body
  if (contentType.includes("application/graphql") && typeof input.body === "string") {
    let opNameParam: string | null = null;
    let varsParam: string | null = null;
    if (typeof input.url === "string" && input.url.includes("?")) {
      try {
        const parsedUrl = new URL(input.url, protocolCfg.baseUrl || "http://localhost");
        opNameParam = parsedUrl.searchParams.get("operationName");
        varsParam = parsedUrl.searchParams.get("variables");
      } catch {
        // Ignore URL parsing errors
      }
    }
    const parsedOp = parseOperationObject({
      query: input.body,
      operationName: opNameParam,
      variables: varsParam
    });
    if (parsedOp) {
      return {
        matched: true,
        isBatch: false,
        fromQueryString: false,
        operations: [parsedOp]
      };
    }
  }

  // 3. Standard JSON body (single or batch array)
  const parsedBody = parseBodyForMatching(input.body);
  if (isPlainObject(parsedBody)) {
    const parsedOp = parseOperationObject(parsedBody);
    if (parsedOp) {
      return {
        matched: true,
        isBatch: false,
        fromQueryString: false,
        operations: [parsedOp]
      };
    }
  }

  if (Array.isArray(parsedBody) && parsedBody.length > 0) {
    const parsedOps = parsedBody.map((item) => parseOperationObject(item));
    if (parsedOps.every((item): item is ParsedGraphQLOperation => item !== null)) {
      return {
        matched: true,
        isBatch: true,
        fromQueryString: false,
        operations: parsedOps
      };
    }
  }

  return { matched: false };
}

function normalizeGraphQLOperation(
  op: ParsedGraphQLOperation,
  matchingCfg: NormalizedMatchingConfig | undefined,
  protocolCfg: { ignoreFormatting: boolean }
): NormalizedGraphQLOperation {
  const normalizedVariables = normalizeDataValue(op.variables, matchingCfg);
  const queryKey = protocolCfg.ignoreFormatting ? op.canonicalQuery : op.query;
  return {
    operationType: op.operationType,
    operationName: op.operationName,
    anonymous: op.anonymous,
    canonicalQuery: queryKey,
    persistedHash: op.persistedHash,
    variables: normalizedVariables
  };
}

function buildSingleOperationKey(
  op: NormalizedGraphQLOperation,
  protocolCfg: { matchQuery: GraphQLQueryMatchMode }
): string {
  const namePart = op.operationName || "<anonymous>";
  const includeQuery =
    protocolCfg.matchQuery === "always" ||
    (protocolCfg.matchQuery === "anonymous-only" && op.anonymous);

  const queryPart = includeQuery
    ? op.canonicalQuery || op.persistedHash!
    : op.persistedHash && op.anonymous
      ? op.persistedHash
      : "";

  const varsPart = JSON.stringify(op.variables);
  if (queryPart) {
    return `${op.operationType}::${namePart}::${queryPart}::${varsPart}`;
  }
  return `${op.operationType}::${namePart}::${varsPart}`;
}

function normalizeGraphQLEndpointUrl(
  url: string,
  fromQueryString: boolean,
  matchingCfg?: NormalizedMatchingConfig
): string {
  if (!fromQueryString) {
    return normalizeUrl(url, matchingCfg);
  }
  return normalizeUrl(url, {
    ...(matchingCfg ?? {}),
    exact: false,
    extraIgnoreQueryParams: ["query", "operationName", "variables", "extensions"]
  });
}

/**
 * Creates the modular GraphQL protocol matcher.
 */
export function createGraphQLProtocolMatcher(
  protocolCfg: GraphQLProtocolOptions = {}
): ProtocolMatcher {
  const cfg = {
    enabled: true,
    matchQuery: "anonymous-only" as GraphQLQueryMatchMode,
    ignoreFormatting: true,
    resolveBatchFromIndividual: true,
    endpoints: undefined,
    ...protocolCfg
  };

  function normalize(
    input: RequestInput,
    matchingCfg?: NormalizedMatchingConfig
  ): NormalizedGraphQLRequest {
    const detection = detectGraphQLRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
    const httpMethod = (input.method || "POST").toUpperCase();
    const headers = normalizeRequestHeaders(input.headers, matchingCfg);
    const url = normalizeGraphQLEndpointUrl(
      input.url,
      Boolean(detection.fromQueryString),
      matchingCfg
    );

    if (!detection.matched || !detection.operations) {
      return { method: httpMethod, url, headers, body: null };
    }

    const operations = detection.operations.map((op) =>
      normalizeGraphQLOperation(op, matchingCfg, cfg)
    );

    return {
      protocol: "graphql",
      method: httpMethod,
      url,
      headers,
      isBatch: detection.isBatch,
      fromQueryString: detection.fromQueryString,
      operations,
      body: detection.isBatch ? operations : operations[0]
    };
  }

  return {
    name: "graphql",

    detect(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): GraphQLDetectionResult {
      if (!cfg.enabled) return { matched: false };
      return detectGraphQLRequest(input, { ...cfg, baseUrl: matchingCfg?.baseUrl });
    },

    normalize,

    buildSignature(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): string {
      const normalized = normalize(input, matchingCfg);
      const operations = normalized.operations ?? [];
      if (!normalized.isBatch) {
        const opKey = buildSingleOperationKey(operations[0], cfg);
        const baseSignature = `GRAPHQL::${normalized.method}::${normalized.url}::${opKey}`;
        return appendMatchedHeadersToSignature(baseSignature, normalized.headers, matchingCfg);
      }

      const batchKeys = operations.map((op) => buildSingleOperationKey(op, cfg));
      const baseSignature = `GRAPHQL_BATCH::${normalized.method}::${normalized.url}::${JSON.stringify(
        batchKeys
      )}`;
      return appendMatchedHeadersToSignature(baseSignature, normalized.headers, matchingCfg);
    },

    /**
     * Resolves a GraphQL batch request by matching each operation individually
     * when no direct batch fixture exists.
     */
    resolveBatchFallback(
      rawInput: RequestInput,
      resolveSingle: (subInput: RequestInput) => { entry: { response: RecordedResponse } | null } | null
    ): RecordedResponse | null {
      if (!cfg.resolveBatchFromIndividual) return null;
      const detection = detectGraphQLRequest(rawInput, cfg);
      if (!detection.matched || !detection.isBatch) return null;

      const parsedBody = parseBodyForMatching(rawInput.body) as unknown[];
      const results: unknown[] = [];
      for (const opPayload of parsedBody) {
        const subInput: RequestInput = {
          ...rawInput,
          body: opPayload
        };
        const subMatch = resolveSingle(subInput);
        if (!subMatch || !subMatch.entry) {
          return null;
        }
        results.push(cloneDeep(subMatch.entry.response.body));
      }

      return {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: results,
        contentType: "application/json"
      };
    },

    formatLabel(input: RequestInput): string {
      const detection = detectGraphQLRequest(input, cfg);
      if (!detection.matched || !detection.operations) return `GraphQL: ${input.url || "/"}`;
      if (detection.isBatch) {
        const names = detection.operations
          .slice(0, 3)
          .map((op) => op.operationName || `${op.operationType}(anonymous)`)
          .join(", ");
        const suffix = detection.operations.length > 3 ? ", ..." : "";
        return `GraphQL: batch(${detection.operations.length}) [${names}${suffix}]`;
      }
      const op = detection.operations[0];
      if (op.operationName) {
        return `GraphQL: ${op.operationName}`;
      }
      return `GraphQL: ${op.operationType} (anonymous)`;
    },

    getMetadata(input: RequestInput, matchingCfg?: NormalizedMatchingConfig): ProtocolMetadata {
      const normalized = normalize(input, matchingCfg);
      if (!normalized.operations) return { protocol: "graphql" };
      if (normalized.isBatch) {
        return {
          protocol: "graphql",
          isBatch: true,
          batchSize: normalized.operations.length,
          operations: normalized.operations.map((op) => ({
            operationType: op.operationType,
            operationName: op.operationName
          }))
        };
      }
      const op = normalized.operations[0];
      return {
        protocol: "graphql",
        isBatch: false,
        operationType: op.operationType,
        operationName: op.operationName,
        anonymous: op.anonymous
      };
    },

    explainDiff(
      incomingInput: RequestInput,
      candidateEntry: FixtureEntry,
      matchingCfg?: NormalizedMatchingConfig
    ): string[] {
      const reasons: string[] = [];
      const inc = normalize(incomingInput, matchingCfg);
      const recDetect = detectGraphQLRequest(candidateEntry.request, cfg);
      if (!recDetect.matched) {
        reasons.push(
          `recorded fixture uses protocol "${candidateEntry.protocol || "rest"}" instead of graphql`
        );
        return reasons;
      }

      const rec = normalize(candidateEntry.request, matchingCfg);
      if (inc.url !== rec.url) {
        reasons.push(`different endpoint URL (recorded "${rec.url}" vs received "${inc.url}")`);
      }
      if (inc.isBatch !== rec.isBatch) {
        reasons.push(
          `batch mismatch (recorded ${rec.isBatch ? "batch" : "single"} vs received ${inc.isBatch ? "batch" : "single"})`
        );
        return reasons;
      }

      const incOps = inc.operations ?? [];
      const recOps = rec.operations ?? [];

      if (!inc.isBatch) {
        const incOp = incOps[0];
        const recOp = recOps[0];
        if (incOp.operationType !== recOp.operationType) {
          reasons.push(
            `different operation type (recorded "${recOp.operationType}" vs received "${incOp.operationType}")`
          );
        }
        if (incOp.operationName !== recOp.operationName) {
          reasons.push(
            `different operation name (recorded "${recOp.operationName || "<anonymous>"}" vs received "${incOp.operationName || "<anonymous>"}")`
          );
        }
        if (incOp.anonymous && recOp.anonymous && incOp.canonicalQuery !== recOp.canonicalQuery) {
          reasons.push("different anonymous GraphQL selection query");
        }
        if (JSON.stringify(incOp.variables) !== JSON.stringify(recOp.variables)) {
          reasons.push(
            `same operation "${incOp.operationName || incOp.operationType}", different variables (recorded ${JSON.stringify(recOp.variables)} vs received ${JSON.stringify(incOp.variables)})`
          );
        }
      } else if (incOps.length !== recOps.length) {
        reasons.push(
          `different GraphQL batch size (recorded ${recOps.length} vs received ${incOps.length})`
        );
      } else {
        reasons.push("different GraphQL batch operations or variables");
      }

      if (reasons.length === 0) {
        reasons.push("different matched headers, query body, or scenario/session");
      }
      return reasons;
    }
  };
}
