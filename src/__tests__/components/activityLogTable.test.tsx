import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import ActivityLogTable from "~/components/adminPage/activityLog/activityLogTable";
import enTranslation from "~/locales/en/common.json";

const logs = [
	{
		id: 1,
		action:
			'Changed network 8056c2e21c000001 managed routes to [{"target":"10.1.0.0/24"},{"target":"192.0.2.0/24","via":"10.1.0.1"}]',
		createdAt: new Date("2026-01-01T00:00:00.000Z"),
		performedBy: { id: "user-1", name: "Alice", email: "alice@example.com" },
		organization: null,
	},
];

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
					useQuery: () => ({ data: { logs, total: 1, nextCursor: null } }),
				},
			},
		},
	};
});

describe("<ActivityLogTable />", () => {
	beforeEach(() => {
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<ActivityLogTable />
			</NextIntlClientProvider>,
		);
	});

	it("shows logged settings one per line", () => {
		expect(screen.getAllByRole("cell").at(-1).textContent).toBe(
			"Changed managed routes of network 8056c2e21c000001\n10.1.0.0/24\n192.0.2.0/24 via 10.1.0.1",
		);
	});
});
