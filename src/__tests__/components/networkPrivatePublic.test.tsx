import "../__mocks__/networkById";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { NetworkPrivatePublic } from "~/components/networkByIdPage/networkPrivatePublic";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
const mockToast = jest.fn();
jest.mock("react-hot-toast", () => ({
	__esModule: true,
	toast: { success: (message: string) => mockToast(message) },
	default: {},
}));

describe("<NetworkPrivatePublic />", () => {
	it.each([
		["Public", false, "Your network is now public, please use with caution!"],
		["Private", true, "Your network is now private"],
	])("changes only the access when choosing %s", (card, isPrivate, message) => {
		const mutate = jest.fn();
		const setData = jest.fn();
		const invalidate = jest.fn();
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.useUtils = jest
			.fn()
			.mockReturnValue({ network: { getNetworkById: { setData, invalidate } } });
		api.network.privatePublicNetwork.useMutation = jest.fn().mockReturnValue({ mutate });
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<NetworkPrivatePublic />
			</NextIntlClientProvider>,
		);

		fireEvent.click(screen.getByText(card));
		const [change, { onSuccess }] = mutate.mock.calls[0];
		expect(change.updateParams).toEqual({ private: isPrivate });

		// The controller's answer knows nothing of the description.
		act(() => onSuccess({ private: isPrivate }));
		const before = { memberCount: 3, network: { description: "Office" } };
		expect(setData.mock.calls[0][1](before)).toEqual({
			memberCount: 3,
			network: { description: "Office", private: isPrivate },
		});
		expect(invalidate).toHaveBeenCalledWith({ nwid: "nwid-1", central: false });
		expect(mockToast).toHaveBeenCalledWith(message);
	});
});
