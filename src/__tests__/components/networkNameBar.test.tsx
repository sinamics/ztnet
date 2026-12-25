import React, { useRef } from "react";
import { act, render, screen } from "@testing-library/react";
import NetworkNameBar from "~/components/networkByIdPage/networkNameBar";

let notify: (isIntersecting: boolean) => void;
const disconnect = jest.fn();

class MockIntersectionObserver {
	constructor(callback: IntersectionObserverCallback) {
		notify = (isIntersecting) =>
			callback(
				[{ isIntersecting } as IntersectionObserverEntry],
				this as unknown as IntersectionObserver,
			);
	}
	observe = jest.fn();
	disconnect = disconnect;
}

const Page = () => {
	const headingRef = useRef<HTMLDivElement>(null);
	return (
		<>
			<NetworkNameBar name="Office North" nwid="1234567890" headingRef={headingRef} />
			<div ref={headingRef} />
		</>
	);
};

describe("NetworkNameBar", () => {
	const original = global.IntersectionObserver;
	beforeEach(() => {
		global.IntersectionObserver =
			MockIntersectionObserver as unknown as typeof IntersectionObserver;
	});
	afterEach(() => {
		global.IntersectionObserver = original;
	});

	it("shows the name only while the heading is scrolled out of view", () => {
		const { unmount } = render(<Page />);
		act(() => notify(true));
		expect(screen.queryByText("Office North")).not.toBeInTheDocument();

		act(() => notify(false));
		expect(screen.getByText("Office North")).toBeInTheDocument();
		expect(screen.getByText("1234567890")).toBeInTheDocument();

		act(() => notify(true));
		expect(screen.queryByText("Office North")).not.toBeInTheDocument();

		unmount();
		expect(disconnect).toHaveBeenCalled();
	});
});
