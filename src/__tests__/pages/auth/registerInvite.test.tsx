/**
 * The registration page only asks for an invitation code when the link was
 * generated with one.
 */
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { GetServerSidePropsContext } from "next";
import { useRouter } from "next/router";
import RegisterForm from "~/components/auth/registerForm";
import { getServerSideProps } from "~/pages/auth/register";
import { prisma } from "~/server/db";
import enTranslation from "~/locales/en/common.json";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/lib/authClient", () => ({ authClient: {} }));
jest.mock("~/lib/authSession", () => ({
	getServerAuthSession: jest.fn().mockResolvedValue(null),
}));
jest.mock("~/utils/api", () => ({
	api: { auth: { register: { useMutation: () => ({ mutate: jest.fn() }) } } },
}));
jest.mock("~/components/layouts/layout", () => ({ LayoutPublic: () => null }));
jest.mock("~/components/auth/registerOrganizationInvite", () => () => null);
jest.mock("~/server/db", () => ({
	prisma: {
		globalOptions: { findFirst: jest.fn() },
		invitation: { findUnique: jest.fn() },
	},
}));

const findInvitation = prisma.invitation.findUnique as jest.Mock;
const invite = "x".repeat(60);

const propsFor = async (stored: { secret: string } | null) => {
	findInvitation.mockResolvedValue(stored);
	const result = await getServerSideProps({
		query: { invite },
		locale: "en",
		req: {},
		res: {},
	} as unknown as GetServerSidePropsContext);
	return "props" in result ? await result.props : null;
};

const renderForm = (askForCode: boolean) => {
	(useRouter as jest.Mock).mockReturnValue({ query: { invite } });
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<RegisterForm askForCode={askForCode} />
		</NextIntlClientProvider>,
	);
};

describe("registration through an invitation link", () => {
	test.each([
		["has no code", { secret: "" }, true],
		["has a code", { secret: "letmein" }, false],
		["is unknown", null, false],
	])("page props when the invitation %s", async (_, stored, codeless) => {
		const props = await propsFor(stored);

		expect(props).toMatchObject({ codelessInvite: codeless });
		expect(JSON.stringify(props)).not.toContain("letmein");
	});

	test("shows the code field when a code is required", () => {
		renderForm(true);

		expect(screen.getByPlaceholderText("Enter your invitation code")).toBeTruthy();
	});

	test("hides the code field for a link without a code", () => {
		renderForm(false);

		expect(screen.queryByPlaceholderText("Enter your invitation code")).toBeNull();
	});
});
