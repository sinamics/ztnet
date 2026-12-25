import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NotesEditor } from "~/components/notes/notesEditor";
import enTranslation from "~/locales/en/common.json";

const editor = (
	data: { notes: string; canEdit: boolean } | undefined,
	onSave = jest.fn(),
) => (
	<NextIntlClientProvider locale="en" messages={enTranslation}>
		<NotesEditor data={data} placeholder="Add notes" isSaving={false} onSave={onSave} />
	</NextIntlClientProvider>
);

describe("<NotesEditor />", () => {
	it("saves the edited text and only when it changed", () => {
		const onSave = jest.fn();
		render(editor({ notes: "old", canEdit: true }, onSave));

		const save = screen.getByRole("button", { name: "Save" });
		expect(save).toBeDisabled();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "new" } });
		fireEvent.click(save);
		expect(onSave).toHaveBeenCalledWith("new");
	});

	it("keeps what the user typed when the notes are refetched", () => {
		const { rerender } = render(editor({ notes: "old", canEdit: true }));
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "my text" } });

		rerender(editor({ notes: "changed by someone else", canEdit: true }));
		expect(screen.getByRole("textbox")).toHaveValue("my text");
	});

	it("is read-only without edit access", () => {
		render(editor({ notes: "old", canEdit: false }));

		expect(screen.getByRole("textbox")).toHaveAttribute("readonly");
		expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
		expect(
			screen.getByText("You have read-only access to these notes."),
		).toBeInTheDocument();
	});
});
