import { render, renderHook, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { useEditableColumn } from "~/components/networkByIdPage/networkRoutes/routesEditCell";

jest.mock("next/router", () => ({ useRouter: () => ({ query: { id: "nwid" } }) }));
jest.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
jest.mock("~/utils/api", () => ({
	api: {
		useUtils: jest.fn(),
		network: {
			managedRoutes: { useMutation: () => ({ mutate: jest.fn() }) },
		},
	},
}));

/** Renders the gateway cell of a route. */
const renderGateway = (via: string | null, central: boolean) => {
	const { result } = renderHook(() =>
		useEditableColumn({ refetchNetworkById: jest.fn(), central }),
	);
	const cell = result.current.cell as (context: unknown) => ReactElement;
	const context = {
		getValue: () => via,
		row: { original: { id: "route", via } },
		column: { id: "via" },
	};
	render(<div>{cell(context)}</div>);
};

describe("Gateway of a managed route", () => {
	test("can be edited in a local network", () => {
		renderGateway("10.0.0.1", false);

		expect(screen.getByRole("textbox")).toHaveValue("10.0.0.1");
	});

	test("is plain text in a ZeroTier Central network", () => {
		renderGateway("10.0.0.1", true);
		renderGateway(null, true);

		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(screen.getByText("10.0.0.1")).toBeInTheDocument();
		expect(screen.getByText("LAN")).toBeInTheDocument();
	});
});
