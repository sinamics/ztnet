import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enTranslation from "~/locales/en/common.json";
import OrganizationSettings from "~/pages/organization/[orgid]/admin/settings";

const updateSettings = jest.fn();

jest.mock("next/router", () => ({
	useRouter: () => ({ query: { orgid: "org1" } }),
}));

jest.mock("~/components/layouts/layout", () => ({
	LayoutOrganizationAuthenticated: ({ children }) => children,
}));

jest.mock("~/server/getServerSideProps", () => ({ getServerSideProps: jest.fn() }));

jest.mock("~/utils/api", () => {
	const query = (data?: unknown) => ({ useQuery: () => ({ data, refetch: jest.fn() }) });
	const mutation = { useMutation: () => ({ mutate: jest.fn() }) };
	return {
		api: {
			settings: { getAllOptions: query({ siteName: "ZTNET" }) },
			org: {
				getAllOrg: query(),
				getOrgById: query({ ownerId: "owner", orgName: "office-org" }),
				getOrganizationSettings: query({ allowAdminDelete: false }),
				leave: mutation,
				updateMeta: mutation,
				updateOrganizationSettings: {
					useMutation: () => ({ mutate: updateSettings }),
				},
			},
		},
	};
});

const LABEL = "Let other instance admins delete this organization";

const renderAs = (id: string) =>
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<OrganizationSettings user={{ id, role: "ADMIN" }} />
		</NextIntlClientProvider>,
	);

describe("Organization settings, deletion by other admins", () => {
	it("lets the owner turn it on and says what it allows", () => {
		renderAs("owner");
		const checkbox = screen.getByRole("checkbox", { name: LABEL });
		expect(checkbox).not.toBeChecked();
		expect(checkbox).toHaveAccessibleDescription(/permanently delete.*all its networks/);

		fireEvent.click(checkbox);
		expect(updateSettings).toHaveBeenCalledWith({
			organizationId: "org1",
			allowAdminDelete: true,
		});
	});

	it("is not shown to anyone else", () => {
		renderAs("someone-else");
		expect(screen.queryByRole("checkbox", { name: LABEL })).not.toBeInTheDocument();
	});
});
