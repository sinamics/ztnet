/**
 * Backing up and restoring the ZeroTier folder in Docker. The restored folder
 * may hold only ZeroTier's own files, not the rest of the backup.
 * Uses real files in a temp dir; the docker commands, waits and chown are skipped.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ztnet-zt-folder-"));

jest.mock("node:child_process", () => {
	const actual = jest.requireActual("node:child_process");
	return {
		...actual,
		execSync: (command: string, options: object) => {
			if (/^(docker|chown|sync)/.test(command)) return "";
			return actual.execSync(command, options);
		},
	};
});
jest.mock("~/utils/docker", () => ({ isRunningInDocker: () => true }));
jest.mock("~/utils/global", () => ({ globalSiteVersion: "v0.8.10" }));
jest.mock("~/utils/rateLimit", () => () => ({
	check: jest.fn().mockResolvedValue(true),
}));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/utils/ztApi", () => ({
	get ZT_FOLDER() {
		return `${mockRoot}/zt`;
	},
	ping_api: jest.fn(),
	clearCentralCredentialsCache: jest.fn(),
}));
jest.mock("~/server/db", () => ({ prisma: {} }));

import { execFileSync } from "node:child_process";
import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const admin = () =>
	appRouter.createCaller({
		session: { user: { id: "admin", role: "ADMIN" } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: null,
		req: null,
	}).admin;

const ztFolder = path.join(mockRoot, "zt");
const backups = path.join(mockRoot, "tmp", "backups");
const ownFiles = [".hidden", "controller.d", "identity.secret"];

const write = (file: string, content = "x") => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};

const writeZerotier = (dir: string) => {
	write(path.join(dir, ".hidden"));
	write(path.join(dir, "identity.secret"), "secret");
	write(path.join(dir, "controller.d", "network", "a.json"), "{}");
};

const writeLeftovers = (dir: string) => {
	write(path.join(dir, "database_dump.sql"), "old dump");
	write(path.join(dir, "backup_metadata.json"), "{}");
	write(path.join(dir, "zerotier", "identity.secret"), "secret");
};

const makeBackup = (fileName: string, prepare?: (zerotier: string) => void) => {
	const src = fs.mkdtempSync(path.join(mockRoot, "src-"));
	write(path.join(src, "database_dump.sql"), "dump");
	write(path.join(src, "backup_metadata.json"), "{}");
	writeZerotier(path.join(src, "zerotier"));
	prepare?.(path.join(src, "zerotier"));
	fs.mkdirSync(backups, { recursive: true });
	execFileSync("tar", ["-czf", path.join(backups, fileName), "-C", src, "."]);
};

const restore = (fileName: string) =>
	admin().restoreBackup({ fileName, restoreDatabase: false, restoreZerotier: true });

beforeEach(() => {
	jest.spyOn(process, "cwd").mockReturnValue(mockRoot);
	// The restore waits for the container to stop and start
	jest.spyOn(global, "setTimeout").mockImplementation(((fn: () => void) => {
		setImmediate(fn);
		return 0;
	}) as never);
	writeZerotier(ztFolder);
});

afterEach(() => {
	jest.restoreAllMocks();
	for (const entry of fs.readdirSync(mockRoot)) {
		fs.rmSync(path.join(mockRoot, entry), { recursive: true, force: true });
	}
});

afterAll(() => fs.rmSync(mockRoot, { recursive: true, force: true }));

describe("ZeroTier folder in backup and restore", () => {
	it("restores ZeroTier's own files, hidden ones included, and nothing else", async () => {
		makeBackup("b.tar.gz");
		write(path.join(ztFolder, "stale"));

		await restore("b.tar.gz");

		expect(fs.readdirSync(ztFolder).sort()).toEqual(ownFiles);
		expect(fs.readFileSync(path.join(ztFolder, "identity.secret"), "utf8")).toBe(
			"secret",
		);
		expect(fs.existsSync(path.join(ztFolder, "controller.d", "network", "a.json"))).toBe(
			true,
		);
	});

	it("does not bring back leftovers that an older backup contains", async () => {
		makeBackup("old.tar.gz", writeLeftovers);

		await restore("old.tar.gz");

		expect(fs.readdirSync(ztFolder).sort()).toEqual(ownFiles);
	});

	it("keeps leftovers of an earlier restore out of a new backup", async () => {
		writeLeftovers(ztFolder);

		await admin().createBackup({
			includeDatabase: false,
			includeZerotier: true,
			backupName: "new",
		});

		const files = execFileSync("tar", ["-tzf", path.join(backups, "new.tar.gz")], {
			encoding: "utf8",
		});
		expect(files).toContain("./zerotier/identity.secret");
		expect(files).not.toContain("database_dump.sql");
		expect(files).not.toContain("./zerotier/backup_metadata.json");
		expect(files).not.toContain("./zerotier/zerotier");
	});
});
