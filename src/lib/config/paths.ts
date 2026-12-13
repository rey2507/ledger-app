import "server-only";

import path from "node:path";

/**
 * Where the ledger, its backups and the uploaded evidence live.
 *
 * Nothing else in the application should build one of these paths by hand. A
 * hosted deployment mounts a single persistent volume and points
 * `KHATA_DATA_DIR` at it; the tests point the three variables at a temporary
 * directory instead. Every value is resolved against the process working
 * directory, so a relative setting stays predictable.
 *
 *   KHATA_DATA_DIR    root for everything below (default: <cwd>/data)
 *   KHATA_DB_PATH     the SQLite file (default: <data>/ledger.db)
 *   KHATA_BACKUP_DIR  pre-migration and operator backups (default: <data>/backups)
 *   KHATA_UPLOAD_DIR  evidence files, partitioned by business (default: <data>/uploads)
 */
function configured(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

export function dataDir(cwd: string = process.cwd()): string {
  const directory = configured("KHATA_DATA_DIR");
  return directory ? path.resolve(cwd, directory) : path.join(cwd, "data");
}

export function resolveDbPath(cwd: string = process.cwd()): string {
  const file = configured("KHATA_DB_PATH");
  return file ? path.resolve(cwd, file) : path.join(dataDir(cwd), "ledger.db");
}

export function backupDir(cwd: string = process.cwd()): string {
  const directory = configured("KHATA_BACKUP_DIR");
  if (directory) return path.resolve(cwd, directory);
  // Beside the ledger it protects, not beside the working directory: a process
  // pointed at a database elsewhere (the test harness, a restore drill) must not
  // scatter backups into whatever directory it happens to run from.
  return path.join(path.dirname(resolveDbPath(cwd)), "backups");
}

export function uploadRoot(cwd: string = process.cwd()): string {
  const directory = configured("KHATA_UPLOAD_DIR");
  return directory ? path.resolve(cwd, directory) : path.join(dataDir(cwd), "uploads");
}

/**
 * First-run credentials sit beside the database, which is the one directory a
 * deployment must make durable. Never inside the build output.
 */
export function credentialsFile(cwd: string = process.cwd()): string {
  return path.join(path.dirname(resolveDbPath(cwd)), "initial-credentials.txt");
}

export function describePaths(cwd: string = process.cwd()): {
  dataDir: string;
  dbPath: string;
  backupDir: string;
  uploadDir: string;
} {
  return {
    dataDir: dataDir(cwd),
    dbPath: resolveDbPath(cwd),
    backupDir: backupDir(cwd),
    uploadDir: uploadRoot(cwd),
  };
}
