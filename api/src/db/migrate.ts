import { migrate } from "drizzle-orm/mysql2/migrator";
import { db, setDbQueryTimeout } from "./client";
import path from "path";

const migrationsFolder = path.join(import.meta.dir, "migrations");

// Schema changes on big tables can run long; don't cut them off.
setDbQueryTimeout(0);

console.log("Running DB migrations from:", migrationsFolder);

await migrate(db, { migrationsFolder });

console.log("Migrations complete.");
process.exit(0);
