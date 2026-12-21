import fs from "node:fs";
import path from "node:path";
import { isPlainObject } from "./shared.js";
import {
  MockReplayFixtureError,
  type FixtureEntry,
  type FixtureFileSchema,
  type FixtureStoreOptions,
  type RealtimeSessionRecord
} from "./types.js";

let persistSequence = 0;

function matchesEntryIdentity(existing: FixtureEntry, incoming: FixtureEntry): boolean {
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

function matchesRealtimeIdentity(
  existing: RealtimeSessionRecord,
  incoming: RealtimeSessionRecord
): boolean {
  if (incoming.id && existing.id && existing.id === incoming.id) {
    return true;
  }
  if (existing.signature !== incoming.signature) {
    return false;
  }
  if ((existing.sessionId ?? null) !== (incoming.sessionId ?? null)) {
    return false;
  }
  if ((existing.scenario ?? null) !== (incoming.scenario ?? null)) {
    return false;
  }
  return (existing.sequenceIndex ?? 0) === (incoming.sequenceIndex ?? 0);
}

export interface ResolveFixturePathOptions {
  fixtureFile?: string;
  fixturesDir?: string;
}

/**
 * Resolves a fixture file path from either `fixtureFile` or `fixturesDir`.
 */
export function resolveFixtureFilePath(
  options: ResolveFixturePathOptions = {},
  rootDir = process.cwd()
): string {
  if (options.fixtureFile) {
    return path.resolve(rootDir, options.fixtureFile);
  }
  if (options.fixturesDir) {
    return path.resolve(rootDir, options.fixturesDir, "mock-replay-session.json");
  }
  return path.resolve(rootDir, "fixtures/mock-replay-session.json");
}

interface ParsedFixturePayload {
  fixtures: FixtureEntry[];
  realtimeSessions: RealtimeSessionRecord[];
}

function parseFixturePayload(raw: string, filePath: string): ParsedFixturePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = (err as Error).message;
    throw new MockReplayFixtureError(
      `Corrupted JSON in fixture file ${filePath}: ${detail}. Fix the JSON or run "npx mock-replay-harness clear ${filePath}" to reset it.`,
      { filePath, cause: err }
    );
  }

  if (Array.isArray(parsed)) {
    return { fixtures: parsed as FixtureEntry[], realtimeSessions: [] };
  }

  if (isPlainObject(parsed) && Array.isArray(parsed.fixtures)) {
    const realtimeSessions = Array.isArray(parsed.realtimeSessions)
      ? (parsed.realtimeSessions as RealtimeSessionRecord[])
      : [];
    return { fixtures: parsed.fixtures as FixtureEntry[], realtimeSessions };
  }

  throw new MockReplayFixtureError(
    `Invalid fixture file format at ${filePath}: expected an array or { schemaVersion, fixtures, realtimeSessions? }.`,
    { filePath }
  );
}

export interface StoreFindAllOptions {
  sessionId?: string | null;
  scenario?: string | null;
}

export interface StoreSaveOptions {
  append?: boolean;
}

export interface StoreRemoveOptions {
  sequenceIndex?: number;
  sessionId?: string | null;
  scenario?: string | null;
}

export interface StoreRemoveRealtimeOptions {
  id?: string;
  sessionId?: string | null;
}

export class FixtureStore {
  readonly filePath: string;
  readonly fixturesDir: string | null;
  readonly onWarning: ((message: string) => void) | null;
  readonly onCorrupted: "throw" | "warn";

  private _entries: FixtureEntry[] = [];
  private _realtimeSessions: RealtimeSessionRecord[] = [];
  private _externalEntries: FixtureEntry[] = [];
  private _externalRealtimeSessions: RealtimeSessionRecord[] = [];

  constructor(filePath: string, options: FixtureStoreOptions = {}) {
    if (typeof filePath !== "string" || filePath.trim() === "") {
      throw new MockReplayFixtureError("Fixture file path must be a non-empty string.");
    }
    this.filePath = path.resolve(filePath);
    this.fixturesDir = options.fixturesDir ? path.resolve(options.fixturesDir) : null;
    this.onWarning = typeof options.onWarning === "function" ? options.onWarning : null;
    this.onCorrupted = options.onCorrupted ?? "throw";
    this.reload();
  }

  get entries(): FixtureEntry[] {
    if (this._externalEntries.length === 0) {
      return this._entries;
    }
    return [...this._externalEntries, ...this._entries];
  }

  get realtimeSessions(): RealtimeSessionRecord[] {
    if (this._externalRealtimeSessions.length === 0) {
      return this._realtimeSessions;
    }
    return [...this._externalRealtimeSessions, ...this._realtimeSessions];
  }

  private _loadSingleFile(targetPath: string): ParsedFixturePayload {
    if (!fs.existsSync(targetPath)) {
      return { fixtures: [], realtimeSessions: [] };
    }
    const raw = fs.readFileSync(targetPath, "utf-8").trim();
    if (!raw) {
      return { fixtures: [], realtimeSessions: [] };
    }
    return parseFixturePayload(raw, targetPath);
  }

  loadFromDisk(): FixtureEntry[] {
    let primary: ParsedFixturePayload = { fixtures: [], realtimeSessions: [] };
    try {
      primary = this._loadSingleFile(this.filePath);
    } catch (err) {
      if (this.onCorrupted === "warn") {
        this.onWarning?.((err as Error).message);
        primary = { fixtures: [], realtimeSessions: [] };
      } else {
        throw err;
      }
    }

    const extraFixtures: FixtureEntry[] = [];
    const extraRealtime: RealtimeSessionRecord[] = [];

    if (this.fixturesDir && fs.existsSync(this.fixturesDir)) {
      let dirEntries: fs.Dirent[] = [];
      try {
        dirEntries = fs
          .readdirSync(this.fixturesDir, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        dirEntries = [];
      }

      for (const item of dirEntries) {
        if (!item.isFile() || !item.name.endsWith(".json")) continue;
        const candidatePath = path.resolve(this.fixturesDir, item.name);
        if (candidatePath === this.filePath) continue;
        try {
          const loaded = this._loadSingleFile(candidatePath);
          extraFixtures.push(...loaded.fixtures);
          extraRealtime.push(...loaded.realtimeSessions);
        } catch (err) {
          this.onWarning?.(
            `Skipped corrupted or incompatible fixture file "${candidatePath}": ${(err as Error).message}`
          );
        }
      }
    }

    this._entries = primary.fixtures;
    this._realtimeSessions = primary.realtimeSessions;
    this._externalEntries = extraFixtures;
    this._externalRealtimeSessions = extraRealtime;

    return this.entries;
  }

  reload(): FixtureEntry[] {
    return this.loadFromDisk();
  }

  find(signature: string): FixtureEntry | null {
    return this.entries.find((item) => item.signature === signature) ?? null;
  }

  findAll(signature: string, options: StoreFindAllOptions = {}): FixtureEntry[] {
    const matches = this.entries.filter((item) => {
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

  count(): number {
    return this.entries.length;
  }

  countRealtime(): number {
    return this.realtimeSessions.length;
  }

  save(entry: FixtureEntry, options: StoreSaveOptions = {}): void {
    if (options.append) {
      const existingMatches = this.findAll(entry.signature, {
        sessionId: entry.sessionId ?? null,
        scenario: entry.scenario ?? null
      });
      const nextIndex =
        typeof entry.sequenceIndex === "number" ? entry.sequenceIndex : existingMatches.length;
      const entryToSave: FixtureEntry = { ...entry, sequenceIndex: nextIndex };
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

  saveRealtimeSession(session: RealtimeSessionRecord): void {
    if (!isPlainObject(session) || typeof session.signature !== "string") {
      throw new MockReplayFixtureError("Invalid real-time session: missing signature.");
    }
    const existingIndex = this._realtimeSessions.findIndex((item) =>
      matchesRealtimeIdentity(item, session)
    );
    if (existingIndex >= 0) {
      this._realtimeSessions[existingIndex] = session;
    } else {
      this._realtimeSessions.push(session);
    }
    this.persist();
  }

  remove(signature: string, options: StoreRemoveOptions = {}): boolean {
    const before = this._entries.length;
    this._entries = this._entries.filter((item) => {
      if (item.signature !== signature) return true;
      if (options.sequenceIndex !== undefined && item.sequenceIndex !== options.sequenceIndex) {
        return true;
      }
      if (options.sessionId !== undefined && (item.sessionId ?? null) !== options.sessionId) {
        return true;
      }
      if (options.scenario !== undefined && (item.scenario ?? null) !== options.scenario) {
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

  removeRealtimeSession(signature: string, options: StoreRemoveRealtimeOptions = {}): boolean {
    const before = this._realtimeSessions.length;
    this._realtimeSessions = this._realtimeSessions.filter((item) => {
      if (item.signature !== signature) return true;
      if (options.id !== undefined && item.id !== options.id) return true;
      if (options.sessionId !== undefined && (item.sessionId ?? null) !== options.sessionId) {
        return true;
      }
      return false;
    });

    if (this._realtimeSessions.length === before) {
      return false;
    }

    this.persist();
    return true;
  }

  clear(): void {
    this._entries = [];
    this._realtimeSessions = [];
    this.persist();
  }

  toSchema(): FixtureFileSchema {
    const schema: FixtureFileSchema = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      fixtures: this.entries
    };
    if (this.realtimeSessions.length > 0) {
      schema.realtimeSessions = this.realtimeSessions;
    }
    return schema;
  }

  private _toPrimarySchema(): FixtureFileSchema {
    const schema: FixtureFileSchema = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      fixtures: this._entries
    };
    if (this._realtimeSessions.length > 0) {
      schema.realtimeSessions = this._realtimeSessions;
    }
    return schema;
  }

  persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const payload = JSON.stringify(this._toPrimarySchema(), null, 2) + "\n";
    persistSequence += 1;
    const rand = Math.random().toString(36).slice(2, 8);
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.${persistSequence}.${rand}.tmp`;

    try {
      fs.writeFileSync(tempPath, payload, "utf-8");
      fs.renameSync(tempPath, this.filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // Ignore cleanup errors
      }
      throw err;
    }
  }
}
