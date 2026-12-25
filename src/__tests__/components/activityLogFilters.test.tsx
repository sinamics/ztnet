import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import ActivityLogTable from "~/components/adminPage/activityLog/activityLogTable";
import enTranslation from "~/locales/en/common.json";

const logs = [
	{
		id: 1,
		action: "Created network 8056c2e21c000001",
		createdAt: new Date("2026-01-01T00:00:00.000Z"),
		performedBy: { id: "user-1", name: "Alice", email: "alice@example.com" },
		organization: null,
	},
];

const nextCursor = { createdAt: new Date("2026-01-01T00:00:00.000Z"), id: 1 };
const getActivityLog = jest.fn((_input: unknown) => ({
	data: { logs, total: 30, nextCursor },
}));

jest.mock("~/utils/api", () => {
	const query = (data?: unknown) => ({ useQuery: () => ({ data, refetch: jest.fn() }) });
	return {
		api: {
			useUtils: () => ({}),
			admin: {
				getAllOptions: query(),
				updateActivityLogSettings: { useMutation: () => ({ mutate: jest.fn() }) },
				getActivityLogOrganizations: query([]),
				getUsers: query([]),
				getActivityLog: {
					useQuery: (input: unknown) => getActivityLog(input),
				},
			},
		},
	};
});

describe("Activity log filters", () => {
	beforeEach(() => {
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<ActivityLogTable />
			</NextIntlClientProvider>,
		);
	});

	it("keeps every filter tied to its label, in the order of the columns", () => {
		const names = ["From", "To", "User", "Organization", "Action type", "Search"];
		const filters = names.map((name) => screen.getByLabelText(name));
		const inPage = document.querySelectorAll("label.form-control :is(input, select)");
		expect([...inPage]).toEqual(filters);
	});

	it("resets every filter, also a search that is not applied yet", () => {
		jest.useFakeTimers();
		const lastInput = () => getActivityLog.mock.calls.at(-1)[0];
		const unfiltered = lastInput();
		expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();

		fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-01-01" } });
		fireEvent.change(screen.getByLabelText("Action type"), {
			target: { value: "MEMBER" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Next" }));
		expect(lastInput()).toMatchObject({ actionType: "MEMBER", cursor: nextCursor });
		fireEvent.change(screen.getByLabelText("Search"), { target: { value: "alice" } });
		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		act(() => jest.advanceTimersByTime(2000));

		expect(lastInput()).toEqual(unfiltered);
		for (const name of ["From", "Action type", "Search"]) {
			expect(screen.getByLabelText(name)).toHaveProperty("value", "");
		}
		expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
		jest.useRealTimers();
	});
});
