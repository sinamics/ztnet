interface DatabaseConnection {
	host: string;
	port: string;
	username: string;
	password: string;
	database: string;
}

/**
 * Decode one part of a connection URL. A "%" that does not start an escape is
 * kept as is, because Prisma accepts it too and decodeURIComponent would throw.
 */
function decodePart(value: string): string {
	try {
		return decodeURIComponent(value.replace(/%(?![0-9a-f]{2})/gi, "%25"));
	} catch {
		return value;
	}
}

/**
 * Split a PostgreSQL connection URL into the plain values that psql and pg_dump
 * expect. URL keeps credentials and path percent-encoded, so they are decoded here.
 */
export function parseDatabaseUrl(databaseUrl: string): DatabaseConnection {
	const url = new URL(databaseUrl);
	return {
		host: url.hostname,
		port: url.port || "5432",
		username: decodePart(url.username),
		password: decodePart(url.password),
		database: decodePart(url.pathname.slice(1)),
	};
}
