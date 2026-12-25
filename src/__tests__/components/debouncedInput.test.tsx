import React, { useState } from "react";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { DebouncedInput } from "~/components/elements/debouncedInput";

const seenOnKeyDown = jest.fn();
const onChange = jest.fn();

// Stands in for a table: Enter acts on the filter that is currently applied
const Parent = () => {
	const [filter, setFilter] = useState("");
	return (
		<>
			<DebouncedInput
				value={filter}
				onChange={(value) => {
					onChange(value);
					setFilter(String(value));
				}}
				onKeyDown={(event) =>
					seenOnKeyDown(event.key, screen.getByTestId("filter").textContent)
				}
			/>
			<span data-testid="filter">{filter}</span>
		</>
	);
};

describe("DebouncedInput", () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	it("waits for the debounce while typing", () => {
		render(<Parent />);
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "office" } });
		expect(screen.getByTestId("filter")).toHaveTextContent("");

		act(() => jest.advanceTimersByTime(500));
		expect(screen.getByTestId("filter")).toHaveTextContent("office");
	});

	it("applies the pending value before the parent handles Enter, and only once", () => {
		render(<Parent />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "office" } });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(seenOnKeyDown).toHaveBeenCalledWith("Enter", "office");

		act(() => jest.advanceTimersByTime(1000));
		expect(onChange.mock.calls).toEqual([["office"]]);
	});

	it("does not apply the pending value on other keys", () => {
		render(<Parent />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "office" } });
		fireEvent.keyDown(input, { key: "Shift" });
		expect(seenOnKeyDown).toHaveBeenCalledWith("Shift", "");
	});

	it("ignores the Enter that confirms input method text", () => {
		render(<Parent />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "网络" } });
		const enter = createEvent.keyDown(input, { key: "Enter", isComposing: true });
		fireEvent(input, enter);
		expect(seenOnKeyDown).not.toHaveBeenCalled();
		expect(onChange).not.toHaveBeenCalled();
	});
});
