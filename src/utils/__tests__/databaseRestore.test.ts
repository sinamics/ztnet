/**
 * Restoring a database dump. psql is replaced: the test looks at how it is called
 * and what it reads. The dump itself is prepared with the real sed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const mockPsql = jest.fn();
let mockHelp: string;
jest.mock("node:child_process", () => {
	const actual = jest.requireActual("node:child_process");
	return {
		...actual,
		execFileSync: (file: string, args: string[], options: { stdio: number[] }) => {
			if (file !== "psql") return actual.execFileSync(file, args, options);
			if (args[0] === "--help=commands") return Buffer.from(mockHelp);
			return mockPsql(args, jest.requireActual("node:fs").readFileSync(options.stdio[0]));
		},
	};
});

import { restoreDatabaseDump } from "../databaseRestore";

const url = "postgresql://ztnet:secret@db:5433/ztnet?schema=public";
let dir: string;

const restore = (dump: string | Buffer) => {
	const file = path.join(dir, "database_dump.sql");
	fs.writeFileSync(file, dump);
	restoreDatabaseDump(file, url);
	const [args, input] = mockPsql.mock.calls[0] as [string[], Buffer];
	return { args, input };
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "ztnet-db-restore-"));
	mockPsql.mockReset();
	mockHelp = "  \\restrict RESTRICT_KEY\n";
});

afterEach(() => {
	jest.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("restoreDatabaseDump", () => {
	it("stops at the first error and restores all or nothing", () => {
		const { args } = restore("SELECT 1;\n");

		expect(args[args.indexOf("ON_ERROR_STOP=1") - 1]).toBe("-v");
		const commands = args.filter((_, i) => args[i - 1] === "-c");
		expect(commands[0]).toBe("BEGIN");
		expect(commands.at(-1)).toBe("COMMIT");
		// Older psql versions commit after some errors with this option
		expect(args).not.toContain("--single-transaction");
	});

	it("restores with a psql that does not know restrict", () => {
		mockHelp = "  \\q  quit psql\n";
		const { args } = restore("SELECT 1;\n");

		expect(args.some((arg) => arg.includes("restrict"))).toBe(false);
		expect(args).toContain("COMMIT");
	});

	it("drops the current tables, then restricts psql, then reads the dump", () => {
		const { args } = restore("SELECT 1;\n");

		const drop = args.findIndex((arg) => arg.includes("DROP TABLE IF EXISTS"));
		const restrict = args.findIndex((arg) => /^\\restrict [0-9a-f]{64}$/.test(arg));
		const dump = args.indexOf("-f");
		const check = args.findIndex((arg) => arg.includes('FROM public."User"'));
		expect(drop).toBeGreaterThan(0);
		expect(restrict).toBeGreaterThan(drop);
		expect(dump).toBeGreaterThan(restrict);
		expect(check).toBeGreaterThan(dump);
	});

	it("lets owners, privileges and extensions fail, but nothing else", () => {
		const optional = [
			'ALTER TABLE public."User" OWNER TO old_owner;',
			"GRANT ALL ON SCHEMA public TO old_owner;",
			"COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';",
			"COMMENT ON SCHEMA public IS '';",
			"SET transaction_timeout = 0;",
		];
		const required = 'CREATE TABLE public."User" (';
		const lines = restore(`${[...optional, required].join("\n")}\n`)
			.input.toString()
			.split("\n");

		optional.forEach((statement, i) => {
			expect(lines[i]).toBe(
				`DO $ztnet$ BEGIN ${statement} EXCEPTION WHEN undefined_object OR insufficient_privilege THEN RAISE WARNING '%', SQLERRM; END $ztnet$;`,
			);
		});
		expect(lines[optional.length]).toBe(required);
	});

	it("removes the restrict lines of the dump and leaves the data as it is", () => {
		const data = Buffer.concat([
			Buffer.from(
				'COPY public."User" (id, name) FROM stdin;\n' +
					"GRANT ALL ON x TO y;\n\\\\restrict abc\tname\r\u2028\n",
			),
			Buffer.from([0xff, 0x0a]),
			Buffer.from("\\.\n"),
		]);
		const { input } = restore(
			Buffer.concat([
				Buffer.from("\\restrict abc\n"),
				data,
				Buffer.from("\\unrestrict abc\n"),
			]),
		);

		expect(input.equals(data)).toBe(true);
	});

	it("reports a failed restore without the command line", () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => {});
		const stderr = 'psql:<stdin>:7: ERROR:  relation "network" already exists\n';
		mockPsql.mockImplementation(() => {
			throw Object.assign(new Error("Command failed: psql -h db"), {
				stderr: Buffer.from(stderr),
			});
		});

		expect(() => restore("SELECT 1;\n")).toThrow(
			/^The database was not changed\. ERROR: {2}relation "network" already exists$/,
		);
		expect(log).toHaveBeenCalledWith(stderr);
	});
});
