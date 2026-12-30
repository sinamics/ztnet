import "../__mocks__/networkById";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import { NetworkMembersTable } from "~/components/networkByIdPage/table/members/NetworkMembersTable";
import enTranslation from "~/locales/en/common.json";
import { api } from "~/utils/api";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/hooks/useNetworkMembersSocket", () => ({
	useNetworkMembersSocket: jest.fn(),
	useNetworkSocketStore: () => false,
}));
const mockToastError = jest.fn();
jest.mock("react-hot-toast", () => ({
	__esModule: true,
	default: { error: (message: string) => mockToastError(message), success: jest.fn() },
}));

const member = (id: string, name = "") => ({
	id,
	name,
	nwid: "nwid-1",
	authorized: true,
	ipAssignments: [],
	conStatus: 0,
});

describe("<NetworkMembersTable />", () => {
	const update = jest.fn();
	let members: ReturnType<typeof member>[];

	const table = () => (
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<NetworkMembersTable nwid="nwid-1" central={false} />
		</NextIntlClientProvider>
	);
	const nameOf = (id: string) =>
		screen.getByText(id).closest("tr")?.querySelector("input[name=memberName]");

	beforeEach(() => {
		jest.clearAllMocks();
		localStorage.clear();
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.useUtils = jest.fn().mockReturnValue({
			network: {
				getNetworkById: { invalidate: jest.fn() },
				getNetworkMembers: { invalidate: jest.fn() },
			},
		});
		// Answers one page at a time, the way the server does.
		const pages = new Map<string, unknown>();
		api.network.getNetworkMembers.useQuery = jest.fn(({ page, pageSize }) => {
			const rows = members.slice(page * pageSize, (page + 1) * pageSize);
			const key = `${page} ${members.length} ${rows.map((row) => row.id)}`;
			if (!pages.has(key)) {
				pages.set(key, { members: rows, totalCount: members.length });
			}
			return { data: pages.get(key), isPending: false };
		}) as never;
		api.networkMember.Update.useMutation = jest.fn().mockReturnValue({ mutate: update });
	});

	it("goes back a page when the last one is empty", async () => {
		members = Array.from({ length: 11 }, (_, i) => member(`aaaaaaaa${i + 10}`));
		const { rerender } = render(table());
		fireEvent.click(screen.getByTitle("Next page"));
		await waitFor(() => expect(screen.getByText("aaaaaaaa20")).toBeInTheDocument());

		members = members.slice(0, 10);
		rerender(table());
		await waitFor(() => expect(screen.getByText("aaaaaaaa10")).toBeInTheDocument());
	});

	it("shows the saved name again when the server refuses a new one", () => {
		members = [member("aaaaaaaa01", "office")];
		render(table());
		const input = nameOf("aaaaaaaa01");
		fireEvent.focus(input);
		fireEvent.change(input, { target: { value: "ghost" } });
		fireEvent.blur(input);
		expect(update).toHaveBeenCalledWith(
			expect.objectContaining({ updateParams: { name: "ghost" } }),
		);
		expect(input).toHaveValue("ghost");

		const options = (api.networkMember.Update.useMutation as jest.Mock).mock.lastCall[0];
		act(() => options.onError({ message: "No answer" }, update.mock.lastCall[0]));
		expect(mockToastError).toHaveBeenCalledWith("No answer");
		expect(input).toHaveValue("office");
	});

	it("keeps a newer name when the server refuses an older one", () => {
		members = [member("aaaaaaaa01", "office")];
		render(table());
		const input = nameOf("aaaaaaaa01");
		for (const value of ["ghost", "home"]) {
			fireEvent.focus(input);
			fireEvent.change(input, { target: { value } });
			fireEvent.blur(input);
		}
		const options = (api.networkMember.Update.useMutation as jest.Mock).mock.lastCall[0];
		act(() => options.onError({ message: "No answer" }, update.mock.calls[0][0]));

		expect(input).toHaveValue("home");
	});

	it("keeps an edited name on its device when another one joins above it", () => {
		members = [member("aaaaaaaa01", "office")];
		const { rerender } = render(table());
		const input = nameOf("aaaaaaaa01");
		fireEvent.focus(input);
		fireEvent.change(input, { target: { value: "home" } });

		members = [member("bbbbbbbb01"), ...members];
		rerender(table());
		fireEvent.blur(input);
		expect(nameOf("aaaaaaaa01")).toHaveValue("home");
		expect(nameOf("bbbbbbbb01")).toHaveValue("");
	});
});
