import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import InviteByUsers from "~/components/organization/inviteByUser";
import enTranslation from "~/locales/en/common.json";

const mockAddUser = jest.fn();
const mockUsers = [
	{ id: "u1", name: "Alex", email: "alex@office.example" },
	{ id: "u2", name: "Alex", email: "alex@warehouse.example" },
	{ id: "u3", name: "Kim", email: "kim@office.example" },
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

	it("tells users with the same name apart and adds the chosen one", () => {
		expect(submit()).toBeDisabled();
		fireEvent.change(search(), { target: { value: "warehouse" } });
		expect(screen.getAllByRole("listitem")).toHaveLength(1);
		fireEvent.click(screen.getByText("Alex (alex@warehouse.example)"));
		fireEvent.click(submit());
		expect(mockAddUser).toHaveBeenCalledWith(
			expect.objectContaining({ userId: "u2", userName: "Alex" }),
		);
	});

	it.each([
		["typing", () => fireEvent.change(search(), { target: { value: "Ki" } })],
		["opening the list again", () => fireEvent.click(screen.getByText("▼"))],
	])("forgets the chosen user after %s", (_, change) => {
		fireEvent.focus(search());
		fireEvent.click(screen.getByText("Alex (alex@office.example)"));
		expect(submit()).toBeEnabled();
		change();
		expect(submit()).toBeDisabled();
		fireEvent.click(submit());
		expect(mockAddUser).not.toHaveBeenCalled();
	});
});
