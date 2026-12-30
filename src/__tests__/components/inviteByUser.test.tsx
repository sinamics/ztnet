import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import InviteByUsers from "~/components/organization/inviteByUser";
import enTranslation from "~/locales/en/common.json";

const mockAddUser = jest.fn();
const mockUsers = [
	{ id: "u1", name: "Alex" },
	{ id: "u2", name: "Kim" },
];

jest.mock("next/router", () => ({ useRouter: () => ({ query: { orgid: "org-1" } }) }));
jest.mock("~/utils/api", () => ({
	api: {
		org: {
			addUser: { useMutation: () => ({ mutate: mockAddUser }) },
			getPlatformUsers: { useQuery: () => ({ data: mockUsers }) },
		},
	},
}));

const search = () => screen.getByPlaceholderText("Search User");
const submit = () => screen.getByRole("button", { name: "Submit" });

describe("Invite site users", () => {
	beforeEach(() => {
		mockAddUser.mockClear();
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<InviteByUsers />
			</NextIntlClientProvider>,
		);
	});

	it("adds the chosen user, and nobody before one is chosen", () => {
		expect(submit()).toBeDisabled();
		fireEvent.change(search(), { target: { value: "ki" } });
		expect(screen.getAllByRole("listitem")).toHaveLength(1);
		fireEvent.click(screen.getByText("Kim"));
		fireEvent.click(submit());
		expect(mockAddUser).toHaveBeenCalledWith(
			expect.objectContaining({ userId: "u2", userName: "Kim" }),
		);
	});

	it.each([
		["typing", () => fireEvent.change(search(), { target: { value: "Ki" } })],
		["opening the list again", () => fireEvent.click(screen.getByText("▼"))],
	])("forgets the chosen user after %s", (_, change) => {
		fireEvent.focus(search());
		fireEvent.click(screen.getByText("Alex"));
		expect(submit()).toBeEnabled();
		change();
		expect(submit()).toBeDisabled();
		fireEvent.click(submit());
		expect(mockAddUser).not.toHaveBeenCalled();
	});
});
