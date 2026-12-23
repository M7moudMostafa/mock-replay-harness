import {
  DEVTOOLS_CHANNEL,
  DEVTOOLS_PROTOCOL_VERSION,
  MockReplayEngine
} from "../../dist/esm/index.js";
import { startDevToolsStudio } from "../../dist/esm/devtools/index.js";

/**
 * Runnable Standalone DevTools Studio example demonstrating:
 * 1. Starting an authenticated localhost DevTools Studio server
 * 2. Browsing recordings over the v1 DevTools RPC protocol
 * 3. Applying a non-destructive live response override
 * 4. Comparing original vs modified responses
 * 5. Activating a chaos scenario and inspecting Activity Monitor logs
 */
export async function runDevToolsStudioExample(options = {}) {
  const engine = new MockReplayEngine({
    mode: "replay",
    fixtures: [
      {
        signature: "GET::/api/profile::null",
        recordedAt: "2026-01-01T00:00:00.000Z",
        request: { method: "GET", url: "/api/profile", headers: {}, body: null },
        response: {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: { user: "Ada", plan: "free" },
          contentType: "application/json"
        }
      }
    ]
  });

  const studio = await startDevToolsStudio({
    engine,
    port: options.port ?? 0,
    allowPersistentSaves: false
  });

  const rpc = async (action, payload = {}) => {
    const res = await fetch(`${studio.url}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mrh-token": studio.authToken
      },
      body: JSON.stringify({
        channel: DEVTOOLS_CHANNEL,
        protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
        type: "request",
        id: `example-${action}`,
        action,
        payload
      })
    });
    const json = await res.json();
    if (!json.ok) {
      throw new Error(json.error?.message || `Action ${action} failed`);
    }
    return json.data;
  };

  try {
    const list = await rpc("getRecordings");
    const key = list.recordings[0].key;

    await rpc("updateResponseOverride", {
      key,
      status: 200,
      body: { user: "Ada", plan: "enterprise", beta: true }
    });

    const comparison = await rpc("compareResponses", { key });
    const liveMatch = engine.findMatch({ method: "GET", url: "/api/profile" });

    await rpc("setNetworkProfile", { profile: "slow-3g" });
    const activity = await rpc("getActivity");

    return {
      recordingsCount: list.recordings.length,
      overriddenBody: liveMatch.entry.response.body,
      diffSummary: comparison.diff.summary,
      networkProfile: engine.getNetworkProfile().name,
      activityCount: activity.events.length
    };
  } finally {
    await studio.close();
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))) {
  const result = await runDevToolsStudioExample();
  console.log(JSON.stringify(result, null, 2));
}
