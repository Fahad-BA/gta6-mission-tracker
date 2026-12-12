// Checklist pages (Strangers & Freaks, Random Events). Items come from data/freaks.json and data/events.json.
// Met state is stored in the checklist_items table of the shared SQLite database.
const fs = require("node:fs");
const path = require("node:path");

const LISTS = {
  freaks: { title: "Strangers & Freaks", eyebrow: "Grand Theft Auto VI", file: "freaks.json" },
  events: { title: "Random Events", eyebrow: "Grand Theft Auto VI", file: "events.json" },
};

module.exports = function createChecklists(db, dataDir, send, readBody) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS checklist_items (
      list TEXT NOT NULL,
      key TEXT NOT NULL,
      met INTEGER NOT NULL DEFAULT 0,
      met_at TEXT,
      PRIMARY KEY (list, key)
    );
  `);

  const items = {};
  for (const [listKey, cfg] of Object.entries(LISTS)) {
    items[listKey] = JSON.parse(fs.readFileSync(path.join(dataDir, cfg.file), "utf8"));
    const seed = db.prepare("INSERT OR IGNORE INTO checklist_items (list, key) VALUES (?, ?)");
    db.exec("BEGIN");
    try {
      for (const item of items[listKey]) seed.run(listKey, item.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const selectStmt = db.prepare("SELECT key, met, met_at FROM checklist_items WHERE list = ?");
  const existsStmt = db.prepare("SELECT key FROM checklist_items WHERE list = ? AND key = ?");
  const setStmt = db.prepare("UPDATE checklist_items SET met = ?, met_at = ? WHERE list = ? AND key = ?");
  const resetStmt = db.prepare("UPDATE checklist_items SET met = 0, met_at = NULL WHERE list = ?");

  function state(listKey) {
    const meta = new Map(selectStmt.all(listKey).map((r) => [r.key, r]));
    const list = items[listKey].map((item) => {
      const row = meta.get(item.id) || { met: 0, met_at: null };
      return { ...item, met: row.met === 1, metAt: row.met_at };
    });
    return {
      key: listKey,
      title: LISTS[listKey].title,
      eyebrow: LISTS[listKey].eyebrow,
      total: list.length,
      met: list.filter((i) => i.met).length,
      items: list,
    };
  }

  // Returns true when the request was handled here.
  return async function handle(req, res, url) {
    if (!url.pathname.startsWith("/api/checklists/")) return false;
    const parts = url.pathname.slice("/api/checklists/".length).split("/").map(decodeURIComponent);
    const listKey = parts[0];
    if (!LISTS[listKey]) {
      send(res, 404, { error: "Unknown list" });
      return true;
    }

    if (parts.length === 1 && req.method === "GET") {
      send(res, 200, state(listKey));
      return true;
    }
    if (parts.length === 2 && parts[1] === "reset" && req.method === "POST") {
      resetStmt.run(listKey);
      send(res, 200, state(listKey));
      return true;
    }
    if (parts.length === 3 && parts[1] === "items" && req.method === "PUT") {
      const itemKey = parts[2];
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || "{}");
      } catch {
        send(res, 400, { error: "Invalid JSON" });
        return true;
      }
      if (typeof payload.met !== "boolean") {
        send(res, 400, { error: "Body must include boolean 'met'" });
        return true;
      }
      if (!existsStmt.get(listKey, itemKey)) {
        send(res, 404, { error: "Item not found" });
        return true;
      }
      setStmt.run(payload.met ? 1 : 0, payload.met ? new Date().toISOString() : null, listKey, itemKey);
      send(res, 200, state(listKey));
      return true;
    }
    send(res, 404, { error: "Not found" });
    return true;
  };
};
