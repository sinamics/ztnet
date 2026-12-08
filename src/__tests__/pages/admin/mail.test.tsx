import "@testing-library/jest-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enTranslation from "~/locales/en/common.json";
import Mail from "~/pages/admin/mail";

const setMail = jest.fn();

const mockOptions = {
	smtpHost: "mail.test",
	smtpPort: "587",
	smtpCaCertificates: [
		{
			subject: "CN=Test CA",
			issuer: "CN=Test CA",
			validTo: "2126-01-01T00:00:00.000Z",
			fingerprint256: "AA:BB",
			expired: false,
			needsIssuer: false,
			hostMismatch: false,
		},
	],
};

jest.mock("~/components/layouts/layout", () => ({
	LayoutAdminAuthenticated: ({ children }) => children,
}));

// The template editors have their own queries and are not part of this test
jest.mock("~/components/adminPage/mail/mailUserInviteTemplate", () => () => null);
jest.mock("~/components/adminPage/mail/mailForgotPasswordTemplate", () => () => null);
jest.mock("~/components/adminPage/mail/mailNotificationTemplate", () => () => null);
jest.mock("~/components/adminPage/mail/mailOrganizationInviteTemplate", () => () => null);
jest.mock(
	"~/components/adminPage/mail/mailNewDeviceNotificationTemplate",
	() => () => null,
);
jest.mock(
	"~/components/adminPage/mail/mailDeviceIpChangeNotificationTemplate",
	() => () => null,
);
jest.mock("~/components/adminPage/mail/mailVerifyEmail", () => () => null);

jest.mock("~/hooks/useTrpcApiHandler", () => ({
	useTrpcApiErrorHandler: () => jest.fn(),
	useTrpcApiSuccessHandler: () => () => jest.fn(),
}));

jest.mock("~/utils/api", () => ({
	api: {
		admin: {
			getAllOptions: {
				useQuery: () => ({ data: mockOptions, isPending: false, refetch: jest.fn() }),
			},
			setMail: { useMutation: () => ({ mutate: setMail }) },
			sendTestMail: { useMutation: () => ({ mutate: jest.fn() }) },
		},
	},
}));

const PEM = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----";

const renderPage = () =>
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<Mail />
		</NextIntlClientProvider>,
	);

const certificateField = () =>
	screen.getByRole("textbox", { name: "Custom CA or server certificate" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" }));
const sent = () => setMail.mock.calls[0][0].smtpCaCert;

describe("Admin mail settings, custom certificate", () => {
	beforeEach(() => setMail.mockReset());

	it("shows the stored certificate", () => {
		renderPage();

		expect(screen.getByText("AA:BB")).toBeInTheDocument();
	});

	it("leaves the stored certificate alone when another setting changes", () => {
		renderPage();

		fireEvent.change(screen.getByDisplayValue("mail.test"), {
			target: { value: "other.test" },
		});
		save();

		expect(sent()).toBeUndefined();
	});

	it("sends a pasted certificate", () => {
		renderPage();

		fireEvent.change(certificateField(), { target: { value: PEM } });
		save();

		expect(sent()).toBe(PEM);
	});

	it("sends null to remove the certificate", () => {
		renderPage();

		fireEvent.click(screen.getByRole("button", { name: "Remove certificate" }));
		save();

		expect(sent()).toBeNull();
	});

	it("keeps the text until the server has accepted it", () => {
		renderPage();

		fireEvent.change(certificateField(), { target: { value: PEM } });
		save();
		// A rejected certificate never calls onSuccess
		expect(certificateField()).toHaveValue(PEM);

		act(() => setMail.mock.calls[0][1].onSuccess());
		expect(certificateField()).toHaveValue("");
	});
});
