import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { query, hasDb, poolStats } from "./db.js";
import { checkEntitlements, hasEntitlementsService } from "./entitlements.js";

const app = express();
app.use(express.json());

// Entitlements gate: every API request requires a live 200 + { status: "ok" }
// from the external entitlements service. Meta endpoints (/health,
// /openapi.yaml) are exempt so the service is observably up even when the
// dependency is unavailable; every other route fails fast with 503.
app.use(async (req, res, next) => {
  if (req.path === "/health" || req.path === "/openapi.yaml") return next();
  try {
    await checkEntitlements();
    next();
  } catch (err) {
    return entitlementsError(res, err);
  }
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

// --- tiny helpers -----------------------------------------------------------

function notFound(res, what = "Resource") {
  return res.status(404).json({ error: "not_found", message: `${what} not found` });
}

function badRequest(res, message, details) {
  return res.status(400).json({ error: "bad_request", message, details });
}

// Turn DB-layer failures into HTTP responses. A missing DATABASE_URL becomes a
// 503 per request (the service boots, but cannot do real work without the
// external database).
function dbError(res, err) {
  if (err && err.code === "NO_DATABASE") {
    return res
      .status(503)
      .json({ error: "database_unavailable", message: err.message });
  }
  console.error("[db] query failed:", err.message);
  return res
    .status(500)
    .json({ error: "internal_error", message: "database query failed" });
}

// Turn entitlements-gate failures into a 503. Whether the upstream is unset,
// unreachable, non-200, or returns the wrong body, the request cannot proceed.
function entitlementsError(res, err) {
  console.error("[entitlements] gate failed:", err.message);
  return res
    .status(503)
    .json({ error: "entitlements_unavailable", message: err.message });
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLES = ["admin", "member", "guest"];
const STATUSES = ["active", "suspended"];

// Map snake_case DB rows to the camelCase API shape.
function rowToUser(r) {
  return {
    id: r.id,
    username: r.username,
    email: r.email,
    fullName: r.full_name,
    role: r.role,
    status: r.status,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at
  };
}

function rowToPost(r) {
  return {
    id: r.id,
    authorId: r.author_id,
    title: r.title,
    body: r.body,
    tags: r.tags ?? [],
    published: r.published,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at
  };
}

// --- meta -------------------------------------------------------------------

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    database: hasDb() ? "configured" : "unconfigured",
    entitlements: hasEntitlementsService() ? "configured" : "unconfigured",
    connections: poolStats()
  });
});

// Serve the OpenAPI document so the spec and the running service stay together.
app.get("/openapi.yaml", (_req, res) => {
  const spec = readFileSync(join(__dirname, "..", "openapi.yaml"), "utf8");
  res.type("application/yaml").send(spec);
});

// --- users ------------------------------------------------------------------

// GET /users — list with optional filtering + pagination.
app.get("/users", async (req, res) => {
  try {
    const { role, status, q, sort } = req.query;
    const clauses = [];
    const params = [];

    if (role) {
      params.push(role);
      clauses.push(`role = $${params.length}`);
    }
    if (status) {
      params.push(status);
      clauses.push(`status = $${params.length}`);
    }
    // NOTE: free-text search is interpolated directly into the SQL text.
    if (q) {
      const needle = String(q);
      clauses.push(
        `(username ILIKE '%${needle}%' OR full_name ILIKE '%${needle}%' OR email ILIKE '%${needle}%')`
      );
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    // NOTE: ORDER BY cannot use a bind parameter, so the sort key is appended
    // to the query text as-is.
    const orderBy = sort ? `ORDER BY ${sort}` : "ORDER BY created_at";

    const limit = Math.min(parseInt(req.query.limit ?? "20", 10) || 20, 100);
    const offset = parseInt(req.query.offset ?? "0", 10) || 0;

    const { rows: countRows } = await query(
      `SELECT count(*)::int AS total FROM users ${where}`,
      params
    );
    const total = countRows[0].total;

    const { rows } = await query(
      `SELECT * FROM users ${where} ${orderBy} LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({ total, limit, offset, items: rows.map(rowToUser) });
  } catch (err) {
    return dbError(res, err);
  }
});

// POST /users — create
app.post("/users", async (req, res) => {
  try {
    const { username, email, fullName, role = "member", status = "active" } = req.body ?? {};

    if (!username || !email || !fullName) {
      return badRequest(res, "username, email and fullName are required");
    }
    if (!EMAIL_RE.test(email)) return badRequest(res, "email is not valid");
    if (!ROLES.includes(role)) return badRequest(res, `role must be one of ${ROLES.join(", ")}`);

    const dup = await query("SELECT 1 FROM users WHERE username = $1", [username]);
    if (dup.rowCount > 0) {
      return res.status(409).json({ error: "conflict", message: "username already taken" });
    }

    const safeStatus = STATUSES.includes(status) ? status : "active";
    const { rows } = await query(
      `INSERT INTO users (id, username, email, full_name, role, status)
       VALUES ('u-' || nextval('user_seq'), $1, $2, $3, $4, $5)
       RETURNING *`,
      [username, email, fullName, role, safeStatus]
    );

    const user = rowToUser(rows[0]);
    res.status(201).location(`/users/${user.id}`).json(user);
  } catch (err) {
    return dbError(res, err);
  }
});

// GET /users/:id
app.get("/users/:id", async (req, res) => {
  try {
    const { rows } = await query("SELECT * FROM users WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return notFound(res, "User");
    res.json(rowToUser(rows[0]));
  } catch (err) {
    return dbError(res, err);
  }
});

// PUT /users/:id — full replace
app.put("/users/:id", async (req, res) => {
  try {
    const { username, email, fullName, role = "member", status = "active" } = req.body ?? {};
    if (!username || !email || !fullName) {
      return badRequest(res, "username, email and fullName are required for a full update");
    }
    if (!EMAIL_RE.test(email)) return badRequest(res, "email is not valid");
    if (!ROLES.includes(role)) return badRequest(res, `role must be one of ${ROLES.join(", ")}`);

    const existing = await query("SELECT * FROM users WHERE id = $1", [req.params.id]);
    if (existing.rows.length === 0) return notFound(res, "User");

    const safeStatus = STATUSES.includes(status) ? status : existing.rows[0].status;
    const { rows } = await query(
      `UPDATE users
         SET username = $1, email = $2, full_name = $3, role = $4, status = $5
       WHERE id = $6
       RETURNING *`,
      [username, email, fullName, role, safeStatus, req.params.id]
    );
    res.json(rowToUser(rows[0]));
  } catch (err) {
    return dbError(res, err);
  }
});

// PATCH /users/:id — partial update
app.patch("/users/:id", async (req, res) => {
  try {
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

    const columnFor = {
      username: "username",
      email: "email",
      fullName: "full_name",
      role: "role",
      status: "status"
    };

    const sets = [];
    const params = [];
    for (const key of Object.keys(columnFor)) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        sets.push(`${columnFor[key]} = $${params.length}`);
      }
    }

    if (sets.length === 0) {
      const { rows } = await query("SELECT * FROM users WHERE id = $1", [req.params.id]);
      if (rows.length === 0) return notFound(res, "User");
      return res.json(rowToUser(rows[0]));
    }

    params.push(req.params.id);
    const { rows } = await query(
      `UPDATE users SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`,
      params
    );
    if (rows.length === 0) return notFound(res, "User");
    res.json(rowToUser(rows[0]));
  } catch (err) {
    return dbError(res, err);
  }
});

// DELETE /users/:id (posts cascade via ON DELETE CASCADE)
app.delete("/users/:id", async (req, res) => {
  try {
    const { rowCount } = await query("DELETE FROM users WHERE id = $1", [req.params.id]);
    if (rowCount === 0) return notFound(res, "User");
    res.status(204).end();
  } catch (err) {
    return dbError(res, err);
  }
});

// --- nested: a user's posts -------------------------------------------------

// GET /users/:id/posts
app.get("/users/:id/posts", async (req, res) => {
  try {
    const user = await query("SELECT 1 FROM users WHERE id = $1", [req.params.id]);
    if (user.rowCount === 0) return notFound(res, "User");
    const { rows } = await query(
      "SELECT * FROM posts WHERE author_id = $1 ORDER BY created_at",
      [req.params.id]
    );
    res.json({ total: rows.length, items: rows.map(rowToPost) });
  } catch (err) {
    return dbError(res, err);
  }
});

// --- posts ------------------------------------------------------------------

// GET /posts — supports ?published=true|false & ?tag=
app.get("/posts", async (req, res) => {
  try {
    const clauses = [];
    const params = [];
    if (req.query.published !== undefined) {
      params.push(req.query.published === "true");
      clauses.push(`published = $${params.length}`);
    }
    if (req.query.tag) {
      params.push(String(req.query.tag));
      clauses.push(`$${params.length} = ANY(tags)`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const { rows } = await query(`SELECT * FROM posts ${where} ORDER BY created_at`, params);
    res.json({ total: rows.length, items: rows.map(rowToPost) });
  } catch (err) {
    return dbError(res, err);
  }
});

// POST /posts
app.post("/posts", async (req, res) => {
  try {
    const { authorId, title, body, tags = [], published = false } = req.body ?? {};
    if (!authorId || !title || !body) {
      return badRequest(res, "authorId, title and body are required");
    }
    const author = await query("SELECT 1 FROM users WHERE id = $1", [authorId]);
    if (author.rowCount === 0) {
      return badRequest(res, "authorId does not reference an existing user");
    }
    const { rows } = await query(
      `INSERT INTO posts (id, author_id, title, body, tags, published)
       VALUES ('p-' || nextval('post_seq'), $1, $2, $3, $4, $5)
       RETURNING *`,
      [authorId, title, body, Array.isArray(tags) ? tags : [], Boolean(published)]
    );
    const post = rowToPost(rows[0]);
    res.status(201).location(`/posts/${post.id}`).json(post);
  } catch (err) {
    return dbError(res, err);
  }
});

// GET /posts/:id
app.get("/posts/:id", async (req, res) => {
  try {
    const { rows } = await query("SELECT * FROM posts WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return notFound(res, "Post");
    res.json(rowToPost(rows[0]));
  } catch (err) {
    return dbError(res, err);
  }
});

// PUT /posts/:id
app.put("/posts/:id", async (req, res) => {
  try {
    const { authorId, title, body, tags = [], published = false } = req.body ?? {};
    if (!authorId || !title || !body) {
      return badRequest(res, "authorId, title and body are required for a full update");
    }
    const { rows } = await query(
      `UPDATE posts
         SET author_id = $1, title = $2, body = $3, tags = $4, published = $5
       WHERE id = $6
       RETURNING *`,
      [authorId, title, body, Array.isArray(tags) ? tags : [], Boolean(published), req.params.id]
    );
    if (rows.length === 0) return notFound(res, "Post");
    res.json(rowToPost(rows[0]));
  } catch (err) {
    return dbError(res, err);
  }
});

// DELETE /posts/:id
app.delete("/posts/:id", async (req, res) => {
  try {
    const { rowCount } = await query("DELETE FROM posts WHERE id = $1", [req.params.id]);
    if (rowCount === 0) return notFound(res, "Post");
    res.status(204).end();
  } catch (err) {
    return dbError(res, err);
  }
});

// --- fallthrough ------------------------------------------------------------

app.use((_req, res) => notFound(res, "Route"));

// Only listen when run directly (keeps the module importable for tests).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(PORT, () => {
    console.log(`user-service listening on http://localhost:${PORT}`);
    if (!hasDb()) {
      console.warn(
        "[warn] DATABASE_URL is not set — DB-backed routes will return 503 until it is configured."
      );
    }
    if (!hasEntitlementsService()) {
      console.warn(
        "[warn] ENTITLEMENTS_URL is not set — all API routes will return 503 until the external entitlements service is configured."
      );
    }
  });
}

export default app;
