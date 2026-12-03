import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesImageSignature as m } from "./sig-copy.mts";
const u = (...x: number[]) => new Uint8Array([...x, ...new Array(16).fill(0)].slice(0, 16));
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
test("jpeg", () => { assert.ok(m("image/jpeg", u(0xff, 0xd8, 0xff, 0xe0))); assert.ok(!m("image/jpeg", u(0x89, 0x50))); });
test("png", () => { assert.ok(m("image/png", u(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))); assert.ok(!m("image/png", u(0xff, 0xd8, 0xff))); });
test("gif 87a/89a", () => { assert.ok(m("image/gif", u(...ascii("GIF89a")))); assert.ok(m("image/gif", u(...ascii("GIF87a")))); assert.ok(!m("image/gif", u(...ascii("GIF88a")))); });
test("webp", () => { assert.ok(m("image/webp", u(...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBP")))); assert.ok(!m("image/webp", u(...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WAVE")))); });
test("html / svg labelled as image refused", () => {
  assert.ok(!m("image/png", u(...ascii("<html><script>"))));
  assert.ok(!m("image/jpeg", u(...ascii("<svg xmlns="))));
});
test("type mismatch refused (png bytes as jpeg)", () => { assert.ok(!m("image/jpeg", u(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))); });
test("too short / unknown type", () => { assert.ok(!m("image/png", new Uint8Array([0x89, 0x50]))); assert.ok(!m("image/svg+xml", u(...ascii("<svg")))); });
