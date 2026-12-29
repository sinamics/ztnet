import React from "react";
import { render, screen } from "@testing-library/react";
import { useRouter } from "next/router";
import { NextIntlClientProvider } from "next-intl";
import en from "~/locales/en/common.json";
import de from "~/locales/de/common.json";
import { NetworkTable } from "~/components/networkPage/networkTable";
import { CentralNetworkTable } from "~/components/networkPage/centralNetworkTable";
import { OrganizationNetworkTable } from "~/components/organization/networkTable";
import { RelativeTime } from "~/components/shared/relativeTime";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));
jest.mock("~/utils/api", () => ({ api: {} }));
jest.mock("~/components/networkPage/networkOptionsModal", () => ({
	__esModule: true,
	default: () => null,
}));

const inEnglish = (children: React.ReactNode) => (
	<NextIntlClientProvider locale="en" messages={en}>
		{children}
	</NextIntlClientProvider>
);
const inGerman = (children: React.ReactNode) => (
	<NextIntlClientProvider locale="de" messages={de}>
		{children}
	</NextIntlClientProvider>
);

describe("switching the language without a page reload", () => {
	beforeEach(() => {
		(useRouter as jest.Mock).mockReturnValue({ push: jest.fn(), query: {} });
	});

	it.each([
		["personal", NetworkTable],
		["central", CentralNetworkTable],
		["organization", OrganizationNetworkTable],
	])("translates the headers of the %s network table", (_, Table) => {
		const List = Table as React.ComponentType<{ tableData: unknown[] }>;
		const tableData = [];
		const { rerender } = render(inEnglish(<List tableData={tableData} />));
		expect(screen.getByText(en.commonTable.header.description)).toBeInTheDocument();

		rerender(inGerman(<List tableData={tableData} />));
		expect(screen.getByText(de.commonTable.header.description)).toBeInTheDocument();
		expect(screen.queryByText(en.commonTable.header.description)).toBeNull();
	});

	it("translates relative times in the past and in the future", () => {
		const day = 24 * 60 * 60 * 1000;
		const times = (
			<>
				<RelativeTime date={Date.now() - 3 * day} />
				<RelativeTime date={Date.now() + 5 * day + 1000} />
			</>
		);
		const { rerender } = render(inEnglish(times));
		expect(screen.getByText("3 days ago")).toBeInTheDocument();
		expect(screen.getByText("in 5 days")).toBeInTheDocument();

		rerender(inGerman(times));
		expect(screen.getByText("vor 3 Tagen")).toBeInTheDocument();
		expect(screen.getByText("in 5 Tagen")).toBeInTheDocument();
	});
});
