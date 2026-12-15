import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migratePackCommand } from "../src/migration-archive.js";

test("migration packs a real workspace and config, excludes caches and protects the archive", () => {
  const root = mkdtempSync(join(tmpdir(), "vectra-migration-test-"));
  try {
    const home = join(root, "old home");
    const archive = join(root, "user's private archive.tgz");
    mkdirSync(join(home, "workspace", "node_modules"), { recursive: true });
    mkdirSync(join(home, ".superagent"), { recursive: true });
    writeFileSync(join(home, "workspace", "important.txt"), "preserve me");
    writeFileSync(join(home, "workspace", "node_modules", "skip.txt"), "don't preserve me");
    writeFileSync(join(home, ".superagent", "settings.test"), "fixture");
    const size = Number(execFileSync("sh", ["-c", migratePackCommand(archive, home)], { encoding: "utf8" }).trim());
    assert.ok(size > 0);
    assert.equal(size, statSync(archive).size);
    assert.equal(statSync(archive).mode & 0o077, 0);
    const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
    assert.match(contents, /workspace\/important\.txt/);
    assert.match(contents, /\.superagent\/settings\.test/);
    assert.doesNotMatch(contents, /node_modules/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
