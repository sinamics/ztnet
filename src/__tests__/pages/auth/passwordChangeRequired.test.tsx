import { act, render, screen } from "@testing-library/react";
import PasswordChangeRequired from "~/pages/auth/password-change-required";

const listeners: Record<string, (url: string) => void> = {};
const mockPush = jest.fn((url: string) => listeners.routeChangeStart?.(url));
const mockRouter = {
	push: mockPush,
	asPath: "/auth/password-change-required",
	events: {
		on: (name: string, fn: (url: string) => void) => {
			listeners[name] = fn;
		},
		off: (name: string) => {
			delete listeners[name];
		},
		emit: jest.fn(),
	},
};
jest.mock("next/router", () => ({ useRouter: () => mockRouter }));
jest.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
jest.mock("~/components/layouts/layout", () => ({ LayoutPublic: () => null }));
jest.mock("~/hooks/useTrpcApiHandler", () => ({
	useTrpcApiErrorHandler: () => jest.fn(),
	useTrpcApiSuccessHandler: () => jest.fn(),
}));

let onSuccess: (data: unknown, variables: unknown) => void;
jest.mock("~/utils/api", () => ({
	api: {
		auth: {
			// not refetched after the change, so it keeps its old value
			me: { useQuery: () => ({ data: { requestChangePassword: true } }) },
			update: {
				useMutation: (options: { onSuccess: typeof onSuccess }) => {
					onSuccess = options.onSuccess;
					return { mutate: jest.fn() };
				},
			},
		},
	},
}));

describe("required password change", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	it("cannot be left before the password is changed", () => {
		render(<PasswordChangeRequired />);
		expect(() => listeners.routeChangeStart("/network")).toThrow();
	});

	it("goes on after the password is changed", () => {
		render(<PasswordChangeRequired />);
		act(() => {
			onSuccess(undefined, { newPassword: "NewPass123!" });
		});
		expect(
			screen.getByText("authPages.passwordChangeRequired.updatingTitle"),
		).toBeTruthy();

		act(() => jest.advanceTimersByTime(1000));
		expect(mockPush).toHaveBeenCalledWith("/");
		expect(mockPush.mock.results[0].type).toBe("return");
	});
});
