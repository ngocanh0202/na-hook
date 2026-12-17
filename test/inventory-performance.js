"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { scanInventory, queryInventory, DEFAULT_MAX_BYTES } = require("../src/core/inventory");

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "na-hook-inventory-workers-"));
  const readdir = fs.readdir;
  let active = 0;
  let peak = 0;
  try {
    await Promise.all(Array.from({ length: 16 }, async (_, index) => {
      const dir = path.join(root, String(index));
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, "text.json"), "{}");
    }));
    fs.readdir = async (...args) => {
      peak = Math.max(peak, ++active);
      try {
        await new Promise(resolve => setTimeout(resolve, 5));
        return await readdir(...args);
      } finally {
        active--;
      }
    };
    assert.equal((await scanInventory(root, { concurrency: 8 })).files.length, 16);
    assert.ok(peak > 1 && peak <= 8, "expected concurrent, bounded readdir calls, observed " + peak);
    assert.equal((await scanInventory(root, { concurrency: 0.5 })).files.length, 16);
  } finally {
    fs.readdir = readdir;
    await fs.rm(root, { recursive: true, force: true });
  }

  const files = Array.from({ length: 2000 }, (_, index) => ({
    path: "ệ".repeat(135) + "/" + index + ".json", size_bytes: index, kind: "config",
  }));
  const sort = Array.prototype.sort;
  let fullSorts = 0;
  let offset = 0;
  const seen = [];
  try {
    Array.prototype.sort = function (...args) {
      if (this.length === files.length) fullSorts++;
      return sort.apply(this, args);
    };
    while (offset < files.length) {
      const before = fullSorts;
      const page = queryInventory({ files }, { offset, limit: 500 });
      assert.ok(fullSorts - before <= 2, "preview work should be reused within each query");
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= DEFAULT_MAX_BYTES);
      assert.ok(page.next_offset > offset);
      seen.push(...page.files.map(file => file.path));
      offset = page.next_offset;
    }
  } finally {
    Array.prototype.sort = sort;
  }
  assert.deepEqual(seen, files.map(file => file.path).reverse());
  console.log("Inventory worker concurrency and bounded Unicode pagination passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
