// Regression test for finding 01a2356611ce7477b7dd53b89d50f641.
// Verifies the authentication/authorization boundary now in front of /users.
// Uses Node's built-in test runner, so no new dependencies are introduced.
import { test } from "node:test";
import assert from "node:assert/strict";
import app, { mintToken } from "../src/server.js";

function start() {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

async function call(base, method, path, opts) {
  const o = opts || {};
  const headers = {};
  if (o.token) headers.authorization = "Bearer " + o.token;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(base + path, {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body)
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = text; }
  return { status: r.status, json };
}

test("attack anonymous POST users with role admin is rejected 401", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const r = await call(base, "POST", "/users", {
      body: { username: "evil", email: "e@x.io", fullName: "E", role: "admin" }
    });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, "unauthorized");
  } finally {
    server.close();
  }
});

test("attack anonymous PATCH users u-3 escalation is rejected and user unchanged", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  const adminToken = mintToken({ sub: "u-1", role: "admin" });
  try {
    const r = await call(base, "PATCH", "/users/u-3", {
      body: { status: "active", role: "admin" }
    });
    assert.equal(r.status, 401);
    const after = await call(base, "GET", "/users/u-3", { token: adminToken });
    assert.equal(after.status, 200);
    assert.equal(after.json.status, "suspended");
    assert.equal(after.json.role, "member");
  } finally {
    server.close();
  }
});

test("attack anonymous DELETE users u-1 is rejected and post p-1 survives", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  const adminToken = mintToken({ sub: "u-1", role: "admin" });
  try {
    const r = await call(base, "DELETE", "/users/u-1");
    assert.equal(r.status, 401);
    const posts = await call(base, "GET", "/posts", { token: adminToken });
    assert.equal(posts.status, 200);
    assert.ok(posts.json.items.some((p) => p.id === "p-1"));
  } finally {
    server.close();
  }
});

test("non-admin GET users other id is forbidden", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  const memberToken = mintToken({ sub: "u-2", role: "member" });
  try {
    const r = await call(base, "GET", "/users/u-1", { token: memberToken });
    assert.equal(r.status, 403);
  } finally {
    server.close();
  }
});

test("valid input health remains open and admin can list and create users", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  const adminToken = mintToken({ sub: "u-1", role: "admin" });
  try {
    const health = await call(base, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.status, "ok");

    const list = await call(base, "GET", "/users", { token: adminToken });
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.json.items));
    assert.ok(list.json.items.length >= 3);

    const created = await call(base, "POST", "/users", {
      token: adminToken,
      body: { username: "newbie", email: "n@example.com", fullName: "New Bie" }
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.role, "member");
    assert.equal(created.json.username, "newbie");
  } finally {
    server.close();
  }
});

test("valid input a member can read and update their own non-privileged fields", async () => {
  const server = await start();
  const base = "http://127.0.0.1:" + server.address().port;
  const memberToken = mintToken({ sub: "u-2", role: "member" });
  try {
    const self = await call(base, "GET", "/users/u-2", { token: memberToken });
    assert.equal(self.status, 200);
    assert.equal(self.json.id, "u-2");

    const patched = await call(base, "PATCH", "/users/u-2", {
      token: memberToken,
      body: { fullName: "Alan M. Turing" }
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.fullName, "Alan M. Turing");

    const escalate = await call(base, "PATCH", "/users/u-2", {
      token: memberToken,
      body: { role: "admin" }
    });
    assert.equal(escalate.status, 403);
  } finally {
    server.close();
  }
});
