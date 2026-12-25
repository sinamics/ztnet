import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRouter } from "next/router";
import { NextIntlClientProvider } from "next-intl";
import enTranslation from "~/locales/en/common.json";
import { NetworkTable } from "~/components/networkPage/networkTable";
import { CentralNetworkTable } from "~/components/networkPage/centralNetworkTable";
import { OrganizationNetworkTable } from "~/components/organization/networkTable";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/utils/api", () => ({ api: {} }));
jest.mock("~/components/networkPage/networkOptionsModal", () => ({
	__esModule: true,
	default: () => null,
}));

// More than one page of networks
const networks = Array.from({ length: 13 }, (_, index) => ({
	nwid: `network-${String(index).padStart(2, "0")}`,
	name: `Customer ${String.fromCharCode(65 + index)}`,
	description: "",
	members: [],
	networkMembers: [],
	memberCounts: { authorized: 0, total: 0, display: "0" },
}));

describe.each([
	["personal", NetworkTable, "/network/"],
	["central", CentralNetworkTable, "/central/"],
	["organization", OrganizationNetworkTable, "/organization/org-1/"],
])("%s network list search", (_, Table, path) => {
	const push = jest.fn();

	beforeEach(() => {
		jest.useFakeTimers();
		(useRouter as jest.Mock).mockReturnValue({ push, query: { orgid: "org-1" } });
		const List = Table as React.ComponentType<{ tableData: typeof networks }>;
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<List tableData={networks} />
			</NextIntlClientProvider>,
		);
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	const search = (value: string) => {
		const input = screen.getByPlaceholderText(
			enTranslation.commonTable.search.networkSearchPlaceholder,
		);
		fireEvent.change(input, { target: { value } });
		return input;
	};

	it("opens the network that was typed when Enter comes before the debounce", () => {
		fireEvent.keyDown(search("Customer C"), { key: "Enter" });
		expect(push.mock.calls).toEqual([[`${path}network-02`]]);
	});

	it("replaces a filter that was already applied", () => {
		search("Customer C");
		act(() => jest.advanceTimersByTime(500));
		fireEvent.keyDown(search("Customer F"), { key: "Enter" });
		expect(push.mock.calls).toEqual([[`${path}network-05`]]);
	});

	it("finds the match when another page of the list is shown", () => {
		act(() => jest.advanceTimersByTime(500));
		fireEvent.click(screen.getByText(">"));
		fireEvent.keyDown(search("Customer C"), { key: "Enter" });
		expect(push.mock.calls).toEqual([[`${path}network-02`]]);
	});

	it("opens nothing when no network matches", () => {
		fireEvent.keyDown(search("no such network"), { key: "Enter" });
		expect(push).not.toHaveBeenCalled();
	});
});
