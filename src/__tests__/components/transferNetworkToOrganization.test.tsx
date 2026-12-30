import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { TransferNetworkToOrganization } from "~/components/networkPage/transferNetworkToOrganization";
import enTranslation from "~/locales/en/common.json";

const mockTransfer = jest.fn();

jest.mock("~/utils/api", () => ({
	api: {
		org: {
			getOrgIdbyUserid: {
				useQuery: () => ({
					data: [
						{ id: "org-1", orgName: "Office" },
						{ id: "org-2", orgName: "Warehouse" },
					],
				}),
			},
			transferNetworkOwnership: { useMutation: () => ({ mutate: mockTransfer }) },
		},
		notes: { getNetworkNotes: { useQuery: () => ({ data: null }) } },
		network: { getUserNetworks: { useQuery: () => ({ refetch: jest.fn() }) } },
	},
}));

it("does not move the network to an organization that is no longer chosen", () => {
	render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<TransferNetworkToOrganization networkId="nwid-1" />
		</NextIntlClientProvider>,
	);
	const search = screen.getByRole("textbox");
	fireEvent.focus(search);
	fireEvent.click(screen.getByText("Office - org-1"));
	fireEvent.click(screen.getByRole("button", { name: "Move network" }));

	const confirm = screen.getByRole("button", { name: "Yes, I'm sure" });
	fireEvent.change(search, { target: { value: "Ware" } });
	fireEvent.click(confirm);
	expect(mockTransfer).not.toHaveBeenCalled();

	fireEvent.click(screen.getByText("Warehouse - org-2"));
	fireEvent.click(confirm);
	expect(mockTransfer).toHaveBeenCalledWith(
		expect.objectContaining({ nwid: "nwid-1", organizationId: "org-2" }),
	);
});
