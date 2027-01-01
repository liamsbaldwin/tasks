#!/usr/bin/env node
/**
 * Wrap the built page in the document shell and drop it where Wrangler expects it.
 * mockup/asterisk.html is a fragment — bin/serve.mjs adds the same head when it
 * serves it locally, and this does it for the deployed copy, so the two are identical.
 *
 *   npm run bundle
 */
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FAVICON, ICONS } from "../src/favicon.js";

const SRC = fileURLToPath(new URL("../mockup/asterisk.html", import.meta.url));
const DIR = fileURLToPath(new URL("../worker/public/", import.meta.url));

const body = await readFile(SRC, "utf8");
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#FAF8F0">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="robots" content="noindex, nofollow">
<title>Marginalia</title>
${FAVICON}
</head>
<body>${body}</body>
</html>
`;

await mkdir(DIR, { recursive: true });
await writeFile(DIR + "index.html", page);
for (const [name, bytes] of Object.entries(ICONS)) await writeFile(DIR + name, bytes);
// The X4 Pro app (x4/), for the SD card and for XTApp Studio's Import backup: python -I x4/export.py builds it.
await mkdir(DIR + "x4", { recursive: true });
for (const f of ["marginalia-studio.zip", "marginalia.xtapp"]) {
  await copyFile(fileURLToPath(new URL("../x4/dist/" + f, import.meta.url)), DIR + "x4/" + f);
}
console.log(`wrote worker/public/index.html (${(page.length / 1024 / 1024).toFixed(2)}MB)`);
