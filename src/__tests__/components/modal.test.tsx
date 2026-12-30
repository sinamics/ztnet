import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import Modal from "~/components/shared/modal";
import enTranslation from "~/locales/en/common.json";
import { useModalStore } from "~/utils/store";

const mockListeners: Record<string, (url: string) => void> = {};
const mockEvents = {
	on: (name: string, listener: (url: string) => void) => {
		mockListeners[name] = listener;
	},
	off: (name: string) => {
		delete mockListeners[name];
	},
};
jest.mock("next/router", () => ({ useRouter: () => ({ events: mockEvents }) }));

jest.mock("usehooks-ts", () => ({ useOnClickOutside: jest.fn() }));

const yesAction = jest.fn();
const open = (data: object) => act(() => useModalStore.getState().callModal(data));

describe("Modal", () => {
	beforeEach(() => {
		yesAction.mockReset();
		useModalStore.getState().closeModal();
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<Modal />
			</NextIntlClientProvider>,
		);
	});

	const dialog = () => screen.getByRole("dialog", { hidden: true });

	test("renders modal with title, description, and content", () => {
		open({
			title: "Test title",
			description: "Test description",
			content: <div>Test content</div>,
		});
		expect(dialog()).toHaveClass("modal-open");
		expect(screen.getByText("Test title")).toBeInTheDocument();
		expect(screen.getByText("Test description")).toBeInTheDocument();
		expect(screen.getByText("Test content")).toBeInTheDocument();
	});

	test("runs the action and closes on yes", () => {
		open({ title: "Delete it?", yesAction });
		fireEvent.click(screen.getByText("Yes"));
		expect(yesAction).toHaveBeenCalledTimes(1);
		expect(dialog()).not.toHaveClass("modal-open");
	});

	test("closes without running the action on cancel", () => {
		open({ title: "Delete it?", yesAction });
		fireEvent.click(screen.getByText("Cancel"));
		expect(yesAction).not.toHaveBeenCalled();
		expect(dialog()).not.toHaveClass("modal-open");
	});

	test("renders close button when yesAction is not provided", () => {
		open({ title: "Test title" });
		expect(screen.queryByText("Yes")).not.toBeInTheDocument();
		fireEvent.click(screen.getByText("Close"));
		expect(dialog()).not.toHaveClass("modal-open");
	});

	test("does not render buttons when showButtons is false", () => {
		open({ title: "Test title", showButtons: false, yesAction });
		expect(screen.queryByText("Yes")).not.toBeInTheDocument();
		expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
		expect(screen.queryByText("Close")).not.toBeInTheDocument();
	});

	test("does not offer the action of the previous modal", () => {
		open({ title: "Delete it?", description: "Really?", yesAction });
		open({ title: "Options", content: <div>Test content</div> });
		expect(dialog()).toHaveClass("modal-open");
		expect(screen.queryByText("Yes")).not.toBeInTheDocument();
		expect(screen.queryByText("Really?")).not.toBeInTheDocument();
		expect(screen.getByText("Close")).toBeInTheDocument();
	});

	test("keeps a modal open that the action opens", () => {
		yesAction.mockImplementation(() =>
			useModalStore.getState().callModal({ title: "Second step" }),
		);
		open({ title: "First step", yesAction });
		fireEvent.click(screen.getByText("Yes"));
		expect(dialog()).toHaveClass("modal-open");
		expect(screen.getByText("Second step")).toBeInTheDocument();
	});

	test("closes when another page opens", () => {
		open({ title: "Test title" });
		act(() => mockListeners.routeChangeStart("/network"));
		expect(dialog()).not.toHaveClass("modal-open");
	});
});
