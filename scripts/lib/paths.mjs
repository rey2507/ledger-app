/**
 * Runtime paths for the operator scripts.
 *
 * Must stay in step with src/lib/config/paths.ts — the scripts and the server
 * have to agree on where the ledger, its backups and the evidence files live,
 * or a backup would quietly capture the wrong directory.
 */
import path from "node:path";

function configured(name) {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

export function dataDir(cwd = process.cwd()) {
  const configuredDir = configured("KHATA_DATA_DIR");
  return configuredDir ? path.resolve(cwd, configuredDir) : path.join(cwd, "data");
}

export function dbPath(cwd = process.cwd()) {
  const configuredPath = configured("KHATA_DB_PATH");
  return configuredPath ? path.resolve(cwd, configuredPath) : path.join(dataDir(cwd), "ledger.db");
}

export function uploadDir(cwd = process.cwd()) {
  const configuredDir = configured("KHATA_UPLOAD_DIR");
  return configuredDir ? path.resolve(cwd, configuredDir) : path.join(dataDir(cwd), "uploads");
}

export function backupDir(cwd = process.cwd()) {
  const configuredDir = configured("KHATA_BACKUP_DIR");
  if (configuredDir) return path.resolve(cwd, configuredDir);
  // Beside the ledger, matching src/lib/config/paths.ts.
  return path.join(path.dirname(dbPath(cwd)), "backups");
}

export function describePaths(cwd = process.cwd()) {
  return {
    dataDir: dataDir(cwd),
    dbPath: dbPath(cwd),
    uploadDir: uploadDir(cwd),
    backupDir: backupDir(cwd),
  };
}
