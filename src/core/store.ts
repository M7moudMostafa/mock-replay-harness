import fs from "node:fs";
import path from "node:path";
import type { FixtureEntry, FixtureFileSchema } from "./types.js";

export class FixtureStore {
  public readonly filePath: string;
  private _entries: FixtureEntry[];

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this._entries = this.loadFromDisk();
  }

  get entries(): FixtureEntry[] {
    return this._entries;
  }

  private loadFromDisk(): FixtureEntry[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const raw = fs.readFileSync(this.filePath, "utf-8").trim();
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as FixtureEntry[] | FixtureFileSchema;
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

  reload(): FixtureEntry[] {
    this._entries = this.loadFromDisk();
    return this._entries;
  }

  find(signature: string): FixtureEntry | null {
    return this._entries.find((item) => item.signature === signature) ?? null;
  }

  count(): number {
    return this._entries.length;
  }

  save(entry: FixtureEntry): void {
    const existingIndex = this._entries.findIndex((item) => item.signature === entry.signature);
    if (existingIndex >= 0) {
      this._entries[existingIndex] = entry;
    } else {
      this._entries.push(entry);
    }

    this.persist();
  }

  remove(signature: string): boolean {
    const index = this._entries.findIndex((item) => item.signature === signature);
    if (index < 0) return false;

    this._entries.splice(index, 1);
    this.persist();
    return true;
  }

  clear(): void {
    this._entries = [];
    this.persist();
  }

  toSchema(): FixtureFileSchema {
    return {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      fixtures: this._entries
    };
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const payload = JSON.stringify(this.toSchema(), null, 2) + "\n";
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;

    fs.writeFileSync(tempPath, payload, "utf-8");
    fs.renameSync(tempPath, this.filePath);
  }
}
