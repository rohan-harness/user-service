import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db, nextUserId, nextPostId } from "./data.js";

const app = express();
app.use(express.json());

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

// --- tiny helpers -----------------------------------------------------------

function notFound(res, what = "Resource") {
  return res.status(404).json({ error: "not_found", message: `${what} not found` });
}

function badRequest(res, message, details) {
  return res.status(400).json({ error: "bad_request", message, details });
}

function unauthorized(res, message = "Authentication required") {
  return res.status(401).json({ error: "unauthorized", message });
}

function forbidden(res, message = "Forbidden") {
  return res.status(403).json({ error: "forbidden", message });
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLES = ["admin", "member", "guest"];
const STATUSES = ["active", "suspended"];

// --- authentication ---------------------------------------------------------
//
// Minimal HMAC-signed bearer token: `${base64url(payload)}.${base64url(sig)}`
// where payload is JSON {sub, role} and sig = HMAC-SHA256(AUTH_SECRET, payload).
// Not a full JWT library, but it gives the service the authentication boundary
// the OpenAPI spec already declares (security: bearerAuth, components JWT).

const AUTH_SECRET = process.env.AUTH_SECRET || "dev-only-insecure-secret-change-me";

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

export function mintToken({ sub, role }) {
  const payload = b64url(JSON.stringify({ sub, role }));
  const sig = b64url(createHmac("sha256", AUTH_SECRET).update(payload).digest());
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (typeof token !== "string" || token.indexOf(".") === -1) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", AUTH_SECRET).update(payload).digest();
  let got;
  try { got = b64urlDecode(sig); } catch { return null; }
  if (got.length !== expected.length) return null;
  if (!timingSafeEqual(got, expected)) return null;
  try {
    const claims = JSON.parse(b64urlDecode(payload).toString("utf8"));
    if (!claims || typeof claims.sub !== "string" || typeof claims.role !== "string") return null;
    return { id: claims.sub, role: claims.role };
  } catch {
    return null;
  }
}

const AUTH_EXEMPT = new Set(["/health", "/openapi.yaml"]);

app.use((req, res, next) => {
  if (AUTH_EXEMPT.has(req.path)) return next();
  const header = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return unauthorized(res);
  const principal = verifyToken(m[1].trim());
  if (!principal) return unauthorized(res, "Invalid or expired token");
  req.user = principal;
  next();
});

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") return forbidden(res, "Admin role required");
  next();
}

function requireSelfOrAdmin(req, res, next) {
  if (!req.user) return unauthorized(res);
  if (req.user.role === "admin" || req.user.id === req.params.id) return next();
  return forbidden(res, "Caller may only access their own account");
}

// --- meta -------------------------------------------------------------------

app.get("/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// Serve the OpenAPI document so the spec and the running service stay together.
app.get("/openapi.yaml", (_req, res) => {
  const spec = readFileSync(join(__dirname, "..", "openapi.yaml"), "utf8");
  res.type("application/yaml").send(spec);
});

// --- users ------------------------------------------------------------------

// GET /users — list with optional filtering + pagination
app.get("/users", (req, res) => {
  let result = [...db.users];
  const { role, status, q } = req.query;

  if (role) result = result.filter((u) => u.role === role);
  if (status) result = result.filter((u) => u.status === status);
  if (q) {
    const needle = String(q).toLowerCase();
    result = result.filter(
      (u) =>
        u.username.toLowerCase().includes(needle) ||
        u.fullName.toLowerCase().includes(needle) ||
        u.email.toLowerCase().includes(needle)
    );
  }

  const limit = Math.min(parseInt(req.query.limit ?? "20", 10) || 20, 100);
  const offset = parseInt(req.query.offset ?? "0", 10) || 0;
  const page = result.slice(offset, offset + limit);

  res.json({ total: result.length, limit, offset, items: page });
});

// POST /users — create (admin only)
app.post("/users", requireAdmin, (req, res) => {
  const { username, email, fullName, role = "member", status = "active" } = req.body ?? {};

  if (!username || !email || !fullName) {
    return badRequest(res, "username, email and fullName are required");
  }
  if (!EMAIL_RE.test(email)) return badRequest(res, "email is not valid");
  if (!ROLES.includes(role)) return badRequest(res, `role must be one of ${ROLES.join(", ")}`);
  if (db.users.some((u) => u.username === username)) {
    return res.status(409).json({ error: "conflict", message: "username already taken" });
  }

  const user = {
    id: nextUserId(),
    username,
    email,
    fullName,
    role,
    status: STATUSES.includes(status) ? status : "active",
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  res.status(201).location(`/users/${user.id}`).json(user);
});

// GET /users/:id
app.get("/users/:id", requireSelfOrAdmin, (req, res) => {
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) return notFound(res, "User");
  res.json(user);
});

// PUT /users/:id — full replace
app.put("/users/:id", requireSelfOrAdmin, (req, res) => {
  const idx = db.users.findIndex((u) => u.id === req.params.id);
  if (idx === -1) return notFound(res, "User");

  const { username, email, fullName, role = "member", status = "active" } = req.body ?? {};
  if (!username || !email || !fullName) {
    return badRequest(res, "username, email and fullName are required for a full update");
  }
  if (!EMAIL_RE.test(email)) return badRequest(res, "email is not valid");
  if (!ROLES.includes(role)) return badRequest(res, `role must be one of ${ROLES.join(", ")}`);

  const existing = db.users[idx];
  // Non-admin callers may not change role or account status, even on themselves.
  if (req.user.role !== "admin") {
    if (role !== existing.role) return forbidden(res, "Only an admin may change role");
    const nextStatus = STATUSES.includes(status) ? status : existing.status;
    if (nextStatus !== existing.status) return forbidden(res, "Only an admin may change status");
  }
  const updated = {
    ...existing,
    username,
    email,
    fullName,
    role,
    status: STATUSES.includes(status) ? status : existing.status
  };
  db.users[idx] = updated;
  res.json(updated);
});

// PATCH /users/:id — partial update
app.patch("/users/:id", requireSelfOrAdmin, (req, res) => {
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) return notFound(res, "User");

  const patch = req.body ?? {};
  if (patch.email !== undefined && !EMAIL_RE.test(patch.email)) {
    return badRequest(res, "email is not valid");
  }
  if (patch.role !== undefined && !ROLES.includes(patch.role)) {
    return badRequest(res, `role must be one of ${ROLES.join(", ")}`);
  }
  if (patch.status !== undefined && !STATUSES.includes(patch.status)) {
    return badRequest(res, `status must be one of ${STATUSES.join(", ")}`);
  }
  // Non-admin callers may not change role or account status.
  if (req.user.role !== "admin") {
    if (patch.role !== undefined && patch.role !== user.role) {
      return forbidden(res, "Only an admin may change role");
    }
    if (patch.status !== undefined && patch.status !== user.status) {
      return forbidden(res, "Only an admin may change status");
    }
  }

  for (const key of ["username", "email", "fullName", "role", "status"]) {
    if (patch[key] !== undefined) user[key] = patch[key];
  }
  res.json(user);
});

// DELETE /users/:id (admin only)
app.delete("/users/:id", requireAdmin, (req, res) => {
  const idx = db.users.findIndex((u) => u.id === req.params.id);
  if (idx === -1) return notFound(res, "User");
  db.users.splice(idx, 1);
  // Cascade: drop the user's posts too.
  db.posts = db.posts.filter((p) => p.authorId !== req.params.id);
  res.status(204).end();
});

// --- nested: a user's posts -------------------------------------------------

// GET /users/:id/posts
app.get("/users/:id/posts", (req, res) => {
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) return notFound(res, "User");
  const posts = db.posts.filter((p) => p.authorId === user.id);
  res.json({ total: posts.length, items: posts });
});

// --- posts ------------------------------------------------------------------

// GET /posts — supports ?published=true|false & ?tag=
app.get("/posts", (req, res) => {
  let result = [...db.posts];
  if (req.query.published !== undefined) {
    const want = req.query.published === "true";
    result = result.filter((p) => p.published === want);
  }
  if (req.query.tag) {
    result = result.filter((p) => p.tags.includes(String(req.query.tag)));
  }
  res.json({ total: result.length, items: result });
});

// POST /posts
app.post("/posts", (req, res) => {
  const { authorId, title, body, tags = [], published = false } = req.body ?? {};
  if (!authorId || !title || !body) {
    return badRequest(res, "authorId, title and body are required");
  }
  if (!db.users.some((u) => u.id === authorId)) {
    return badRequest(res, "authorId does not reference an existing user");
  }
  const post = {
    id: nextPostId(),
    authorId,
    title,
    body,
    tags: Array.isArray(tags) ? tags : [],
    published: Boolean(published),
    createdAt: new Date().toISOString()
  };
  db.posts.push(post);
  res.status(201).location(`/posts/${post.id}`).json(post);
});

// GET /posts/:id
app.get("/posts/:id", (req, res) => {
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post) return notFound(res, "Post");
  res.json(post);
});

// PUT /posts/:id
app.put("/posts/:id", (req, res) => {
  const idx = db.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) return notFound(res, "Post");
  const { authorId, title, body, tags = [], published = false } = req.body ?? {};
  if (!authorId || !title || !body) {
    return badRequest(res, "authorId, title and body are required for a full update");
  }
  const updated = {
    ...db.posts[idx],
    authorId,
    title,
    body,
    tags: Array.isArray(tags) ? tags : [],
    published: Boolean(published)
  };
  db.posts[idx] = updated;
  res.json(updated);
});

// DELETE /posts/:id
app.delete("/posts/:id", (req, res) => {
  const idx = db.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) return notFound(res, "Post");
  db.posts.splice(idx, 1);
  res.status(204).end();
});

// --- fallthrough ------------------------------------------------------------

app.use((_req, res) => notFound(res, "Route"));

// Only listen when run directly (keeps the module importable for tests).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(PORT, () => {
    console.log(`user-service listening on http://localhost:${PORT}`);
  });
}

export default app;
