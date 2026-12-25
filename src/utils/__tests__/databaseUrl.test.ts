import { parseDatabaseUrl } from "../databaseUrl";

describe("parseDatabaseUrl", () => {
	it("splits a plain connection URL and drops the query", () => {
		expect(
			parseDatabaseUrl("postgresql://zt:secret@db:5433/ztnet?schema=public"),
		).toEqual({
			host: "db",
			port: "5433",
			username: "zt",
			password: "secret",
			database: "ztnet",
		});
	});

	it("falls back to the default port", () => {
		expect(parseDatabaseUrl("postgresql://zt:secret@db/ztnet").port).toBe("5432");
	});

	it("decodes the user, password and database name", () => {
		const parts = ["us@r", "p@:/#?% $'\"\\æ", "my db"];
		const [user, password, database] = parts.map(encodeURIComponent);
		expect(
			parseDatabaseUrl(`postgresql://${user}:${password}@db:5432/${database}`),
		).toMatchObject({ username: parts[0], password: parts[1], database: parts[2] });
	});

	it.each(["100%", "p@100%", "%zz", "%ff"])(
		"does not throw on the unencoded password %s",
		(password) => {
			expect(parseDatabaseUrl(`postgresql://zt:${password}@db/ztnet`).password).toBe(
				password,
			);
		},
	);
});
