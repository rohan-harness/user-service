// In-memory mock datastore. Reset on every process restart.
// Kept deliberately simple — this service exists to demo the API surface,
// not to be a real backend.

let userSeq = 3;
let postSeq = 2;

export const db = {
  users: [
    {
      id: "u-1",
      username: "ada",
      email: "ada@example.com",
      fullName: "Ada Lovelace",
      role: "admin",
      status: "active",
      createdAt: "2026-01-04T09:00:00Z"
    },
    {
      id: "u-2",
      username: "alan",
      email: "alan@example.com",
      fullName: "Alan Turing",
      role: "member",
      status: "active",
      createdAt: "2026-02-11T13:30:00Z"
    },
    {
      id: "u-3",
      username: "grace",
      email: "grace@example.com",
      fullName: "Grace Hopper",
      role: "member",
      status: "suspended",
      createdAt: "2026-03-20T08:15:00Z"
    }
  ],
  posts: [
    {
      id: "p-1",
      authorId: "u-1",
      title: "On Analytical Engines",
      body: "Notes toward a general-purpose computing machine.",
      tags: ["computing", "history"],
      published: true,
      createdAt: "2026-04-01T10:00:00Z"
    },
    {
      id: "p-2",
      authorId: "u-2",
      title: "Can Machines Think?",
      body: "A short reflection on imitation games.",
      tags: ["ai", "philosophy"],
      published: false,
      createdAt: "2026-04-05T16:45:00Z"
    }
  ]
};

export function nextUserId() {
  userSeq += 1;
  return `u-${userSeq}`;
}

export function nextPostId() {
  postSeq += 1;
  return `p-${postSeq}`;
}
