// GTA 6 story mission tracker: Node built-in http server + node:sqlite (no external dependencies).
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "data", "tracker.db");
const MISSIONS = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "missions.json"), "utf8"));

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS missions (
    num INTEGER PRIMARY KEY,
    chapter TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT
  );
`);

// Seed missions (insert only missing rows; never overwrite existing progress).
const seed = db.prepare(
  "INSERT OR IGNORE INTO missions (num, chapter, name, description) VALUES (?, ?, ?, ?)"
);
db.exec("BEGIN");
for (const m of MISSIONS) seed.run(m.num, m.chapter, m.name, m.desc);
db.exec("COMMIT");

const listStmt = db.prepare("SELECT num, chapter, name, description, completed, completed_at FROM missions ORDER BY num");
const getStmt = db.prepare("SELECT num, completed FROM missions WHERE num = ?");

function allMissions() {
  return listStmt.all().map((r) => ({
    num: r.num,
    chapter: r.chapter,
    name: r.name,
    description: r.description,
    kind: "Mandatory",
    completed: r.completed === 1,
    completedAt: r.completed_at,
  }));
}

// Set completion for one mission. Marking a mission completed also marks every earlier mission
// (lower number = earlier in story order) as completed. Unmarking affects only that mission.
function setCompleted(num, completed) {
  const row = getStmt.get(num);
  if (!row) return null;
  const now = new Date().toISOString();
  db.exec("BEGIN");
  try {
    if (completed) {
      db.prepare(
        "UPDATE missions SET completed = 1, completed_at = COALESCE(completed_at, ?) WHERE num <= ? AND completed = 0"
      ).run(now, num);
      db.prepare("UPDATE missions SET completed = 1 WHERE num = ?").run(num);
    } else {
      db.prepare("UPDATE missions SET completed = 0, completed_at = NULL WHERE num = ?").run(num);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return allMissions();
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 10000) reject(new Error("Body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && url.pathname === "/") {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "public", "index.html")), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname === "/api/missions") {
      const missions = allMissions();
      const done = missions.filter((m) => m.completed).length;
      return send(res, 200, { total: missions.length, completed: done, missions });
    }

    const match = url.pathname.match(/^\/api\/missions\/(\d+)$/);
    if (req.method === "PUT" && match) {
      const num = Number(match[1]);
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return send(res, 400, { error: "Invalid JSON" });
      }
      if (typeof payload.completed !== "boolean") {
        return send(res, 400, { error: "Body must include boolean 'completed'" });
      }
      const missions = setCompleted(num, payload.completed);
      if (!missions) return send(res, 404, { error: "Mission not found" });
      const done = missions.filter((m) => m.completed).length;
      return send(res, 200, { total: missions.length, completed: done, missions });
    }

    if (req.method === "POST" && url.pathname === "/api/reset") {
      db.exec("UPDATE missions SET completed = 0, completed_at = NULL");
      return send(res, 200, { total: MISSIONS.length, completed: 0, missions: allMissions() });
    }

    send(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: "Internal server error" });
  }
});

server.listen(PORT, () => {
  console.log(`GTA 6 tracker running on http://localhost:${PORT}`);
});
