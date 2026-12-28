/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { NextApiRequest, NextApiResponse } from "next";
import { getActiveSession } from "~/lib/authSession";
import handler, { config } from "~/pages/api/backup/upload";

jest.mock("~/lib/authSession", () => ({ getActiveSession: jest.fn() }));
jest.mock("~/server/api/services/twoFactorPolicyService", () => ({
	isTwoFactorSetupRequired: jest.fn().mockResolvedValue(false),
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ztnet-upload-"));
const backupDir = path.join(root, "tmp", "backups");

const upload = async (fileName: string, content: Buffer) => {
	const body = Buffer.concat([
		Buffer.from(
			`--x\r\nContent-Disposition: form-data; name="fileName"\r\n\r\n${fileName}\r\n--x\r\nContent-Disposition: form-data; name="file"; filename="b.tar.gz"\r\nContent-Type: application/gzip\r\n\r\n`,
		),
		content,
		Buffer.from("\r\n--x--\r\n"),
	]);
	const req = Object.assign(new PassThrough(), {
		method: "POST",
		headers: {
			"content-type": "multipart/form-data; boundary=x",
			"content-length": `${body.length}`,
		},
	});
	req.end(body);
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn(),
		setHeader: jest.fn(),
	};
	await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
	return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

const savedFiles = () =>
	fs
		.readdirSync(backupDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => entry.name);

describe("/api/backup/upload", () => {
	beforeEach(() => {
		fs.rmSync(backupDir, { recursive: true, force: true });
		jest.spyOn(process, "cwd").mockReturnValue(root);
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		(getActiveSession as jest.Mock).mockResolvedValue({
			user: { id: "1", role: "ADMIN" },
		});
	});

	afterEach(() => jest.restoreAllMocks());
	afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

	it("saves a backup larger than the 1 MB Next.js allows for a parsed body", async () => {
		const content = Buffer.alloc(3 * 1024 * 1024, "z");

		const { status } = await upload('Før "jul".tar.gz', content);

		expect(config.api.bodyParser).toBe(false);
		expect(status).toBe(200);
		expect(savedFiles()).toEqual(['Før "jul".tar.gz']);
		expect(
			fs.readFileSync(path.join(backupDir, 'Før "jul".tar.gz')).equals(content),
		).toBe(true);
	});

	it.each(["../b.tar.gz", "b.zip", ""])(
		"refuses the name %p and keeps nothing",
		async (name) => {
			const { status, body } = await upload(name, Buffer.from("backup"));

			expect(status).toBe(400);
			expect(body.error).toBeTruthy();
			expect(savedFiles()).toEqual([]);
		},
	);

	it.each([
		[null, 401],
		[{ user: { id: "2", role: "USER" } }, 403],
		[{ user: { id: "1", role: "ADMIN", requestChangePassword: true } }, 403],
	])("is for admins only (%j)", async (session, expected) => {
		(getActiveSession as jest.Mock).mockResolvedValue(session);

		const { status } = await upload("b.tar.gz", Buffer.from("backup"));

		expect(status).toBe(expected);
		expect(fs.existsSync(backupDir)).toBe(false);
	});
});
