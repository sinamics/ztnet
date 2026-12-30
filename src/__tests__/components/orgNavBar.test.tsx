import "@testing-library/jest-dom";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { OrgNavBar } from "~/components/organization/orgNavBar";
import enTranslation from "~/locales/en/common.json";
import OrganizationAdminSettings from "~/pages/organization/[orgid]/admin";

let mockRole = "ADMIN";
jest.mock("~/utils/api", () => ({
	api: {
		auth: { me: { useQuery: () => ({ data: { id: "user-1" } }) } },
		org: {
			getOrgUserRoleById: { useQuery: () => ({ data: { role: mockRole } }) },
			getOrgById: { useQuery: () => ({ data: { id: "org-1", orgName: "Office" } }) },
		},
		settings: { getAllOptions: { useQuery: () => ({ data: {} }) } },
	},
}));
jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/server/getServerSideProps", () => ({ getServerSideProps: jest.fn() }));
jest.mock("~/components/layouts/layout", () => ({
	LayoutOrganizationAuthenticated: ({ children }) => children,
}));
jest.mock("~/hooks/useOrganizationWebsocket", () => jest.fn());
jest.mock("~/pages/organization/[orgid]/admin/settings", () => () => "settings page");
jest.mock("~/pages/organization/[orgid]/admin/invite", () => () => "invite page");
jest.mock("~/pages/organization/[orgid]/admin/network", () => () => "network page");
jest.mock(
	"~/pages/organization/[orgid]/admin/notification",
	() => () => "notification page",
);
jest.mock("~/pages/organization/[orgid]/admin/webhooks", () => () => "webhooks page");

const renderPage = (component: React.ReactElement) =>
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			{component}
		</NextIntlClientProvider>,
	);

const renderNavBar = (role: string) => {
	(useRouter as jest.Mock).mockReturnValue({ query: { orgid: "org-1" } });
	mockRole = role;
	return renderPage(<OrgNavBar />);
};

const hrefs = (links: HTMLElement[]) => links.map((link) => link.getAttribute("href"));

describe("Organization menu", () => {
	it.each([
		["ADMIN", 5],
		["USER", 1],
	])("has the same pages on a phone as on a wide screen (%s)", (role, count) => {
		renderNavBar(role);
		const phone = hrefs(within(screen.getByRole("list")).getAllByRole("link"));
		const wide = hrefs(screen.getAllByRole("link")).filter(
			(href) => href.includes("?tab=") && !phone.includes(href),
		);
		expect(phone).toHaveLength(count);
		expect(wide).toEqual([]);
	});

	it("opens a page from every link", () => {
		const { unmount } = renderNavBar("ADMIN");
		const tabs = hrefs(screen.getAllByRole("link"))
			.filter((href) => href.includes("?tab="))
			.map((href) => href.split("?tab=")[1]);
		unmount();
		expect(tabs).toHaveLength(10);

		for (const tab of tabs) {
			(useRouter as jest.Mock).mockReturnValue({ query: { orgid: "org-1", tab } });
			const page = renderPage(
				<OrganizationAdminSettings orgIds={[]} user={{ role: "ADMIN" }} />,
			);
			expect(page.container).toHaveTextContent(/(\w+) page$/);
			page.unmount();
		}
	});
});
