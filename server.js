// GTA 6 mission tracker: Node built-in http server + node:sqlite (no external dependencies).
// Chain rules:
//   - Checking a MANDATORY mission checks every earlier MANDATORY mission (by sort_key). Optional missions are never touched.
//   - Checking an OPTIONAL mission checks only itself.
//   - Unchecking always affects only the one mission.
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

// Migrate databases created by earlier versions: add the new columns if they are missing.
// Existing completion state is kept.
const existing = new Set(db.prepare("PRAGMA table_info(missions)").all().map((c) => c.name));
if (!existing.has("kind")) db.exec("ALTER TABLE missions ADD COLUMN kind TEXT NOT NULL DEFAULT 'mandatory'");
if (!existing.has("sort_key")) db.exec("ALTER TABLE missions ADD COLUMN sort_key REAL NOT NULL DEFAULT 0");
if (!existing.has("giver")) db.exec("ALTER TABLE missions ADD COLUMN giver TEXT");

// Seed/refresh mission metadata from data/missions.json. Completion state is never overwritten.
const upsert = db.prepare(`
  INSERT INTO missions (num, chapter, name, description, kind, sort_key, giver)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(num) DO UPDATE SET
    chapter = excluded.chapter,
    name = excluded.name,
    description = excluded.description,
    kind = excluded.kind,
    sort_key = excluded.sort_key,
    giver = excluded.giver
`);
db.exec("BEGIN");
try {
  for (const m of MISSIONS) {
    upsert.run(m.num, m.chapter, m.name, m.desc, m.kind, m.sort, m.giver || null);
  }
  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  throw err;
}

// Club dancer tracker (J❤️H, 919, Daylight). Names come from data/clubs.json; "met" state is stored here.
const CLUBS = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "clubs.json"), "utf8"));
db.exec(`
  CREATE TABLE IF NOT EXISTS club_dancers (
    club TEXT NOT NULL,
    name TEXT NOT NULL,
    met INTEGER NOT NULL DEFAULT 0,
    met_at TEXT,
    PRIMARY KEY (club, name)
  );
`);
const seedDancer = db.prepare("INSERT OR IGNORE INTO club_dancers (club, name) VALUES (?, ?)");
db.exec("BEGIN");
try {
  for (const c of CLUBS) for (const name of c.dancers) seedDancer.run(c.key, name);
  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  throw err;
}

const CLUB_BY_KEY = new Map(CLUBS.map((c) => [c.key, c]));
const clubDancersStmt = db.prepare(
  "SELECT name, met, met_at FROM club_dancers WHERE club = ? ORDER BY name COLLATE NOCASE"
);
const clubDancerStmt = db.prepare("SELECT name FROM club_dancers WHERE club = ? AND name = ?");
const setClubDancerStmt = db.prepare("UPDATE club_dancers SET met = ?, met_at = ? WHERE club = ? AND name = ?");

function clubState(key) {
  const club = CLUB_BY_KEY.get(key);
  const dancers = clubDancersStmt.all(key).map((r) => ({ name: r.name, met: r.met === 1, metAt: r.met_at }));
  return {
    key,
    title: club.title,
    club: club.club,
    total: dancers.length,
    met: dancers.filter((d) => d.met).length,
    dancers,
  };
}

const listStmt = db.prepare(
  "SELECT num, chapter, name, description, kind, sort_key, giver, completed, completed_at FROM missions ORDER BY sort_key, num"
);
const getStmt = db.prepare("SELECT num, kind, sort_key, completed FROM missions WHERE num = ?");

function allMissions() {
  return listStmt.all().map((r) => ({
    num: r.num,
    chapter: r.chapter,
    name: r.name,
    description: r.description,
    kind: r.kind === "optional" ? "optional" : "mandatory",
    giver: r.giver || null,
    sortKey: r.sort_key,
    completed: r.completed === 1,
    completedAt: r.completed_at,
  }));
}

// Apply the chain rules described at the top of this file.
function setCompleted(num, completed) {
  const row = getStmt.get(num);
  if (!row) return null;
  const now = new Date().toISOString();
  db.exec("BEGIN");
  try {
    if (!completed) {
      db.prepare("UPDATE missions SET completed = 0, completed_at = NULL WHERE num = ?").run(num);
    } else if (row.kind === "optional") {
      db.prepare(
        "UPDATE missions SET completed = 1, completed_at = COALESCE(completed_at, ?) WHERE num = ?"
      ).run(now, num);
    } else {
      db.prepare(
        "UPDATE missions SET completed = 1, completed_at = COALESCE(completed_at, ?) " +
          "WHERE kind = 'mandatory' AND sort_key <= ? AND completed = 0"
      ).run(now, row.sort_key);
      db.prepare("UPDATE missions SET completed = 1 WHERE num = ?").run(num);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return allMissions();
}

function summary(missions) {
  const total = missions.length;
  const completed = missions.filter((m) => m.completed).length;
  const mandatory = missions.filter((m) => m.kind === "mandatory");
  const optional = missions.filter((m) => m.kind === "optional");
  return {
    total,
    completed,
    mandatoryTotal: mandatory.length,
    mandatoryCompleted: mandatory.filter((m) => m.completed).length,
    optionalTotal: optional.length,
    optionalCompleted: optional.filter((m) => m.completed).length,
  };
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

// Public pages. The mission page is reused for /optional (it switches mode by path).
const PAGES = {
  "/": "landing.html",
  "/missions": "index.html",
  "/optional": "index.html",
  "/jh": "club.html",
  "/919": "club.html",
  "/daylight": "club.html",
  "/freaks": "checklist.html",
  "/events": "checklist.html",
};

const handleChecklist = require("./checklists")(db, path.join(__dirname, "data"), send, readBody);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (await handleChecklist(req, res, url)) return;

    if (req.method === "GET" && PAGES[url.pathname]) {
      return send(res, 200, fs.readFileSync(path.join(__dirname, "public", PAGES[url.pathname])), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname === "/api/missions") {
      const missions = allMissions();
      return send(res, 200, { ...summary(missions), missions });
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
      return send(res, 200, { ...summary(missions), missions });
    }

    if (req.method === "POST" && url.pathname === "/api/reset") {
      db.exec("UPDATE missions SET completed = 0, completed_at = NULL");
      const missions = allMissions();
      return send(res, 200, { ...summary(missions), missions });
    }

    const clubRoute = url.pathname.match(/^\/api\/clubs\/([a-z0-9]+)(\/reset|\/dancers\/.+)?$/);
    if (clubRoute && CLUB_BY_KEY.has(clubRoute[1])) {
      const key = clubRoute[1];
      const rest = clubRoute[2] || "";
      if (req.method === "GET" && rest === "") return send(res, 200, clubState(key));
      if (req.method === "POST" && rest === "/reset") {
        db.prepare("UPDATE club_dancers SET met = 0, met_at = NULL WHERE club = ?").run(key);
        return send(res, 200, clubState(key));
      }
      if (req.method === "PUT" && rest.startsWith("/dancers/")) {
        const name = decodeURIComponent(rest.slice("/dancers/".length));
        let payload;
        try {
          payload = JSON.parse((await readBody(req)) || "{}");
        } catch {
          return send(res, 400, { error: "Invalid JSON" });
        }
        if (typeof payload.met !== "boolean") {
          return send(res, 400, { error: "Body must include boolean 'met'" });
        }
        if (!clubDancerStmt.get(key, name)) return send(res, 404, { error: "Dancer not found" });
        const now = payload.met ? new Date().toISOString() : null;
        setClubDancerStmt.run(payload.met ? 1 : 0, now, key, name);
        return send(res, 200, clubState(key));
      }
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
