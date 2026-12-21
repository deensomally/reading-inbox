import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Catalog } from "../../service/catalog.ts";
import { setup } from "../../service/replica-log.ts";

const [path, role] = process.argv.slice(2);
if (!path || !(role === "home" || role === "laptop"))
  throw Error("Expected a new scratch directory and a role.");
// Refuse even an empty existing directory. Never seed a real installation.
mkdirSync(path);
const db = new Catalog(join(path, "feeds.sqlite"));
try {
  setup(db, { role, owner: "local", host: "desk.example.ts.net" });
  db.db.exec("INSERT INTO beta_preferences VALUES ('local',0,25,0,'test',0)");
} finally {
  db.close();
}
