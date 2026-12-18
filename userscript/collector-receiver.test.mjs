import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  createReceiver,
  mergeEntity,
  openStore,
  parsePayload,
} from "./collector-receiver.mjs";

const ID_A = "AAAAAAAAAAAAAAAAAAAAAA";
const ID_B = "BBBBBBBBBBBBBBBBBBBBBB";

describe("mergeEntity", () => {
  it("adds an entity that is not stored yet", () => {
    const entity = { id: ID_A, name: "Song" };
    assert.deepStrictEqual(mergeEntity(undefined, entity), {
      value: entity,
      changed: true,
    });
  });

  it("fills an empty field and keeps a stored one", () => {
    const old = { id: ID_A, name: "Old", isrc: "" };
    const merged = mergeEntity(old, { id: ID_A, name: "New", isrc: "USX" });
    assert.deepStrictEqual(merged, {
      value: { id: ID_A, name: "Old", isrc: "USX" },
      changed: true,
    });
  });

  it("reports no change when nothing is new", () => {
    const old = { id: ID_A, name: "Old" };
    assert.deepStrictEqual(mergeEntity(old, { id: ID_A, name: "New" }), {
      value: old,
      changed: false,
    });
  });
});

describe("parsePayload", () => {
  it("rejects a file that is not a collector export", () => {
    assert.strictEqual(parsePayload(JSON.stringify({ tracks: [] })), null);
    assert.strictEqual(parsePayload("not json"), null);
  });

  it("drops entities whose id is not a Spotify id", () => {
    const text = JSON.stringify({
      format: "your-spotify-collector",
      version: 1,
      tracks: [{ id: ID_A, name: "Ok" }, { id: "short", name: "Bad" }],
      albums: [],
      artists: [null],
    });
    assert.deepStrictEqual(parsePayload(text), {
      tracks: [{ id: ID_A, name: "Ok" }],
      albums: [],
      artists: [],
    });
  });
});

describe("receiver over HTTP", () => {
  let dir;
  let server;
  let base;
  let store;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ys-collector-"));
    store = openStore(join(dir, "test.sqlite"));
    server = createReceiver(store);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (body, contentType = "application/json") =>
    fetch(`${base}/collect`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    });

  const file = (tracks) =>
    JSON.stringify({
      format: "your-spotify-collector",
      version: 1,
      tracks,
      albums: [],
      artists: [],
    });

  it("stores new entities and counts them", async () => {
    const res = await post(file([{ id: ID_A, name: "First" }]));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { added: 1, filled: 0 });
  });

  it("does not add the same entity twice", async () => {
    const res = await post(file([{ id: ID_A, name: "First" }]));
    assert.deepStrictEqual(await res.json(), { added: 0, filled: 0 });
  });

  it("adds a second entity and reports the counts", async () => {
    const res = await post(file([{ id: ID_B, name: "Second" }]));
    assert.deepStrictEqual(await res.json(), { added: 1, filled: 0 });
    const status = await fetch(`${base}/status`);
    assert.deepStrictEqual(await status.json(), {
      tracks: 2,
      albums: 0,
      artists: 0,
    });
  });

  it("refuses a request that a browser page could send without preflight", async () => {
    const res = await post(file([{ id: ID_A }]), "text/plain");
    assert.strictEqual(res.status, 415);
  });

  it("refuses a body that is not a collector export", async () => {
    const res = await post(JSON.stringify({ format: "other" }));
    assert.strictEqual(res.status, 400);
  });
});
