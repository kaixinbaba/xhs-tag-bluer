#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const outDir = path.join(ROOT, "dist");
fs.mkdirSync(outDir, { recursive: true });

const outZip = path.join(outDir, `xhs-tag-bluer-v${pkg.version}.zip`);
if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

execFileSync(
  "zip",
  [
    "-r",
    outZip,
    "manifest.json",
    "LICENSE",
    "README.md",
    "lib",
    "content",
    "popup",
    "icons",
    "-x",
    "*.DS_Store",
  ],
  { cwd: ROOT, stdio: "inherit" }
);

console.log(`Packed extension archive: ${outZip}`);
