import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { parseDatabaseUrl } from "./databaseUrl";

// The dump drops only what it contains. Tables added by a later version keep
// references to the old ones and would stop it, so everything is dropped first.
const DROP_CURRENT_TABLES = `DO $$
DECLARE item record;
BEGIN
	FOR item IN SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' LOOP
		EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', item.name);
	END LOOP;
	FOR item IN SELECT typname AS name FROM pg_type
		WHERE typnamespace = 'public'::regnamespace AND typtype = 'e' LOOP
		EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', item.name);
	END LOOP;
END $$`;

/**
 * Prepares the lines of a dump outside its COPY data:
 * - pg_dump's own \restrict is removed, because the restore sets it already
 * - owners, privileges, extensions and settings may name a role or a parameter
 *   that this server does not have. They give a warning and do not stop the restore.
 */
const PREPARE_DUMP = String.raw`/^COPY .* FROM stdin;$/,/^\\\.$/!{
/^\\(un)?restrict /d
s/^((ALTER .* OWNER TO|ALTER DEFAULT PRIVILEGES|GRANT|REVOKE|(CREATE|DROP|COMMENT ON) EXTENSION|SET transaction_timeout) .*;)$/DO $ztnet$ BEGIN \1 EXCEPTION WHEN undefined_object OR insufficient_privilege THEN RAISE WARNING '%', SQLERRM; END $ztnet$;/
}`;

/**
 * Replace the current database with the content of a pg_dump file. It runs in one
 * transaction: after any error the current data stays as it was and this throws.
 */
export function restoreDatabaseDump(dumpPath: string, databaseUrl: string): void {
	const { host, port, username, password, database } = parseDatabaseUrl(databaseUrl);
	const preparedPath = `${dumpPath}.prepared`;

	const preparedFd = fs.openSync(preparedPath, "w");
	try {
		execFileSync("sed", ["-E", PREPARE_DUMP, dumpPath], {
			// Bytes, not characters, so the data passes through unchanged
			env: { ...process.env, LC_ALL: "C" },
			stdio: ["ignore", preparedFd, "inherit"],
		});
	} finally {
		fs.closeSync(preparedFd);
	}

	// Run without a shell and feed the dump via stdin, so connection
	// values with special characters cannot break the command.
	const sqlFd = fs.openSync(preparedPath, "r");
	try {
		execFileSync(
			"psql",
			[
				"-h",
				host,
				"-p",
				port,
				"-U",
				username,
				"-d",
				database,
				"-v",
				"ON_ERROR_STOP=1",
				"--single-transaction",
				"-c",
				DROP_CURRENT_TABLES,
				// A dump holds only SQL and COPY data
				"-c",
				`\\restrict ${crypto.randomBytes(32).toString("hex")}`,
				"-f",
				"-",
				// Fails, and so keeps the current data, when the file was not a ZTNET dump
				"-c",
				'SELECT 1 FROM public."User" LIMIT 1',
			],
			{
				env: { ...process.env, PGPASSWORD: password },
				stdio: [sqlFd, "ignore", "pipe"],
			},
		);
	} catch (error) {
		const output = error.stderr?.toString() || error.message;
		console.error(output);
		const reason = output.match(/(?:ERROR|FATAL): .*/)?.[0] ?? "see the server log";
		throw new Error(`The database was not changed. ${reason}`);
	} finally {
		fs.closeSync(sqlFd);
	}
}
