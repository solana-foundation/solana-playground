// The fork's `public/manifest.json`, `public/og.png` (client-v2-build: "The manifest", "The share image is served"), and the icons `public/index.html` links.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PUBLIC = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public"
);
const manifest = JSON.parse(
  await fs.readFile(path.join(PUBLIC, "manifest.json"), "utf8")
);

test("the manifest lists the brand icons, each a file in public/", async () => {
  assert.deepEqual(
    manifest.icons.map(({ src, sizes, purpose }) => [src, sizes, purpose]),
    [
      ["icon-192.png", "192x192", "any"],
      ["icon-512.png", "512x512", "any"],
      ["icon-maskable-512.png", "512x512", "maskable"],
    ]
  );
  for (const { src } of manifest.icons) {
    await fs.access(path.join(PUBLIC, src));
  }
});

test("the manifest's colours are the product background", () => {
  assert.equal(manifest.theme_color, "#101011");
  assert.equal(manifest.background_color, "#101011");
});

test("the manifest carries the names Cat McGee approved, and no SolPg", () => {
  assert.equal(manifest.name, "Solana Playground");
  assert.equal(manifest.short_name, "Playground");
});

test("the share image is a 1200x630 PNG in public/", async () => {
  const png = await fs.readFile(path.join(PUBLIC, "og.png"));

  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  // Unfurlers skip large images (X caps them at 5 MB); stay well under
  assert.ok(png.length < 1_000_000, `${png.length} bytes`);
});

const head = await fs.readFile(path.join(PUBLIC, "index.html"), "utf8");
const attributeFor = (name) => (tag) =>
  tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const iconLinks = [...head.matchAll(/<link\b[^>]*>/g)]
  .map(([tag]) => ({
    rel: attributeFor("rel")(tag),
    file: attributeFor("href")(tag)?.replace("%PUBLIC_URL%/", ""),
    sizes: attributeFor("sizes")(tag),
  }))
  .filter(({ rel }) => rel === "icon" || rel === "apple-touch-icon");
const sizesOf = (file) => iconLinks.find((link) => link.file === file)?.sizes;

test("the page head links the favicon set and the home-screen icon, each a file in public/", async () => {
  assert.deepEqual(
    iconLinks.map(({ file }) => file),
    ["favicon.ico", "favicon.svg", "favicon-96x96.png", "apple-touch-icon.png"]
  );
  for (const { file } of iconLinks) {
    await fs.access(path.join(PUBLIC, file));
  }
});

test("favicon-96x96.png is a PNG of the size its link declares", async () => {
  const png = await fs.readFile(path.join(PUBLIC, "favicon-96x96.png"));

  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  assert.equal(sizesOf("favicon-96x96.png"), "96x96");
  assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, "96x96");
});

test("favicon.ico holds the 16 and 32 px images and the size its link declares", async () => {
  const ico = await fs.readFile(path.join(PUBLIC, "favicon.ico"));
  // An ICO directory entry gives width then height, one byte each, after a six-byte header
  const sizes = Array.from(
    { length: ico.readUInt16LE(4) },
    (_, i) => `${ico.readUInt8(6 + 16 * i)}x${ico.readUInt8(7 + 16 * i)}`
  );

  assert.equal(ico.readUInt16LE(2), 1, "an ICO file has type 1");
  assert.ok(sizes.includes("16x16"), `ico sizes ${sizes}`);
  assert.ok(sizes.includes("32x32"), `ico sizes ${sizes}`);
  assert.ok(sizes.includes(sizesOf("favicon.ico") ?? ""), `ico sizes ${sizes}`);
});

test("favicon.svg is an SVG whose root carries a viewBox", async () => {
  const svg = await fs.readFile(path.join(PUBLIC, "favicon.svg"), "utf8");

  assert.match(svg, /<svg\b[^>]*\bviewBox="/);
});
