/**
 * Values such as user and node names go into the mail templates as typed. A
 * character that is special in JSON must not stop the e-mail from being sent.
 */
import { prisma } from "~/server/db";
import { MailTemplateKey } from "~/utils/enums";
import { sendMailWithTemplate } from "~/utils/mail";

const mockSendMail = jest.fn();
jest.mock("nodemailer", () => ({
	__esModule: true,
	default: {
		createTransport: () => ({
			sendMail: (...args: unknown[]) => mockSendMail(...args),
		}),
	},
}));
jest.mock("~/server/db", () => ({
	prisma: { globalOptions: { findFirst: jest.fn() } },
}));

const TO = "admin@example.com";

const send = async (notificationMessage: string, notificationTemplate?: string) => {
	(prisma.globalOptions.findFirst as jest.Mock).mockResolvedValue({
		id: 1,
		smtpHost: "smtp.example.com",
		smtpPort: "587",
		smtpEmail: "ztnet@example.com",
		notificationTemplate,
	});
	await sendMailWithTemplate(MailTemplateKey.Notification, {
		to: TO,
		templateData: { toName: "Admin", notificationMessage },
		sendInBackground: false,
	});
	expect(mockSendMail).toHaveBeenCalledTimes(1);
	return mockSendMail.mock.calls[0][0];
};

beforeEach(() => {
	mockSendMail.mockReset().mockResolvedValue({ accepted: [TO] });
});

describe("sendMailWithTemplate rendering", () => {
	it.each([
		["a backslash", "stashed by DOMAIN\\alice"],
		["a trailing backslash", "stashed by alice\\"],
		["a backslash that forms a JSON escape", "stashed by DOMAIN\\nora"],
		["a line break", "stashed by\nalice"],
	])("sends a value with %s unchanged", async (_label, message) => {
		const mail = await send(message);
		expect(mail.subject).toBe("New Notification from ZTNET");
		expect(mail.html).toContain(`${message}<br />`);
	});

	it("still escapes HTML in values", async () => {
		const mail = await send('<b>"alice"</b>');
		expect(mail.html).toContain("&lt;b&gt;&#34;alice&#34;&lt;/b&gt;");
	});

	it("renders the subject and body of a customized template", async () => {
		const mail = await send(
			"DOMAIN\\alice",
			JSON.stringify({
				subject: "Event: <%= notificationMessage %>",
				body: 'Line "one"\n<%= notificationMessage %>',
			}),
		);
		expect(mail.subject).toBe("Event: DOMAIN\\alice");
		expect(mail.html).toBe('Line "one"\nDOMAIN\\alice');
	});
});
