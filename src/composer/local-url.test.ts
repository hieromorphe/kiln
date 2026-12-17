import assert from "node:assert/strict";
import test from "node:test";
import { MISSING_RESOURCE_URL, findPackedFile, localResourceUrl } from "./local-url.ts";

const owned = new Set(["blob:http://localhost/own"]);

test("remote and foreign blob URLs never leave the page", () => {
  const lookup = (url: string) => (url.endsWith("local.png") ? "blob:http://localhost/own" : undefined);
  assert.equal(localResourceUrl("https://evil.test/a.png", lookup, owned), MISSING_RESOURCE_URL);
  assert.equal(localResourceUrl("//evil.test/a.png", lookup, owned), MISSING_RESOURCE_URL);
  assert.equal(localResourceUrl("blob:http://localhost/other", lookup, owned), "blob:http://localhost/other");
  assert.equal(localResourceUrl("blob:kiln-app://621009ee-3a36-4cf1-8eb6-3bfcf57db78d", lookup, owned), "blob:kiln-app://621009ee-3a36-4cf1-8eb6-3bfcf57db78d");
  assert.equal(localResourceUrl("javascript:alert(1)", lookup, owned), MISSING_RESOURCE_URL);
  assert.equal(localResourceUrl("textures/local.png", lookup, owned), "blob:http://localhost/own");
});

test("only image and buffer data URLs packed in the file are kept", () => {
  const lookup = () => undefined;
  assert.equal(localResourceUrl("data:image/png;base64,aaaa", lookup, owned), "data:image/png;base64,aaaa");
  assert.equal(localResourceUrl("data:application/octet-stream;base64,aaaa", lookup, owned), "data:application/octet-stream;base64,aaaa");
  assert.equal(localResourceUrl("data:text/html;base64,aaaa", lookup, owned), MISSING_RESOURCE_URL);
  assert.equal(localResourceUrl("data:image/svg+xml;base64,aaaa", lookup, owned), MISSING_RESOURCE_URL);
});

test("a texture named without an extension still finds the jpg beside it", () => {
  const files = new Map<string, string>([
    ["993d847e-9eff-4263-b4cf-2dc26df34d72.jpg", "blob:photo"],
    ["scan/993d847e-9eff-4263-b4cf-2dc26df34d72.jpg", "blob:photo"],
  ]);
  assert.equal(findPackedFile("993d847e-9eff-4263-b4cf-2dc26df34d72", files), "blob:photo");
  assert.equal(findPackedFile("textures/993d847e-9eff-4263-b4cf-2dc26df34d72", files), "blob:photo");
  assert.equal(findPackedFile("\"993d847e-9eff-4263-b4cf-2dc26df34d72.jpg\"", files), "blob:photo");
});
