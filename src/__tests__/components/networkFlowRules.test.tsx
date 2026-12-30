import "../__mocks__/networkById";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { NetworkFlowRules } from "~/components/networkByIdPage/networkFlowRules";
import { CentralFlowRules } from "~/components/networkByIdPage/ztCentral/centralFlowRules";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
const mockToastError = jest.fn();
jest.mock("react-hot-toast", () => ({
	__esModule: true,
	default: { error: (message: string) => mockToastError(message) },
}));

const saveButton = () => screen.getByRole("button", { name: "Save Changes" });

describe("flow rules", () => {
	// Shows the editor with each answer of getFlowRule in turn. The answer is
	// undefined while the rules load, and stays so when that fails.
	const showAnswers = (Editor: React.ComponentType, answers: (string | undefined)[]) => {
		const getFlowRule = jest.fn();
		api.network.getFlowRule.useMutation = getFlowRule;
		const page = (data?: string) => {
			getFlowRule.mockReturnValue({ data, mutate: jest.fn() });
			return (
				<NextIntlClientProvider locale="en" messages={enTranslation}>
					<Editor />
				</NextIntlClientProvider>
			);
		};
		const { rerender, container } = render(page(answers[0]));
		for (const data of answers.slice(1)) rerender(page(data));
		return { container, options: getFlowRule.mock.calls[0][0] };
	};

	beforeEach(() => {
		mockToastError.mockClear();
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.useUtils = jest.fn();
	});

	it("saves only after the rules have loaded", () => {
		showAnswers(NetworkFlowRules, ["accept;"]);
		expect(saveButton()).toBeEnabled();
	});

	it("never saves an empty editor over rules that did not load", () => {
		const { options } = showAnswers(NetworkFlowRules, [undefined]);
		expect(saveButton()).toBeDisabled();

		options.onError({ message: "controller unreachable" });
		expect(mockToastError).toHaveBeenCalledWith("controller unreachable");
	});

	it.each([
		["own controller", NetworkFlowRules],
		["Central", CentralFlowRules],
	])("keeps the rules when loading them again fails (%s)", (_name, Editor) => {
		const { container } = showAnswers(Editor, [undefined, "accept;", undefined]);

		expect(container).toHaveTextContent("accept;");
		expect(saveButton()).toBeEnabled();
	});
});
