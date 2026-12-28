import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { PassThrough } from "stream";
import archiver from "archiver";
import { NextApiRequest, NextApiResponse } from "next";
import handler from "~/pages/api/mkworld/config";
import { prisma } from "~/server/db";
import { updateLocalConf } from "~/utils/planet";

const mockZtFolder = fs.mkdtempSync(path.join(os.tmpdir(), "ztnet-mkworld-"));

jest.mock("~/lib/authSession", () => ({
	getActiveSession: jest.fn().mockResolvedValue({ user: { id: "1", role: "ADMIN" } }),
}));

jest.mock("~/server/db", () => ({
	prisma: {
		planet: { upsert: jest.fn() },
		$disconnect: jest.fn(),
	},
}));

jest.mock("~/server/api/services/twoFactorPolicyService", () => ({
	isTwoFactorSetupRequired: jest.fn().mockResolvedValue(false),
}));

jest.mock("~/utils/ztApi", () => ({
	get ZT_FOLDER() {
		return mockZtFolder;
	},
}));

jest.mock("~/utils/planet", () => ({ updateLocalConf: jest.fn() }));

jest.mock("child_process", () => ({
	...jest.requireActual("child_process"),
	execSync: jest.fn(),
}));

const worldConfig = {
	rootNodes: [{ comments: "root", identity: "abc:0:def", endpoints: ["10.0.0.1/9994"] }],
	signing: ["previous.c25519", "current.c25519"],
	output: "planet.custom",
	plID: 5,
	plBirth: 1700000000000,
	plRecommend: false,
};
const worldDir = path.join(mockZtFolder, "zt-mkworld");

const importZip = async (files: Record<string, string | Buffer>) => {
	const archive = archiver("zip");
	const chunks: Buffer[] = [];
	archive.on("data", (chunk) => chunks.push(chunk));
	for (const [name, content] of Object.entries(files)) archive.append(content, { name });
	await archive.finalize();

	const body = Buffer.concat([
		Buffer.from(
			'--x\r\nContent-Disposition: form-data; name="file"; filename="world.zip"\r\nContent-Type: application/zip\r\n\r\n',
		),
		...chunks,
		Buffer.from("\r\n--x--\r\n"),
	]);
	const req = Object.assign(new PassThrough(), {
		method: "POST",
		headers: {
			"content-type": "multipart/form-data; boundary=x",
			"content-length": `${body.length}`,
		},
	});
	const res = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn().mockReturnThis(),
	};
	const done = handler(
		req as unknown as NextApiRequest,
		res as unknown as NextApiResponse,
	);
	req.end(body);
	await done;
	return res;
};

describe("/api/mkworld/config import", () => {
	const run = execSync as unknown as jest.Mock;
	const upsert = prisma.planet.upsert as unknown as jest.Mock;
	const key = Buffer.alloc(128, 7);

	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		fs.rmSync(worldDir, { recursive: true, force: true });
		fs.rmSync(path.join(mockZtFolder, "planet"), { force: true });
		run.mockImplementation(() => {
			fs.writeFileSync(path.join(worldDir, "planet.custom"), "new planet");
		});
	});

	afterAll(() => {
		jest.restoreAllMocks();
		fs.rmSync(mockZtFolder, { recursive: true, force: true });
	});

	it("saves the planet once and keeps the shared database connection open", async () => {
		const res = await importZip({
			"mkworld.config.json": JSON.stringify(worldConfig),
			"current.c25519": key,
			"previous.c25519": key,
		});

		expect(res.status.mock.calls).toEqual([[200]]);
		expect(res.json).toHaveBeenCalledTimes(1);
		expect(upsert).toHaveBeenCalledTimes(1);
		expect(updateLocalConf).toHaveBeenCalledWith([9994]);
		expect(prisma.$disconnect).not.toHaveBeenCalled();
		expect(fs.readFileSync(path.join(mockZtFolder, "planet"), "utf8")).toBe("new planet");
	});

	it("has the config and both keys complete on disk before ztmkworld runs", async () => {
		const seen: Record<string, Buffer> = {};
		run.mockImplementation(() => {
			for (const name of fs.readdirSync(worldDir)) {
				seen[name] = fs.readFileSync(path.join(worldDir, name));
			}
			fs.writeFileSync(path.join(worldDir, "planet.custom"), "new planet");
		});
		const config = JSON.stringify({ ...worldConfig, note: "x".repeat(300_000) });

		await importZip({
			"mkworld.config.json": config,
			"current.c25519": key,
			"previous.c25519": key,
		});

		expect(seen["mkworld.config.json"].toString()).toBe(config);
		expect(seen["current.c25519"]).toEqual(key);
		expect(seen["previous.c25519"]).toEqual(key);
	});

	it.each([
		["broken JSON", "{"],
		["a config without root nodes", JSON.stringify({ ...worldConfig, rootNodes: [] })],
	])("rejects %s without changing anything", async (_name, config) => {
		const res = await importZip({ "mkworld.config.json": config, "current.c25519": key });

		expect(res.status.mock.calls).toEqual([[400]]);
		expect(run).not.toHaveBeenCalled();
		expect(upsert).not.toHaveBeenCalled();
		expect(fs.existsSync(worldDir)).toBe(false);
	});

	it("answers once and leaves the planet and database alone when ztmkworld fails", async () => {
		run.mockImplementation(() => {
			throw new Error("invalid data");
		});

		const res = await importZip({ "mkworld.config.json": JSON.stringify(worldConfig) });

		expect(res.status.mock.calls).toEqual([[400]]);
		expect(res.json).toHaveBeenCalledWith({ error: "Error running ztmkworld" });
		expect(upsert).not.toHaveBeenCalled();
		expect(updateLocalConf).not.toHaveBeenCalled();
		expect(fs.existsSync(path.join(mockZtFolder, "planet"))).toBe(false);
	});
});
