import fs from "node:fs";
import path from "node:path";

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

  count() {
    return this._entries.length;
  }

  save(entry) {
    const existingIndex = this._entries.findIndex((item) => item.signature === entry.signature);
    if (existingIndex >= 0) {
      this._entries[existingIndex] = entry;
    } else {
      this._entries.push(entry);
    }

    this.persist();
  }

  remove(signature) {
    const index = this._entries.findIndex((item) => item.signature === signature);
    if (index < 0) return false;

    this._entries.splice(index, 1);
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
