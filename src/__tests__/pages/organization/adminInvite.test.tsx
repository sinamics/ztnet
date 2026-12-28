import "@testing-library/jest-dom";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import toast from "react-hot-toast";
import enTranslation from "~/locales/en/common.json";
import OrganizationInvites from "~/pages/organization/[orgid]/admin/invite";

const mockOptions: Record<string, { onError: (error: unknown) => void }> = {};

jest.mock("next/router", () => ({
	useRouter: () => ({ query: { orgid: "org1" } }),
}));
jest.mock("react-hot-toast");
jest.mock("~/server/getServerSideProps", () => ({ getServerSideProps: jest.fn() }));
jest.mock("~/components/layouts/layout", () => ({
	LayoutOrganizationAuthenticated: ({ children }) => children,
}));
jest.mock("~/components/organization/inviteByMail", () => () => null);
jest.mock("~/components/organization/inviteByUser", () => () => null);
jest.mock("~/utils/api", () => {
	const mutation = (name: string) => ({
		useMutation: (options) => {
			mockOptions[name] = options;
			return { mutate: jest.fn(), isPending: false };
		},
	});
	return {
		api: {
			settings: { getAllOptions: { useQuery: () => ({ data: { siteName: "ZTNET" } }) } },
			org: {
				getInvites: {
					useQuery: () => ({
						data: [
							{
								id: 1,
								resendable: true,
								invitation: {
									email: "a@example.com",
									role: "USER",
									mailSentAt: new Date(0),
									expiresAt: new Date(),
								},
							},
						],
						refetch: jest.fn(),
					}),
				},
				resendInvite: mutation("resendInvite"),
				deleteInvite: mutation("deleteInvite"),
			},
		},
	};
});

it.each(["resendInvite", "deleteInvite"])("tells the user why %s failed", (name) => {
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<OrganizationInvites />
		</NextIntlClientProvider>,
	);

	mockOptions[name].onError({ message: "Rate limit exceeded" });

	expect(toast.error).toHaveBeenCalledWith("Rate limit exceeded");
});
