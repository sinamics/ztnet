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

// A second chain: root, intermediate, and a server certificate for mail.test
const ROOT = `-----BEGIN CERTIFICATE-----
MIIC6jCCAdKgAwIBAgIUMd4X7gh3HYVadOVjBRcVVNIFxpUwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAUMRIwEAYDVQQDDAlUZXN0IFJvb3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCpeCtoLAxgsFkIgXX7LRlvOEftdhPgCqRm8wxNDCEq
PTqk+f41nqLMdgOVdreFffuLAb7LKL9dYuGkFLvJ8ly6j0PaLqN0jI868svdx51b
YeDdBdOVVQavxnfDXncYeh6i9UymBHxO4RQUHKYuEiApjBFpIstePzfvwLWjHIdc
1rJpRqQpec4GV9wAfiy5lH3eRMqtdaImRVBoEnoN9+EAwffipk/tPCnDbuhR5l6T
ONy9/CfKaPI3GsApWZHgJZhqgVLrN9fNoe0p8FNW2feDI5VHCcs8kDn3wvDcz6Dl
evp56oC6Fw90s0FpTPU5tz7QTTxxojnTlh0821q55xi/AgMBAAGjMjAwMA8GA1Ud
EwEB/wQFMAMBAf8wHQYDVR0OBBYEFGMjThC5JPvtZObG25MLX7D/P7/sMA0GCSqG
SIb3DQEBCwUAA4IBAQCZQviTTAZxudUzzQ2IZRz8m+bpVlLg/gl0P3iZlAg5vnWA
2RScAzFZ9w4raHsFGAL6N5LNV5bC/6zJw6h3IG5RSqV+qQjec2ANhhqv7m4w0thI
ohgMOUQHGJX3GJYiEHBesaId7L88t4UW+O38PK+mcY60Weuc4xdEJ81I57QbCeIp
qVhjAhthBR2ZRzFMSIOHaO6wUXvQ7ilaCzEGa5Kwg7mdr1BsdeNbtqsbYR75lJVZ
pKhNZlM2VwbugRkQqoFYN8GqreJlMoRG6JkrpbjfCIww9ouqEj6LllexCOnDAaMm
bvsKG98U8Ttzo+qr5zi8c7lTTgEO1e16uG/0vYvR
-----END CERTIFICATE-----
`;

const INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIIDEzCCAfugAwIBAgIUFtvPhkIPg2IuC/0tk/UvHdXRQR0wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAcMRowGAYDVQQDDBFUZXN0IEludGVybWVkaWF0ZTCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAM9v4BGAxMLdOnLFibeApgpVPf+hKLEo
AzPQ9n67TgpsHwVs6453CsZOV6kdaPKrPgSJeqLLJE4VFJCJSBiWOilz6kQsZWhs
7DK8+YlvO9C2ES51J7Xj7XmEvAVGtXz1p/3+NTiEWWxp+mmkH17n3d7+lSRCSAUV
yu+X00AAXJKRZ38zYLvfcbL3WcOSe5+co0gHpS9R6qDQ9q0ei/GCjfqyoUUcqsWn
qUVlLSdX6jVNuBCvQPHp2QN0V+3fO0YZJhiItg5D9evFH/k99Yl9YD38E7XWIhYI
6enMRTM4EDto0TM2WQEeBilrDDH1GiGMjvDB5Fj0qIAHFRKSKTnDu0cCAwEAAaNT
MFEwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUoHX7UGlmsr8jXn7zDM5u9aMu
yrQwHwYDVR0jBBgwFoAUYyNOELkk++1k5sbbkwtfsP8/v+wwDQYJKoZIhvcNAQEL
BQADggEBAGd29Skh2FqFETqnHr73sVslGb8xeH1Iebg1BmfV7jXw6KqFEaWpEshN
WWeZ6mthUydRKzFjsPBcxinmYFKmXt0oX7LSdo5JFAKcej9rUaRFXZed89u1oBUf
HlM0QTHq/mCLC0xM/ydZHquG3V6oYFRnjKy+Vi2MU9UP6KmV3aB0fGVd/EiIgwyn
CeaYZU5lA8APEge6xGlmV0hPwf4ERba6B8Mir3YZRXwVV3QNIPhuXVQTiOr+nNCO
FycqBihbNlKGjw048Fqj8VLNKmqMsbOQVXaCSoHVnfgQz8Dkj11aRnBnZriCMLy7
4vECRP+fHiFMyGt2bPZDqfFBRF45XWk=
-----END CERTIFICATE-----
`;

const LEAF = `-----BEGIN CERTIFICATE-----
MIIDIzCCAgugAwIBAgIUcJB3Ea8ymwEDh89cxpGZERJKt4cwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRVGVzdCBJbnRlcm1lZGlhdGUwIBcNMjYxMjA4MTczMjE2
WhgPMjEyNjExMTQxNzMyMTZaMBQxEjAQBgNVBAMMCW1haWwudGVzdDCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAMOyDsi+251KfPG/ANJUj6/pqTi33Czy
tIFfWdbRDhEh/i9LDA4+tEBn8ywK65toj62y8Ommp907LUxYamX2tv+9SEs4H4KM
sSFzGokHE9FZeUbwQBW4DYpQHoQUdM7nO80hScp8ICgXlI7k8DruTGSsemSozCF/
zgEQgM/tZrjoYOslk7M8FKsceLd/iKM5EyONJFHujPkLuZSpt1unq5QLcpyKaIoB
tKsOgoEo6LR1wQkBg1IQn1QguPiSF/WEVwhHxWTmcaLloTiP1B1rXYdUlBbELbYc
i7L+SImymWV+PuTETPqc6/uNDxFsrpxOXMzzQrTTCHdPav/nJBZgQl8CAwEAAaNj
MGEwCQYDVR0TBAIwADAUBgNVHREEDTALggltYWlsLnRlc3QwHQYDVR0OBBYEFFma
uF6kBQFp9zG446GJy1cxGqOvMB8GA1UdIwQYMBaAFKB1+1BpZrK/I15+8wzObvWj
Lsq0MA0GCSqGSIb3DQEBCwUAA4IBAQCl+Mv8usp90s2WI5sfuTe9SyUy+kXVbxeD
uU+y1JlBNgwTKqcERDXRo8LgLpvbv4Nsvj/UERk1gezpbyGuLtaQd01zzuLWIKK9
vkqbTt7ZovggJX+nagvgRMbuhVJY4fn5fOgSdedovGFrPtwpd9TGQQzj+IFqZp+G
6pJ7K8bLyNLmdbMkec+loR9rFsfQELXGM94GN/6uuKvVG2fy67NOVST1fY4wPega
ymNzWKNjokX/8IHbrshCrW0eRfFB6MQhh6wc59psVl2Z6fxpb/5ogtCP81qPduKY
l6nZc7DabA9P3BKHeAJ3j+lLdO33R9Im822ATo1ugxH3gjDzOnN9
-----END CERTIFICATE-----
`;

// Signed by ROOT, names mail.test in the Common Name only
const CN_ONLY = `-----BEGIN CERTIFICATE-----
MIIDBTCCAe2gAwIBAgIUFtvPhkIPg2IuC/0tk/UvHdXRQR4wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAUMRIwEAYDVQQDDAltYWlsLnRlc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCNSH9kWlngkjYPgfrByVULXCa2L8xX5Ydu5g2jFjBG
xlcvtAEcE2D6pBgfPfVCoswc0nWnaF0n7u/q9xipba3PmR3V6ronDrn41Pieq0ri
FqAFzYWPd8lxXwNv6BqqRB0A1KnMEjC/ypGgYzB77ThuTz/BWpYTaNppAlfXsIuZ
cgIZkYzYsnrXw83pISb39PbcoF95cHH0DQSQqJ4C57x3grNxZVYEJGqM8Zp/cM0I
28lXoxbj3ytKqR2J8iMJLWIZzuQZQDX02jx9kwohoE4NL/INuWWMrTO3pMwPOO9c
nBuC7xS0AR6kiZleiHs9MzK+R4DDJwtApA5y/o8Kl47BAgMBAAGjTTBLMAkGA1Ud
EwQCMAAwHQYDVR0OBBYEFD/8ZHT2mE2dTt7JagbRMq+ayYEMMB8GA1UdIwQYMBaA
FGMjThC5JPvtZObG25MLX7D/P7/sMA0GCSqGSIb3DQEBCwUAA4IBAQAsHKofE1k5
2cQ3Eq06bymHzT2cXSyGh7R77QmuaavQ1wnLE8YXAlrC1ypFc+rs3L8qDJVQJTgz
z/T+BLpyDD2/m95931tIrq7HQNjrrXZgKeuT4NtgHI9hOPLXD4u5JUAiX9ICjDoz
lpc0Q/LqhG2gtFBWP3lX+5qTtOAbyUDTvdzL03+p1C5gKhPRUrf98rCMzrHxbe9R
LLuXD49eDPMgODsx+hOEYRjW/N+eD/fCh+P1CBNRrD3Bb7kh0HJJJLug1mqdVo8p
UpYHgS/yYOkr3qDidxxtw0gQOXsbTcoME5TtAJsNXLq3mISht+q5FZfHZEZ02dgY
vNVPrx+XXORQ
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
		["an unrelated CA next to a server certificate", SERVER + ROOT, [true, false]],
		["an intermediate without its root", INTERMEDIATE, [true]],
		["a chain without its root", LEAF + INTERMEDIATE, [true, true]],
		["a complete chain", LEAF + INTERMEDIATE + ROOT, [false, false, false]],
	])("checks the issuers of %s", (_name, pem, needsIssuer) => {
		const result = describeSmtpCaCertificate(pem, null);

		expect(result.map((info) => info.needsIssuer)).toEqual(needsIssuer);
	});

	test.each([
		["mail.test", false],
		["other.test", true],
	])("checks the SMTP host %s against a Common Name", (host, hostMismatch) => {
		const [info] = describeSmtpCaCertificate(CN_ONLY, host);

		expect(info.hostMismatch).toBe(hostMismatch);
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
