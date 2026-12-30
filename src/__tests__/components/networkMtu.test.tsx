import "../__mocks__/networkById";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { NetworkMTU } from "~/components/networkByIdPage/networkMtu";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));

describe("<NetworkMTU />", () => {
	const mutate = jest.fn();

	const submit = (value: string) => {
		mutate.mockClear();
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.useUtils = jest.fn();
		api.network.getNetworkById.useQuery = jest
			.fn()
			.mockReturnValue({ data: { network: { nwid: "nwid-1", mtu: 2800 } } });
		// biome-ignore lint/suspicious/noExplicitAny: not part of the shared mock
		(api.network as any).mtu = { useMutation: () => ({ mutate }) };
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<NetworkMTU />
			</NextIntlClientProvider>,
		);
		fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
		fireEvent.click(screen.getByRole("button", { name: "Submit" }));
	};

	it.each(["", "1279", "10001"])("does not submit %p", (value) => {
		submit(value);
		expect(mutate).not.toHaveBeenCalled();
	});

	it("submits a number the server accepts", () => {
		submit("1280");
		expect(mutate).toHaveBeenCalledWith(
			expect.objectContaining({ updateParams: { mtu: 1280 } }),
		);
	});
});
