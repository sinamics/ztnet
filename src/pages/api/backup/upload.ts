import fs from "node:fs";
import path from "node:path";
import formidable from "formidable";
import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "~/lib/adminApiRoute";
import { getBackupPath } from "~/utils/backupPath";

const MAX_BACKUP_SIZE = 2 * 1024 ** 3;

// The file is written to disk as it arrives. Through tRPC it would have to fit in
// the 1 MB that Next.js allows for a parsed request body.
export const config = {
	api: {
		bodyParser: false,
	},
};

/** Saves an uploaded backup in the backup folder, from where it can be restored. */
export default async (req: NextApiRequest, res: NextApiResponse) => {
	if (!(await requireAdmin(req, res))) return;

	if (req.method !== "POST") {
		res.setHeader("Allow", "POST");
		return res.status(405).json({ error: "Method not allowed" });
	}

	const backupDir = path.join(process.cwd(), "tmp", "backups");
	// Same disk as the backup folder, so a complete file is moved there in one step
	const uploadDir = path.join(backupDir, "temp");
	let uploadedPath: string | undefined;

	try {
		fs.mkdirSync(uploadDir, { recursive: true });
		const [fields, files] = await formidable({
			uploadDir,
			maxFiles: 1,
			maxFileSize: MAX_BACKUP_SIZE,
		}).parse(req);
		uploadedPath = files.file?.[0]?.filepath;
		const fileName = fields.fileName?.[0];

		if (!uploadedPath || !fileName?.endsWith(".tar.gz")) {
			return res
				.status(400)
				.json({ error: "Please select a valid .tar.gz backup file." });
		}

		fs.renameSync(uploadedPath, getBackupPath(backupDir, fileName));
		return res.status(200).json({ fileName });
	} catch (error) {
		console.error("Backup upload failed:", error);
		const status = (error as { httpCode?: number }).httpCode ?? 400;
		return res
			.status(status)
			.json({ error: `Upload failed: ${(error as Error).message}` });
	} finally {
		if (uploadedPath) fs.rmSync(uploadedPath, { force: true });
	}
};
