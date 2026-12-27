import fs from "node:fs";
import path from "node:path";

/**
 * Restores up to v0.8.10 copied the whole backup into the ZeroTier folder.
 * These are the entries they left there; ZeroTier has no files with these names.
 */
const LEFTOVERS = ["database_dump.sql", "backup_metadata.json", "zerotier"];

/**
 * Removes them from a copy of the ZeroTier folder, so they do not end up in a
 * new backup or come back when an older backup is restored.
 */
export const removeBackupLeftovers = (zerotierCopy: string) => {
	for (const name of LEFTOVERS) {
		fs.rmSync(path.join(zerotierCopy, name), { recursive: true, force: true });
	}
};
