-- Seed data mirroring the original in-memory store. Apply after schema.sql:
--   psql "$DATABASE_URL" -f seed.sql

INSERT INTO users (id, username, email, full_name, role, status, created_at) VALUES
    ('u-1', 'ada',   'ada@example.com',   'Ada Lovelace', 'admin',  'active',    '2026-01-04T09:00:00Z'),
    ('u-2', 'alan',  'alan@example.com',  'Alan Turing',  'member', 'active',    '2026-02-11T13:30:00Z'),
    ('u-3', 'grace', 'grace@example.com', 'Grace Hopper', 'member', 'suspended', '2026-03-20T08:15:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO posts (id, author_id, title, body, tags, published, created_at) VALUES
    ('p-1', 'u-1', 'On Analytical Engines', 'Notes toward a general-purpose computing machine.', ARRAY['computing','history'], true,  '2026-04-01T10:00:00Z'),
    ('p-2', 'u-2', 'Can Machines Think?',   'A short reflection on imitation games.',             ARRAY['ai','philosophy'],     false, '2026-04-05T16:45:00Z')
ON CONFLICT (id) DO NOTHING;
