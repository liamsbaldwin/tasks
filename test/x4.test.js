/**
 * The X4 Pro app (x4/): what ships is what the sources say.
 *
 * The Lua itself is run and checked off the device by x4/preview.py (Lua 5.5 via lupa), which
 * x4/export.py runs before it writes the zip; these tests make sure nobody changed a source
 * without running it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { bundle, OUTPUTS } from "../x4/bundle.mjs";

const X4 = fileURLToPath(new URL("../x4/", import.meta.url));
const sha = p => createHash("sha256").update(readFileSync(X4 + p)).digest("hex");

test("index.lua and lockscreen.lua are bundled from the current sources", () => {
  for (const [out, entry] of Object.entries(OUTPUTS)) {
    assert.equal(readFileSync(X4 + "progress/" + out, "utf8"), bundle(entry),
      `x4/progress/${out} is stale: run python -I x4/export.py`);
  }
});

test("the SD card package and the Studio zip were built from the current sources", () => {
  assert.ok(existsSync(X4 + "dist/marginalia-studio.zip"));
  assert.equal(readFileSync(X4 + "dist/marginalia.xtapp").subarray(0, 4).toString(), "XTAP");
  const built = JSON.parse(readFileSync(X4 + "dist/marginalia.sources", "utf8"));
  for (const [name, hash] of Object.entries(built)) {
    assert.equal(sha("progress/" + name), hash, `x4/progress/${name} changed since the zip was built: run python -I x4/export.py`);
  }
});

test("the app asks the open counts endpoint, in the zone of the latest edit", () => {
  const grid = readFileSync(X4 + "progress/src/grid.lua", "utf8");
  assert.match(grid, /P\.URL = P\.SITE \.\. '\/api\/progress\?tz=auto'/);
  const manifest = JSON.parse(readFileSync(X4 + "progress/manifest.json", "utf8"));
  assert.match(manifest.app_id, /^[a-z]+$/);              // the installer takes letters only
  assert.deepEqual(manifest.permissions, ["net"]);
});
