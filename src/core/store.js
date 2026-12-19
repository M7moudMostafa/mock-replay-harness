import fs from "node:fs";
import path from "node:path";

function matchesEntryIdentity(existing, incoming) {
  if (existing.signature !== incoming.signature) {
    return false;
  }

  const existingSession = existing.sessionId ?? null;
  const incomingSession = incoming.sessionId ?? null;
  if (existingSession !== incomingSession) {
    return false;
  }

  const existingScenario = existing.scenario ?? null;
  const incomingScenario = incoming.scenario ?? null;
  if (existingScenario !== incomingScenario) {
    return false;
  }

  // v1 compatibility: entries without sequenceIndex upsert by signature (+ sessionId + scenario)
  if (typeof incoming.sequenceIndex !== "number") {
    return typeof existing.sequenceIndex !== "number";
  }

  return existing.sequenceIndex === incoming.sequenceIndex;
}

export class FixtureStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this._entries = this.loadFromDisk();
  }

  get entries() {
    return this._entries;
  }

  loadFromDisk() {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const raw = fs.readFileSync(this.filePath, "utf-8").trim();
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.fixtures)) {
      return parsed.fixtures;
    }

    throw new Error(
      `[Mock & Replay Harness] Invalid fixture file format at ${this.filePath}: expected an array or { schemaVersion, fixtures }.`
    );
  }

  reload() {
    this._entries = this.loadFromDisk();
    return this._entries;
  }

  find(signature) {
    return this._entries.find((item) => item.signature === signature) ?? null;
  }

  findAll(signature, options = {}) {
    const matches = this._entries.filter((item) => {
      if (item.signature !== signature) return false;
      if (options.sessionId !== undefined && (item.sessionId ?? null) !== options.sessionId) {
        return false;
      }
      if (options.scenario !== undefined && (item.scenario ?? null) !== options.scenario) {
        return false;
      }
      return true;
    });

    return matches.sort((a, b) => {
      const seqA = typeof a.sequenceIndex === "number" ? a.sequenceIndex : 0;
      const seqB = typeof b.sequenceIndex === "number" ? b.sequenceIndex : 0;
      if (seqA !== seqB) return seqA - seqB;
      const orderA = typeof a.order === "number" ? a.order : 0;
      const orderB = typeof b.order === "number" ? b.order : 0;
      return orderA - orderB;
    });
  }

  count() {
    return this._entries.length;
  }

  save(entry, options = {}) {
    if (options.append) {
      const existingMatches = this.findAll(entry.signature, {
        sessionId: entry.sessionId ?? null,
        scenario: entry.scenario ?? null
      });
      const nextIndex =
        typeof entry.sequenceIndex === "number" ? entry.sequenceIndex : existingMatches.length;
      const entryToSave = { ...entry, sequenceIndex: nextIndex };
      this._entries.push(entryToSave);
      this.persist();
      return;
    }

    // If recording a real response over a previously seeded fixture for the same identity,
    // replace the seeded fixture cleanly when sequenceIndex matches (or is 0).
    if (!entry.seeded) {
      const seededIdx = this._entries.findIndex(
        (item) =>
          item.seeded === true &&
          item.signature === entry.signature &&
          (item.sessionId ?? null) === (entry.sessionId ?? null) &&
          (item.scenario ?? null) === (entry.scenario ?? null) &&
          (item.sequenceIndex ?? 0) === (entry.sequenceIndex ?? 0)
      );
      if (seededIdx >= 0) {
        this._entries[seededIdx] = entry;
        this.persist();
        return;
      }
    }

    const existingIndex = this._entries.findIndex((item) => matchesEntryIdentity(item, entry));
    if (existingIndex >= 0) {
      this._entries[existingIndex] = entry;
    } else {
      this._entries.push(entry);
    }

    this.persist();
  }

  remove(signature, options = {}) {
    const before = this._entries.length;
    this._entries = this._entries.filter((item) => {
      if (item.signature !== signature) return true;
      if (options.sequenceIndex !== undefined && item.sequenceIndex !== options.sequenceIndex) {
        return true;
      }
      if (options.sessionId !== undefined && (item.sessionId ?? null) !== options.sessionId) {
        return true;
      }
      return false;
    });

    if (this._entries.length === before) {
      return false;
    }

    this.persist();
    return true;
  }

  clear() {
    this._entries = [];
    this.persist();
  }

  toSchema() {
    return {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      fixtures: this._entries
    };
  }

  persist() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const payload = JSON.stringify(this.toSchema(), null, 2) + "\n";
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;

    fs.writeFileSync(tempPath, payload, "utf-8");
    fs.renameSync(tempPath, this.filePath);
  }
}
