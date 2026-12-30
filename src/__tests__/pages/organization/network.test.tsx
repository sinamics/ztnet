import "../../__mocks__/networkById";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import enTranslation from "~/locales/en/common.json";
import OrganizationNetworkById from "~/pages/organization/[orgid]/[id]";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/server/getServerSideProps", () => ({ getServerSideProps: jest.fn() }));
jest.mock("~/components/layouts/layout", () => ({
	LayoutOrganizationAuthenticated: ({ children }) => children,
}));
jest.mock("~/hooks/useOrganizationWebsocket", () => jest.fn());
jest.mock("~/hooks/useNetworkMembersSocket", () => ({
	useNetworkMembersSocket: jest.fn(),
	useNetworkSocketStore: () => false,
}));

describe("Organization network page", () => {
	it("returns to the organization after deleting a network that can't be loaded", () => {
		const push = jest.fn();
		const mutate = jest.fn();
		(useRouter as jest.Mock).mockReturnValue({
			query: { id: "nwid-1", orgid: "org-1" },
			push,
		});
		api.network.getNetworkById.useQuery = jest
			.fn()
			.mockReturnValue({ error: { message: "Network not found" } });
		api.network.deleteNetwork.useMutation = jest.fn().mockReturnValue({ mutate });
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<OrganizationNetworkById orgIds={[]} />
			</NextIntlClientProvider>,
		);

		expect(screen.getByText("Network not found")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Delete network" }));
		act(() => useModalStore.getState().yesAction());
		const [input, { onSuccess }] = mutate.mock.calls[0];
		expect(input).toEqual({ nwid: "nwid-1", organizationId: "org-1" });
		onSuccess();
		expect(push).toHaveBeenCalledWith("/organization/org-1");
	});
});
