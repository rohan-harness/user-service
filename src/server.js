import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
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

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLES = ["admin", "member", "guest"];
const STATUSES = ["active", "suspended"];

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

// POST /users — create
app.post("/users", (req, res) => {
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
app.get("/users/:id", (req, res) => {
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) return notFound(res, "User");
  res.json(user);
});

// PUT /users/:id — full replace
app.put("/users/:id", (req, res) => {
  const idx = db.users.findIndex((u) => u.id === req.params.id);
  if (idx === -1) return notFound(res, "User");

  const { username, email, fullName, role = "member", status = "active" } = req.body ?? {};
  if (!username || !email || !fullName) {
    return badRequest(res, "username, email and fullName are required for a full update");
  }
  if (!EMAIL_RE.test(email)) return badRequest(res, "email is not valid");
  if (!ROLES.includes(role)) return badRequest(res, `role must be one of ${ROLES.join(", ")}`);

  const existing = db.users[idx];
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
app.patch("/users/:id", (req, res) => {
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

  for (const key of ["username", "email", "fullName", "role", "status"]) {
    if (patch[key] !== undefined) user[key] = patch[key];
  }
  res.json(user);
});

// DELETE /users/:id
app.delete("/users/:id", (req, res) => {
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
