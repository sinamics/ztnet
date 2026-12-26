import "@testing-library/jest-dom";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enTranslation from "~/locales/en/common.json";
import ListOrganizations from "~/components/networkByIdPage/organization/listOrganizations";

jest.mock("~/utils/api", () => ({
	api: {
		admin: {
			getOrganizations: {
				useQuery: () => ({
					data: [
						{
							id: "org1",
							orgName: "office-org",
							description: null,
							memberCount: 2,
							owner: { id: "u1", name: "Alice Example", email: "alice@example.com" },
							canDelete: true,
						},
						{
							id: "org2",
							orgName: "warehouse-org",
							description: null,
							memberCount: 0,
							owner: null,
							canDelete: false,
						},
					],
				}),
			},
		},
	},
}));

it("shows the owner, and the delete button only where deletion is allowed", () => {
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<ListOrganizations />
		</NextIntlClientProvider>,
	);
	const card = (name: string) => screen.getByText(name).closest<HTMLElement>(".border");

	expect(card("office-org")).toHaveTextContent("Alice Example (alice@example.com)");
	expect(
		within(card("office-org")).getByRole("button", { name: "Delete Organization" }),
	).toBeInTheDocument();

	expect(card("warehouse-org")).toHaveTextContent("Deleted user");
	expect(within(card("warehouse-org")).queryByRole("button")).not.toBeInTheDocument();
});
