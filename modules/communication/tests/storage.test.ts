import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  statSync,
  chmodSync,
  writeFileSync,
  mkdirSync,
  linkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/database.js";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "otter-storage-"));
  const parent = join(dir, "private");
  const path = join(parent, "events.db");
  return {
    dir,
    parent,
    path,
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
it("creates private storage and rejects shared existing files without changing their permissions", () => {
  const f = fixture();
  try {
    openDatabase(f.path, 500).close();
    if (process.platform === "win32") {
      execFileSync("icacls.exe", [f.path, "/grant", "*S-1-1-0:(R)"], {
        windowsHide: true,
      });
    } else {
      expect(statSync(f.path).mode & 0o777).toBe(0o600);
      expect(statSync(f.parent).mode & 0o777).toBe(0o700);
      chmodSync(f.path, 0o644);
    }
    expect(() => openDatabase(f.path, 500).close()).toThrow();
  } finally {
    f.close();
  }
}, 15000);
it("rejects hard links and insecure parent directories", () => {
  const f = fixture();
  try {
    mkdirSync(f.parent, { mode: 0o755 });
    writeFileSync(f.path, "", { mode: 0o600 });
    if (process.platform !== "win32") chmodSync(f.parent, 0o755);
    expect(() => openDatabase(f.path, 500).close()).toThrow();
  } finally {
    f.close();
  }
  const g = fixture();
  try {
    openDatabase(g.path, 500).close();
    linkSync(g.path, join(g.dir, "alias.db"));
    expect(() => openDatabase(g.path, 500).close()).toThrow();
  } finally {
    g.close();
  }
}, 15000);
