import "../__mocks__/networkById";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useRouter } from "next/router";
import en from "~/locales/en/common.json";
import { api } from "~/utils/api";
import { NetworkManageFieldset } from "~/components/networkByIdPage/networkConfigFieldset";
import { AuthorizedCell } from "~/components/networkByIdPage/table/members/cells/AuthorizedCell";

jest.mock("next/router", () => ({ useRouter: jest.fn() }));

const withMessages = ({ children }: { children: React.ReactNode }) => (
	<NextIntlClientProvider locale="en" messages={en}>
		{children}
	</NextIntlClientProvider>
);

describe("network page permissions", () => {
	const renderButton = (data: unknown) => {
		(useRouter as jest.Mock).mockReturnValue({ query: { id: "nwid-1" } });
		api.network.getNetworkById.useQuery = jest.fn().mockReturnValue({ data });
		render(
			<NetworkManageFieldset>
				<button type="button">Change</button>
			</NetworkManageFieldset>,
		);
		return screen.getByRole("button", { name: "Change" });
	};

	it("disables controls for roles below USER", () => {
		expect(renderButton({ canManageNetwork: false })).toBeDisabled();
	});

	it("keeps controls enabled for USER", () => {
		expect(renderButton({ canManageNetwork: true })).toBeEnabled();
	});

	it("does not disable anything before the permissions are known", () => {
		expect(renderButton(undefined)).toBeEnabled();
	});

	it("disables the authorize checkbox only when told to", () => {
		const { rerender } = render(
			<AuthorizedCell checked deAuthorizeWarning={false} onAuthorize={jest.fn()} />,
			{ wrapper: withMessages },
		);
		expect(screen.getByRole("checkbox")).toBeEnabled();
		rerender(
			<AuthorizedCell
				checked
				disabled
				deAuthorizeWarning={false}
				onAuthorize={jest.fn()}
			/>,
		);
		expect(screen.getByRole("checkbox")).toBeDisabled();
	});
});
