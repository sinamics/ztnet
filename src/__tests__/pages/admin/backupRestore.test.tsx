import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enTranslation from "~/locales/en/common.json";
import BackupRestore from "~/pages/admin/backuprestore";
import { useModalStore } from "~/utils/store";

const restoreBackup = jest.fn();
let mockRestored: (data: object) => void;

jest.mock("~/components/layouts/layout", () => ({
	LayoutAdminAuthenticated: ({ children }) => children,
}));

jest.mock("~/utils/api", () => {
	const mutation = { useMutation: () => ({ mutate: jest.fn(), isPending: false }) };
	return {
		api: {
			admin: {
				listBackups: {
					useQuery: () => ({ data: [], refetch: jest.fn(), isPending: false }),
				},
				createBackup: mutation,
				deleteBackup: mutation,
				downloadBackup: mutation,
				restoreBackup: {
					useMutation: ({ onSuccess }) => {
						mockRestored = onSuccess;
						return { mutate: restoreBackup, isPending: false };
					},
				},
			},
		},
	};
});

const startRestore = () => {
	const { container } = render(
		<NextIntlClientProvider locale="en" messages={enTranslation}>
			<BackupRestore />
		</NextIntlClientProvider>,
	);
	const file = new File(["backup"], "office.tar.gz");
	fireEvent.change(container.querySelector('input[type="file"]'), {
		target: { files: [file] },
	});
	fireEvent.click(screen.getByRole("button", { name: "Restore from File" }));
	act(() => {
		void useModalStore.getState().yesAction();
	});
};

describe("Restore from file", () => {
	beforeEach(() => restoreBackup.mockClear());

	it("restores only when the upload has finished", async () => {
		let finishUpload: (response: unknown) => void;
		global.fetch = jest.fn(
			() =>
				new Promise((resolve) => {
					finishUpload = resolve;
				}),
		) as jest.Mock;

		startRestore();

		await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
		expect(restoreBackup).not.toHaveBeenCalled();

		await act(async () => finishUpload({ ok: true }));
		expect(restoreBackup).toHaveBeenCalledWith({
			fileName: "office.tar.gz",
			restoreDatabase: true,
			restoreZerotier: true,
		});
	});

	it("does not restore when the upload fails", async () => {
		global.fetch = jest.fn().mockResolvedValue({
			ok: false,
			status: 413,
			json: () => Promise.reject(new Error("not JSON")),
		});

		startRestore();

		await waitFor(() => expect(useModalStore.getState().title).toBe("Upload Error"));
		expect(restoreBackup).not.toHaveBeenCalled();
	});

	it("closes the last dialog with its own button", async () => {
		render(
			<NextIntlClientProvider locale="en" messages={enTranslation}>
				<BackupRestore />
			</NextIntlClientProvider>,
		);
		act(() => mockRestored({ restoredDatabase: false }));
		const { content, isOpen } = useModalStore.getState();
		expect(isOpen).toBe(true);

		render(content);
		fireEvent.click(screen.getByRole("button", { name: "Got it!" }));
		expect(useModalStore.getState().isOpen).toBe(false);
	});
});
