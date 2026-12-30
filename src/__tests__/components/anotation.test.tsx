import "../__mocks__/networkById";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import Anotation from "~/components/networkByIdPage/anotation";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

describe("<Anotation />", () => {
	const add = jest.fn();
	const query = (data: object[]) => ({
		useQuery: jest.fn().mockReturnValue({ data, refetch: jest.fn() }),
	});

	beforeEach(() => {
		add.mockReset();
		Object.assign(api.network, {
			getAnotation: query([{ name: "srv" }]),
			addAnotation: { useMutation: () => ({ mutate: add }) },
		});
		Object.assign(api.networkMember, {
			getMemberAnotations: query([]),
			removeMemberAnotations: { useMutation: () => ({ mutate: jest.fn() }) },
		});
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<Anotation nwid="nwid-1" nodeid={1} />
			</NextIntlClientProvider>,
		);
	});

	it("lets you type a name that starts with an existing one", async () => {
		await userEvent.type(screen.getByRole("combobox"), "srv2");
		expect(add).not.toHaveBeenCalled();
		await userEvent.keyboard("{Enter}");
		expect(add).toHaveBeenCalledTimes(1);
		expect(add.mock.calls[0][0]).toMatchObject({ name: "srv2" });
	});

	it("does not add an existing name reached by deleting", async () => {
		await userEvent.type(screen.getByRole("combobox"), "srv2{Backspace}");
		expect(add).not.toHaveBeenCalled();
	});

	it("adds a typed existing name once, with Enter, and clears the field", async () => {
		add.mockImplementation((_values, options) => options.onSuccess());
		const input = screen.getByRole("combobox");
		await userEvent.type(input, "srv{Enter}");
		expect(add).toHaveBeenCalledTimes(1);
		expect(input).toHaveValue("");
	});

	it.each([
		["a replacement", { inputType: "insertReplacementText" }],
		["a plain event", undefined],
	])("adds a name chosen from the list at once, sent as %s", (_, init) => {
		const input = screen.getByRole("combobox");
		if (init) fireEvent.input(input, { target: { value: "srv" }, ...init });
		else fireEvent.change(input, { target: { value: "srv" } });
		expect(add).toHaveBeenCalledTimes(1);
	});
});
