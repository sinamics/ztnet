import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "dotenv";
import { parseDatabaseUrl } from "../databaseUrl";

const script = path.resolve(__dirname, "../../../init-db.sh");

describe("init-db.sh", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "ztnet-init-db-"));
		// Stand-ins for the database clients. psql records the password it was given.
		const psql = '#!/bin/bash\nprintf %s "$PGPASSWORD" > psql-password\n';
		fs.writeFileSync(path.join(dir, "psql"), psql, { mode: 0o755 });
		fs.writeFileSync(path.join(dir, "prisma"), "#!/bin/bash\n", { mode: 0o755 });
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it.each(["postgres", "p@ss", "a:b/c", "a#b?c", "100%", "x%40y", "a$HOME", "a b'\"\\"])(
		"uses the password %s unchanged for the check and the app",
		(password) => {
			execFileSync("bash", [script, "true"], {
				cwd: dir,
				stdio: "pipe",
				env: {
					...process.env,
					PATH: `${dir}:${process.env.PATH}`,
					POSTGRES_HOST: "db",
					POSTGRES_PORT: "5432",
					POSTGRES_USER: "us@r",
					POSTGRES_PASSWORD: password,
					POSTGRES_DB: "ztnet",
				},
			});

			expect(fs.readFileSync(path.join(dir, "psql-password"), "utf8")).toBe(password);

			const { DATABASE_URL } = parse(fs.readFileSync(path.join(dir, ".env")));
			// dotenv expands "$NAME" when Next.js loads the file, so none may be left.
			expect(DATABASE_URL).not.toContain("$");
			expect(parseDatabaseUrl(DATABASE_URL)).toEqual({
				host: "db",
				port: "5432",
				username: "us@r",
				password,
				database: "ztnet",
			});
		},
	);
});
