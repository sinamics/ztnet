import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import tls from "node:tls";

export const SMTP_CA_MAX_LENGTH = 65536;

const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

export interface SmtpCaCertificateInfo {
	subject: string;
	issuer: string;
	validTo: string;
	fingerprint256: string;
	expired: boolean;
	// No chain to a self signed certificate among the saved and default ones
	needsIssuer: boolean;
	// Does not name the configured SMTP host. "possible" for a self signed CA whose
	// Common Name looks like a host, as plain `openssl req -x509` makes them
	hostMismatch: "certain" | "possible" | null;
}

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

// Single labels count too, internal networks often use names like `mailserver`
function looksLikeHost(name: string): boolean {
	return (
		isIP(name) !== 0 ||
		(name.length <= 253 && name.split(".").every((label) => HOST_LABEL.test(label)))
	);
}

function getCommonNames(certificate: X509Certificate): string[] {
	return certificate.subject
		.split("\n")
		.filter((line) => line.startsWith("CN="))
		.map((line) => line.slice(3));
}

function isSelfSigned(certificate: X509Certificate): boolean {
	return (
		certificate.subject === certificate.issuer &&
		certificate.verify(certificate.publicKey)
	);
}

function readCertificates(pem: string): X509Certificate[] {
	return (pem.match(CERTIFICATE_BLOCK) ?? []).map((block) => new X509Certificate(block));
}

/**
 * Validates PEM text typed in by the admin and returns only the certificate blocks.
 * Throws with a message that is safe to show, it never echoes the input.
 */
export function normalizeSmtpCaCertificate(input: string): string {
	if (input.includes("PRIVATE KEY")) {
		throw new Error(
			"The input contains a private key. Paste only the certificate, never the key.",
		);
	}

	let certificates: X509Certificate[];
	try {
		certificates = readCertificates(input);
	} catch {
		throw new Error("The certificate could not be read. Check that it is complete.");
	}

	if (certificates.length === 0) {
		throw new Error("No PEM certificate found. It starts with BEGIN CERTIFICATE.");
	}

	return certificates.map((certificate) => certificate.toString()).join("");
}

function getDefaultCertificates(): readonly string[] {
	// getCACertificates needs Node 22.15, the standalone installer still uses Node 20
	return tls.getCACertificates?.("default") ?? tls.rootCertificates;
}

/**
 * Follows the issuers of a certificate until a self signed one. Every matching issuer
 * is tried, because a cross signed CA can lead to a dead end.
 */
function reachesRoot(
	certificate: X509Certificate,
	candidates: X509Certificate[],
	visited = new Set<string>(),
): boolean {
	if (isSelfSigned(certificate)) return true;

	visited.add(certificate.fingerprint256);

	return candidates.some(
		(issuer) =>
			!visited.has(issuer.fingerprint256) &&
			certificate.checkIssued(issuer) &&
			certificate.verify(issuer.publicKey) &&
			reachesRoot(issuer, candidates, visited),
	);
}

/**
 * The list to hand to TLS. `ca` replaces the default list, so the defaults have to
 * be passed next to the custom certificate.
 */
export function getSmtpTrustedCertificates(custom: string): string[] {
	return [...getDefaultCertificates(), custom];
}

export function describeSmtpCaCertificate(
	pem: string | null | undefined,
	smtpHost: string | null | undefined,
): SmtpCaCertificateInfo[] {
	if (!pem) return [];

	let certificates: X509Certificate[];
	try {
		certificates = readCertificates(pem);
	} catch {
		// A damaged row must not take down the admin pages
		return [];
	}

	const candidates = [
		...certificates,
		...getDefaultCertificates().map((root) => new X509Certificate(root)),
	];

	return certificates.map((certificate) => {
		// A CA without alternative names normally does not name a host. Any other
		// certificate does, if only in its Common Name, which checkHost falls back to
		const namesHosts = Boolean(certificate.subjectAltName) || !certificate.ca;
		// Without a SAN the CA can't be told apart from a self signed server certificate
		const mayNameHost =
			!namesHosts &&
			isSelfSigned(certificate) &&
			getCommonNames(certificate).some(looksLikeHost);
		const matchesHost =
			smtpHost && isIP(smtpHost)
				? certificate.checkIP(smtpHost)
				: certificate.checkHost(smtpHost ?? "");

		let hostMismatch: SmtpCaCertificateInfo["hostMismatch"] = null;
		if (smtpHost && !matchesHost && namesHosts) hostMismatch = "certain";
		if (smtpHost && !matchesHost && mayNameHost) hostMismatch = "possible";

		return {
			subject: certificate.subject.replace(/\n/g, ", "),
			issuer: certificate.issuer.replace(/\n/g, ", "),
			validTo: new Date(certificate.validTo).toISOString(),
			fingerprint256: certificate.fingerprint256,
			expired: new Date(certificate.validTo).getTime() < Date.now(),
			needsIssuer: !reachesRoot(certificate, candidates),
			hostMismatch,
		};
	});
}
