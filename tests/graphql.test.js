import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayEngine,
  MockReplayMissError,
  buildRequestSignature,
  createRequestMatcher
} from "../src/core/index.js";
import {
  canonicalizeGraphQLQuery,
  detectGraphQLRequest,
  parseGraphQLDocument
} from "../src/core/protocols/graphql.js";
import { installFetchHarness } from "../src/browser/index.js";

const originalGlobalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalGlobalFetch;
  vi.restoreAllMocks();
});

describe("GraphQL Protocol Support (v3.0.0)", () => {
  it("parses and canonicalizes GraphQL documents while ignoring formatting, comments, and commas", () => {
    const formatted = `
      # Fetch movies with variables
      query GetMovies($limit: Int, $genre: String = "sci-fi # keep inside string") {
        movies(limit: $limit, genre: $genre) {
          id,
          title,
          ...MovieFields
          ... on FeaturedMovie {
            badge
          }
        }
      }

      fragment MovieFields on Movie {
        year
        rating
      }
    `;

    const minified =
      'query GetMovies($limit:Int $genre:String="sci-fi # keep inside string"){movies(limit:$limit genre:$genre){id title ...MovieFields ... on FeaturedMovie{badge}}}fragment MovieFields on Movie{year rating}';

    const docA = parseGraphQLDocument(formatted);
    const docB = parseGraphQLDocument(minified);

    expect(docA.valid).toBe(true);
    expect(docB.valid).toBe(true);
    expect(docA.operations).toEqual([{ type: "query", name: "GetMovies" }]);
    expect(docA.canonical).toBe(docB.canonical);
    expect(canonicalizeGraphQLQuery(formatted)).toBe(canonicalizeGraphQLQuery(minified));
  });

  it("handles block strings, shorthand anonymous queries, and rejects non-GraphQL or malformed inputs", () => {
    const blockDoc = parseGraphQLDocument(`
      mutation SaveDoc {
        save(content: """hello
        world""") {
          id
        }
      }
    `);
    expect(blockDoc.valid).toBe(true);
    expect(blockDoc.operations).toEqual([{ type: "mutation", name: "SaveDoc" }]);

    const shorthand = parseGraphQLDocument("{ viewer { id name } }");
    expect(shorthand.valid).toBe(true);
    expect(shorthand.operations).toEqual([{ type: "query", name: null }]);

    // Plain REST search body `{ query: "books" }` must NEVER be detected as GraphQL
    expect(
      detectGraphQLRequest({
        method: "POST",
        url: "/api/search",
        body: { query: "books", page: 1 }
      }).matched
    ).toBe(false);

    // Malformed GraphQL inputs
    expect(parseGraphQLDocument("").valid).toBe(false);
    expect(parseGraphQLDocument("query GetBroken { movies { id").valid).toBe(false);
    expect(parseGraphQLDocument('query BrokenStr { a(x: "unterminated\n") }').valid).toBe(false);
    expect(parseGraphQLDocument('query BrokenBlock { a(x: """unterminated) }').valid).toBe(false);
  });

  it("matches GraphQL queries & mutations by operationType, operationName, and normalized variables", () => {
    const sig1 = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "query GetMovies($genre: String, $limit: Int) { movies(genre: $genre, limit: $limit) { id title } }",
        operationName: "GetMovies",
        variables: { limit: 10, genre: "sci-fi" }
      }
    });

    // Different formatting, comments, variable key order, omitted explicit operationName
    const sig2 = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: `# list movies\nquery GetMovies($genre: String, $limit: Int) {\n  movies(genre: $genre, limit: $limit) {\n    id,\n    title\n  }\n}`,
        variables: { genre: "sci-fi", limit: 10 }
      }
    });

    expect(sig1).toBe(sig2);

    // Different variables must NOT match
    const sigDiffVars = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "query GetMovies($genre: String, $limit: Int) { movies(genre: $genre, limit: $limit) { id title } }",
        variables: { genre: "drama", limit: 10 }
      }
    });
    expect(sig1).not.toBe(sigDiffVars);

    // Same operation name but mutation vs query must NOT match
    const sigMutation = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "mutation GetMovies($genre: String, $limit: Int) { movies(genre: $genre, limit: $limit) { id } }",
        variables: { genre: "sci-fi", limit: 10 }
      }
    });
    expect(sig1).not.toBe(sigMutation);

    // Missing variables, null variables, and empty `{}` variables match identically
    const sigNoVars = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "query Health { ok }" }
    });
    const sigEmptyVars = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "query Health { ok }", variables: {} }
    });
    const sigNullVars = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "query Health { ok }", variables: null }
    });
    expect(sigNoVars).toBe(sigEmptyVars);
    expect(sigNoVars).toBe(sigNullVars);
  });

  it("handles anonymous operations and multi-operation documents accurately", () => {
    // Two identically structured anonymous queries with different whitespace match
    const anon1 = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "{ movies { id title } }" }
    });
    const anon2 = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "{\n  # movies list\n  movies {\n    id,\n    title\n  }\n}" }
    });
    expect(anon1).toBe(anon2);

    // Two DIFFERENT anonymous queries do NOT collide
    const anonOther = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: "{ users { id email } }" }
    });
    expect(anon1).not.toBe(anonOther);

    // Multi-operation document selects the operation matching `operationName`
    const multiDoc = `
      query GetUser { user { id } }
      mutation DeleteUser { deleteUser { ok } }
    `;
    const multiQuerySig = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: multiDoc, operationName: "GetUser" }
    });
    const multiMutationSig = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: { query: multiDoc, operationName: "DeleteUser" }
    });
    expect(multiQuerySig).not.toBe(multiMutationSig);
    expect(multiQuerySig).toContain("query::GetUser");
    expect(multiMutationSig).toContain("mutation::DeleteUser");
  });

  it("supports GraphQL GET requests, application/graphql bodies, and persisted queries (APQ)", () => {
    const getSig1 = buildRequestSignature({
      method: "GET",
      url: `/graphql?query=${encodeURIComponent("query GetMovies($limit: Int) { movies(limit: $limit) { id } }")}&variables=${encodeURIComponent('{"limit":5}')}`
    });
    const getSig2 = buildRequestSignature({
      method: "GET",
      url: `/graphql?query=${encodeURIComponent("query GetMovies($limit:Int){\n  movies(limit:$limit){id}\n}")}&operationName=GetMovies&variables=${encodeURIComponent('{"limit":5}')}`
    });
    expect(getSig1).toBe(getSig2);

    const rawGqlSig = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      headers: { "Content-Type": "application/graphql" },
      body: "query Ping { ping }"
    });
    const jsonGqlSig = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      headers: { "Content-Type": "application/json" },
      body: { query: "query Ping { ping }" }
    });
    expect(rawGqlSig).toBe(jsonGqlSig);

    // Apollo Persisted Query without query text
    const apqSig = buildRequestSignature({
      method: "POST",
      url: "/graphql",
      body: {
        operationName: "GetFeed",
        variables: { page: 1 },
        extensions: { persistedQuery: { version: 1, sha256Hash: "abc123def456" } }
      }
    });
    expect(apqSig).toContain("GRAPHQL::POST::/graphql::query::GetFeed");
  });

  it("records and replays GraphQL queries, mutations, partial errors, and batches via Fetch", async () => {
    const recorded = [];
    const liveBackend = vi.fn(async (_input, init) => {
      const payload = JSON.parse(init.body);

      if (Array.isArray(payload)) {
        return new Response(
          JSON.stringify([
            { data: { movies: [{ id: "1", title: "Arrival" }] } },
            { data: { viewer: { id: "u1", name: "Ada" } } }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (payload.operationName === "GetMovies" || payload.query.includes("GetMovies")) {
        return new Response(
          JSON.stringify({
            data: { movies: [{ id: "1", title: "Interstellar" }] },
            extensions: { tracing: { duration: 12 } }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (payload.query.includes("UpdateProfile")) {
        return new Response(
          JSON.stringify({
            data: { updateProfile: null },
            errors: [
              {
                message: "Validation failed",
                path: ["updateProfile"],
                extensions: { code: "BAD_USER_INPUT" }
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(JSON.stringify({ errors: [{ message: "Unknown op" }] }), { status: 400 });
    });

    globalThis.fetch = liveBackend;

    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (entry) => recorded.push(entry)
    });

    try {
      const moviesRes = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operationName: "GetMovies",
            query: "query GetMovies($limit: Int) { movies(limit: $limit) { id title } }",
            variables: { limit: 10 }
          })
        })
      ).json();
      expect(moviesRes.data.movies[0].title).toBe("Interstellar");

      const mutationRes = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: "mutation UpdateProfile($name: String!) { updateProfile(name: $name) { id } }",
            variables: { name: "" }
          })
        })
      ).json();
      expect(mutationRes.errors[0].extensions.code).toBe("BAD_USER_INPUT");

      const batchRes = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([
            { query: "query BatchMovies { movies { id title } }" },
            { query: "query BatchViewer { viewer { id name } }" }
          ])
        })
      ).json();
      expect(batchRes).toHaveLength(2);
    } finally {
      uninstallRecord();
    }

    expect(liveBackend).toHaveBeenCalledTimes(3);
    expect(recorded).toHaveLength(3);
    expect(recorded[0].protocol).toBe("graphql");
    expect(recorded[0].protocolMeta.operationName).toBe("GetMovies");

    // Go offline and replay with differently formatted queries
    const offlineSpy = vi.fn(() => {
      throw new Error("Offline — must never call live GraphQL server!");
    });
    globalThis.fetch = offlineSpy;

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      fixtures: recorded
    });

    try {
      const repMovies = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: `# reformatted\nquery GetMovies($limit: Int) {\n  movies(limit: $limit) {\n    id,\n    title\n  }\n}`,
            variables: { limit: 10 }
          })
        })
      ).json();
      expect(repMovies).toEqual({
        data: { movies: [{ id: "1", title: "Interstellar" }] },
        extensions: { tracing: { duration: 12 } }
      });

      const repMutation = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: "mutation UpdateProfile($name:String!){updateProfile(name:$name){id}}",
            variables: { name: "" }
          })
        })
      ).json();
      expect(repMutation.data).toEqual({ updateProfile: null });
      expect(repMutation.errors[0].message).toBe("Validation failed");

      const repBatch = await (
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([
            { query: "query BatchMovies {\n movies { id, title }\n}" },
            { query: "query BatchViewer {\n viewer { id, name }\n}" }
          ])
        })
      ).json();
      expect(repBatch).toEqual([
        { data: { movies: [{ id: "1", title: "Arrival" }] } },
        { data: { viewer: { id: "u1", name: "Ada" } } }
      ]);

      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstallReplay();
    }
  });

  it("supports resolving GraphQL batch requests from individually recorded operations", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    await engine.record(
      {
        method: "POST",
        url: "/graphql",
        body: { query: "query GetA { a }", variables: {} }
      },
      { status: 200, headers: {}, body: { data: { a: 1 } } }
    );
    await engine.record(
      {
        method: "POST",
        url: "/graphql",
        body: { query: "query GetB($id: ID!) { b(id: $id) }", variables: { id: "2" } }
      },
      { status: 200, headers: {}, body: { data: { b: "two" } } }
    );

    engine.setMode("replay");

    const batchMatch = engine.findMatch({
      method: "POST",
      url: "/graphql",
      body: [
        { query: "query GetA { a }" },
        { query: "query GetB($id: ID!) { b(id: $id) }", variables: { id: "2" } }
      ]
    });

    expect(batchMatch.entry).not.toBeNull();
    expect(batchMatch.entry.response.body).toEqual([{ data: { a: 1 } }, { data: { b: "two" } }]);
  });

  it("supports matchQuery: 'always', variable normalization rules, and disabling GraphQL protocol", () => {
    const strictMatcher = createRequestMatcher({
      protocols: { graphql: { matchQuery: "always" } },
      matching: { ignoreUuids: true }
    });

    const sigFieldsA = strictMatcher.computeSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "query GetUser($traceId: String) { user { id name } }",
        variables: { traceId: "550e8400-e29b-41d4-a716-446655440000" }
      }
    });
    const sigFieldsASameUuidIgnored = strictMatcher.computeSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "query GetUser($traceId: String) { user { id, name } }",
        variables: { traceId: "f47ac10b-58cc-4372-a567-0e02b2c3d479" }
      }
    });
    const sigFieldsB = strictMatcher.computeSignature({
      method: "POST",
      url: "/graphql",
      body: {
        query: "query GetUser($traceId: String) { user { id name email } }",
        variables: { traceId: "f47ac10b-58cc-4372-a567-0e02b2c3d479" }
      }
    });

    expect(sigFieldsA).toBe(sigFieldsASameUuidIgnored);
    expect(sigFieldsA).not.toBe(sigFieldsB);

    // Disabled GraphQL falls back to REST
    const restOnly = createRequestMatcher({ protocols: { graphql: false } });
    expect(
      restOnly.detectProtocol({
        method: "POST",
        url: "/graphql",
        body: { query: "query GetMovies { movies { id } }" }
      }).protocol
    ).toBe("rest");
  });

  it("provides clear GraphQL miss diagnostics when variables differ", async () => {
    const engine = new MockReplayEngine({ mode: "record" });
    await engine.record(
      {
        method: "POST",
        url: "http://localhost:4000/graphql",
        body: {
          query: "query GetMovies($genre: String) { movies(genre: $genre) { id } }",
          variables: { genre: "sci-fi" }
        }
      },
      { status: 200, headers: {}, body: { data: { movies: [] } } }
    );
    engine.setMode("replay");

    globalThis.fetch = vi.fn(() => {
      throw new Error("Offline");
    });
    const uninstall = installFetchHarness(engine);

    try {
      let err = null;
      try {
        await fetch("http://localhost:4000/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: "query GetMovies($genre: String) { movies(genre: $genre) { id } }",
            variables: { genre: "comedy" }
          })
        });
      } catch (e) {
        err = e;
      }

      expect(err).toBeInstanceOf(MockReplayMissError);
      expect(err.protocol).toBe("graphql");
      expect(err.message).toContain("GetMovies");
      expect(err.message).toContain("different variables");
    } finally {
      uninstall();
    }
  });
});
