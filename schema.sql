-- Schema for the user-service Postgres database.
--
-- This is reference DDL for the EXTERNAL database. The application does NOT run
-- this automatically — apply it yourself against your Postgres instance:
--
--   psql "$DATABASE_URL" -f schema.sql
--   psql "$DATABASE_URL" -f seed.sql

CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    username    TEXT UNIQUE NOT NULL,
    email       TEXT NOT NULL,
    full_name   TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT 'member',
    status      TEXT NOT NULL DEFAULT 'active',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS posts (
    id          TEXT PRIMARY KEY,
    author_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL,
    tags        TEXT[] NOT NULL DEFAULT '{}',
    published   BOOLEAN NOT NULL DEFAULT false,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ID sequences. IDs are rendered as "u-<n>" / "p-<n>" to match the original
-- in-memory store. Seeds below occupy u-1..u-3 and p-1..p-2, so start past them.
CREATE SEQUENCE IF NOT EXISTS user_seq START 4;
CREATE SEQUENCE IF NOT EXISTS post_seq START 3;
