import { describe, test, expect } from "@jest/globals";
import tls from "node:tls";
import {
	describeSmtpCaCertificate,
	getSmtpTrustedCertificates,
	normalizeSmtpCaCertificate,
} from "../smtpCa";

// Public certificates only, generated for these tests and valid for 100 years
const CA = `-----BEGIN CERTIFICATE-----
MIIDBzCCAe+gAwIBAgIUZdynpWGJlSAUpOjM+FujSoTgpr0wDQYJKoZIhvcNAQEL
BQAwEjEQMA4GA1UEAwwHVGVzdCBDQTAgFw0yNjEyMDcxNDE5MzZaGA8yMTI2MTEx
MzE0MTkzNlowEjEQMA4GA1UEAwwHVGVzdCBDQTCCASIwDQYJKoZIhvcNAQEBBQAD
ggEPADCCAQoCggEBAJwMkLOzBDawoD8nbhDJpn5Js6gM7oJLNEK266C8iulKzzwy
ROBj368NG7L3U4kGA5So63dM6Ftgonc7g/Aeo9j/ZMM8NSZHWA7O2V78LoX5I3xo
fI44tUR6tERyP7jEUvlQ+sUMPRgRJknzuKb2N/yzQ3Wxhb5oiOhPjynvNSBXy9bd
IugqtSQSCHvcmv43mkNFRRgNNsmlpMmvAaHWjgzYfWOFs8vEmg21jJK+Y5tY9YM1
0pMgfzF3jIeri182Z72j53f3CbkjnPzc3R+xRrDT18PCWeLsKehlpyB7KnaNAyi3
2siH2IQAbTmPoqhgNNQF0tEVcns/yuXYTzBXLF0CAwEAAaNTMFEwHQYDVR0OBBYE
FKMQo5OTPiG0TIcxEKgN34Z1Zyt+MB8GA1UdIwQYMBaAFKMQo5OTPiG0TIcxEKgN
34Z1Zyt+MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBABt3+qaF
oKXv09Bj9dkZz+WJKTZLVXkUJd/cYrppnoVHMwGaUFrWVDZard8YZip/3XS88Fdh
7Kc+pooQtsvQiqPYlUUbkooKu7M+mqqSdnqnT7J+Iqg8ue8qzeorNt58C7NtyO/M
9KhpBHgo/Ksg/LTPVRktNk9moWODfLV2MWxdV5n0/MEidtWOMH6EpDgEvsimDkJ8
ib0/xVBAjqI0grMu/On6JYfdIjfhSUbGxkCf16yDOhwnkl9sUUUfVVJTnP1RIQdQ
XrCR5jtWlMd/Fnpa+7L7ktn/Od9ijCNeCsuvwG3APY6Z07h2QxVx/l4UyBoCEMZM
4rNckg14wjhY0ew=
-----END CERTIFICATE-----
`;

// Signed by CA, names mail.test, localhost and 127.0.0.1
const SERVER = `-----BEGIN CERTIFICATE-----
MIIDKjCCAhKgAwIBAgIUUdpeviEO0In1oEnrXNmnh9Z53p4wDQYJKoZIhvcNAQEL
BQAwEjEQMA4GA1UEAwwHVGVzdCBDQTAgFw0yNjEyMDcxNDE5MzZaGA8yMTI2MTEx
MzE0MTkzNlowFDESMBAGA1UEAwwJbWFpbC50ZXN0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAtyHhkewG/2QiU0Jc0Ot54BPxaygF4qz25zJ0ZK/k62cH
L6O0ojHnxS3QJ9RGHUjXiohvWDQEzhPgArlMZRL7bmneAJ+/I2kGn8W7D6ZoOXqy
fc2j8DX3hN9Sf2+eD7B4BB68L4Y/0bOHLmOvZ3KQlwa8S5+ozfBV+lT5Kl3FuuxP
YFv8PeSHbkDKPbuYS7k5JvNCdSisKhCv+2UhNjnfSqrZHvYqcAPLkWistL9ixiUo
02K9ocf4VsyZ0do/3K6l9n+Qd0ttsGMC+VR8pyz6KQUSv/kGW+fmivN1sVWxAwdg
XT4aPxLaGkyCYuV+YnPR87SLDYV+5Ga9YR0dWuAYdwIDAQABo3QwcjAlBgNVHREE
HjAcggltYWlsLnRlc3SCCWxvY2FsaG9zdIcEfwAAATAJBgNVHRMEAjAAMB0GA1Ud
DgQWBBQdb4o4MU/aUUQKCKLDM+QYV7NgDDAfBgNVHSMEGDAWgBSjEKOTkz4htEyH
MRCoDd+GdWcrfjANBgkqhkiG9w0BAQsFAAOCAQEAUZAvsAGJ91pAXzgxj4hdUdJz
MCyWhbJ5UVf98HOCh8wA437Z/au2m/9nTibz97DzcQRdxnXLnrJQfXl3rLe8akG4
fnKn1yb8BGe+5unCWCZx1rD/1QvuCHRds8BKH2Il5kEQ7D2vl9MvpAoTMk+/WbZk
+CVIl5jenpPFlY9PghJINLF+TUPl9+LwA4grdnBVN8KxOK5t7BVtrg/iK2NkvUlR
/PWxtQ+mkbjMSyXA5eikDPWVn6c47bTNuI26vK52cPNT6flVFHjXzQiEBX9DEYCR
JT53tJ5UGteavaVITm0meYQ6D6zin6SQ0JqEtEEELU8sf1FCTyr3cCnuWlMq0g==
-----END CERTIFICATE-----
`;

describe("normalizeSmtpCaCertificate", () => {
	test("keeps only the certificate blocks", () => {
		const result = normalizeSmtpCaCertificate(`some text\n${CA}\nmore\n${SERVER}`);

		expect(result).toBe(CA + SERVER);
	});

	test.each([
		["a private key", `${CA}-----BEGIN PRIVATE KEY-----`, "private key"],
		["text without a certificate", "hello", "No PEM certificate"],
		["an empty string", "", "No PEM certificate"],
		[
			"a damaged certificate",
			"-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
			"could not be read",
		],
	])("rejects %s", (_name, input, message) => {
		expect(() => normalizeSmtpCaCertificate(input)).toThrow(message);
	});
});

describe("getSmtpTrustedCertificates", () => {
	test("keeps the default CAs next to the custom one", () => {
		const result = getSmtpTrustedCertificates(CA);

		expect(result.length).toBeGreaterThan(1);
		expect(result.at(-1)).toBe(CA);
	});

	test("uses the bundled CAs where Node cannot list the defaults", () => {
		const original = tls.getCACertificates;
		Object.assign(tls, { getCACertificates: undefined });

		try {
			expect(getSmtpTrustedCertificates(CA)).toEqual([...tls.rootCertificates, CA]);
		} finally {
			Object.assign(tls, { getCACertificates: original });
		}
	});
});

describe("describeSmtpCaCertificate", () => {
	test("describes a CA without host warnings", () => {
		const [info] = describeSmtpCaCertificate(CA, "smtp.example.com");

		expect(info).toMatchObject({
			subject: "CN=Test CA",
			expired: false,
			needsIssuer: false,
			hostMismatch: false,
		});
	});

	test("warns when a server certificate is added without its CA", () => {
		const [info] = describeSmtpCaCertificate(SERVER, "mail.test");

		expect(info.needsIssuer).toBe(true);
	});

	test.each([
		["mail.test", false],
		["127.0.0.1", false],
		["other.test", true],
		["10.0.0.1", true],
	])("checks the SMTP host %s against the certificate", (host, hostMismatch) => {
		const [, server] = describeSmtpCaCertificate(CA + SERVER, host);

		expect(server.hostMismatch).toBe(hostMismatch);
	});

	test("flags an expired certificate", () => {
		jest.useFakeTimers().setSystemTime(new Date("2200-01-01"));

		expect(describeSmtpCaCertificate(CA, null)[0].expired).toBe(true);

		jest.useRealTimers();
	});

	test("returns nothing for a missing or damaged value", () => {
		expect(describeSmtpCaCertificate(null, "mail.test")).toEqual([]);
		expect(
			describeSmtpCaCertificate(
				"-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
				"mail.test",
			),
		).toEqual([]);
	});
});
