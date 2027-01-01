#!/usr/bin/env node
/**
 * The Worker's X4 Pro picture for a saved /api/progress answer, without a Worker:
 *
 *   node x4/render.mjs progress.json out.png [screen|1x1|2x1|2x2]
 *
 * x4/preview.py uses it to feed the app the real picture.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { progressPng } from "../worker/src/x4-image.js";

const [src, out, view = "screen"] = process.argv.slice(2);
writeFileSync(out, await progressPng(JSON.parse(readFileSync(src, "utf8")), view));
