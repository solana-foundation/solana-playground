// The fork's `public/manifest.json` and `public/og.png` (client-v2-build: "The manifest", "The share image is served").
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

test("each icon the page head links is a file in public/ of the size it declares", async () => {
  const head = await fs.readFile(path.join(PUBLIC, "index.html"), "utf8");
  const links = [
    ...head.matchAll(
      /<link rel="(?:icon|apple-touch-icon)" href="%PUBLIC_URL%\/([^"]+)"/g
    ),
  ].map(([, file]) => file);

  assert.deepEqual(links, [
    "favicon.ico",
    "favicon.svg",
    "favicon-96x96.png",
    "apple-touch-icon.png",
  ]);
  for (const file of links) {
    await fs.access(path.join(PUBLIC, file));
  }

  const png = await fs.readFile(path.join(PUBLIC, "favicon-96x96.png"));
  assert.equal(png.readUInt32BE(16), 96);
  assert.equal(png.readUInt32BE(20), 96);

  // An ICO directory entry gives width then height, one byte each; 0 means 256
  const ico = await fs.readFile(path.join(PUBLIC, "favicon.ico"));
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) =>
    ico.readUInt8(6 + 16 * i)
  );
  assert.ok(sizes.includes(16) && sizes.includes(32), `ico sizes ${sizes}`);

  const svg = await fs.readFile(path.join(PUBLIC, "favicon.svg"), "utf8");
  assert.match(svg, /^<svg [^>]*viewBox=/);
});
