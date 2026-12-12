/**
 * The custom SMTP certificate is validated before it is stored, and only the
 * instance admin may change it.
 */
jest.mock("~/utils/ztApi", () => ({ ZT_FOLDER: "/var/lib/zerotier-one" }));
jest.mock("~/utils/mail", () => ({
	sendMailWithTemplate: jest.fn(),
	mailTemplateMap: {},
}));
jest.mock("~/server/db", () => ({
	prisma: {
		globalOptions: { findFirst: jest.fn(), update: jest.fn() },
		activityLog: { create: jest.fn(), update: jest.fn() },
	},
}));

import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const findOptions = prisma.globalOptions.findFirst as jest.Mock;
const updateOptions = prisma.globalOptions.update as jest.Mock;
const createLog = prisma.activityLog.create as jest.Mock;

// Public certificate only, valid for 100 years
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

const callerAs = (role: "ADMIN" | "USER") =>
	appRouter.createCaller({
		session: { user: { id: `id-${role}`, role } } as unknown as Session,
		wss: null,
		prisma: prisma as never,
		res: null,
		req: null,
	});

beforeEach(() => {
	findOptions.mockReset();
	updateOptions.mockReset().mockResolvedValue({});
	createLog.mockReset().mockResolvedValue({ id: 1 });
});

const savedData = () => updateOptions.mock.calls[0][0].data;

test("stores a valid certificate", async () => {
	await callerAs("ADMIN").admin.setMail({ smtpCaCert: `note\n${CA}` });

	expect(savedData().smtpCaCert).toBe(CA);
});

test("removes the certificate with null", async () => {
	await callerAs("ADMIN").admin.setMail({ smtpCaCert: null });

	expect(savedData().smtpCaCert).toBeNull();
});

test("keeps the stored certificate when none is sent", async () => {
	await callerAs("ADMIN").admin.setMail({ smtpHost: "mail.test" });

	expect(savedData()).not.toHaveProperty("smtpCaCert");
});

test("rejects a private key and writes nothing", async () => {
	await expect(
		callerAs("ADMIN").admin.setMail({
			smtpCaCert: `${CA}-----BEGIN PRIVATE KEY-----`,
		}),
	).rejects.toThrow("private key");

	expect(updateOptions).not.toHaveBeenCalled();
});

test("refuses a user who is not the instance admin", async () => {
	await expect(callerAs("USER").admin.setMail({ smtpCaCert: CA })).rejects.toThrow();

	expect(updateOptions).not.toHaveBeenCalled();
});

test("returns the certificate details to the admin", async () => {
	findOptions.mockResolvedValue({ smtpCaCert: CA, smtpHost: "mail.test" });

	const options = await callerAs("ADMIN").admin.getAllOptions();

	expect(options.smtpCaCertificates).toEqual([
		expect.objectContaining({ subject: "CN=Test CA", expired: false }),
	]);
	expect(options).not.toHaveProperty("smtpCaCert");
});
