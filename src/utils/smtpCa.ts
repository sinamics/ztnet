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

interface DerElement {
	tag: number;
	start: number;
	end: number;
}

function readDer(der: Buffer, offset: number): DerElement {
	const first = der[offset + 1];
	let length = first;
	let start = offset + 2;
	// Long form: the low bits give how many bytes hold the length
	if (first & 0x80) {
		length = 0;
		for (let i = 0; i < (first & 0x7f); i++) length = length * 256 + der[start + i];
		start += first & 0x7f;
	}
	return { tag: der[offset], start, end: start + length };
}

function readChildren(der: Buffer, parent: DerElement): DerElement[] {
	const children: DerElement[] = [];
	for (let offset = parent.start; offset < parent.end; ) {
		const child = readDer(der, offset);
		children.push(child);
		offset = child.end;
	}
	return children;
}

const KEY_USAGE_OID = Buffer.from([0x55, 0x1d, 0x0f]); // 2.5.29.15
const KEY_CERT_SIGN = 0x04; // bit 5 of the first Key Usage byte

/**
 * Whether Key Usage allows signing certificates, which tells a CA made on purpose
 * from a server certificate made with plain `openssl req -x509`. Node has no API
 * for Key Usage, its `keyUsage` is the extended key usage.
 */
function allowsCertificateSign(certificate: X509Certificate): boolean {
	const der = certificate.raw;
	const tbs = readDer(der, readDer(der, 0).start);
	// Extensions are the optional [3] field of the TBSCertificate
	const extensions = readChildren(der, tbs).find((field) => field.tag === 0xa3);
	if (!extensions) return false;

	for (const extension of readChildren(der, readDer(der, extensions.start))) {
		const [oid, ...rest] = readChildren(der, extension);
		if (oid.tag !== 0x06 || !der.subarray(oid.start, oid.end).equals(KEY_USAGE_OID)) {
			continue;
		}
		// The value is a BIT STRING wrapped in an OCTET STRING, after an optional
		// critical flag. Its first byte counts the unused bits
		const bits = readDer(der, rest[rest.length - 1].start);
		return bits.end - bits.start > 1 && (der[bits.start + 1] & KEY_CERT_SIGN) !== 0;
	}
	return false;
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
		// Without a SAN a CA can't be told apart from a self signed server certificate,
		// unless its Key Usage says it signs certificates
		const mayNameHost =
			!namesHosts &&
			isSelfSigned(certificate) &&
			!allowsCertificateSign(certificate) &&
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
