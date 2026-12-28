import path from "node:path";

/**
 * Full path of a backup file. Backups are plain files in the backup folder:
 * spaces and other special characters in the name are fine, folders are not.
 */
export const getBackupPath = (backupDir: string, fileName: string): string => {
	if (!fileName || fileName === "." || fileName === ".." || /[/\\\0]/.test(fileName)) {
		throw new Error("Invalid file name");
	}
	return path.join(backupDir, fileName);
};
