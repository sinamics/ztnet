import "../__mocks__/networkById";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { NetworkFlowRules } from "~/components/networkByIdPage/networkFlowRules";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
const mockToastError = jest.fn();
jest.mock("react-hot-toast", () => ({
	__esModule: true,
	default: { error: (message: string) => mockToastError(message) },
}));

describe("<NetworkFlowRules />", () => {
	const renderRules = (data?: string) => {
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.useUtils = jest.fn();
		api.network.getFlowRule.useMutation = jest
			.fn()
			.mockReturnValue({ data, mutate: jest.fn() });
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<NetworkFlowRules />
			</NextIntlClientProvider>,
		);
		return screen.getByRole("button", { name: "Save Changes" });
	};

	it("saves only after the rules have loaded", () => {
		expect(renderRules("accept;")).toBeEnabled();
	});

	it("never saves an empty editor over rules that did not load", () => {
		expect(renderRules()).toBeDisabled();

		const options = (api.network.getFlowRule.useMutation as jest.Mock).mock.calls[0][0];
		options.onError({ message: "controller unreachable" });
		expect(mockToastError).toHaveBeenCalledWith("controller unreachable");
	});
});
