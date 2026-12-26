/**
 * Mail templates interpolate the tags listed in the admin UI. The output has to
 * match EJS for every tag a template uses.
 */
import ejs from "ejs";
import { mailTemplateMap, renderTemplateString } from "~/utils/mail";

jest.mock("~/server/db", () => ({ prisma: {} }));

const SAMPLE_DATA: Record<string, unknown> = {
	toEmail: "alice@example.com",
	toName: "Alice",
	fromName: "Bob",
	fromAdmin: "Bob",
	fromOrganization: "Acme",
	invitationLink: "https://ztnet.network/invite?token=abc",
	forgotLink: "https://ztnet.network/reset-password",
	verifyLink: "https://ztnet.network/verify-email",
	notificationMessage: "Something happened",
	nwid: "8056c2e21c000001",
	accessTime: "2026-12-25T00:00:00.000Z",
	ipAddress: "192.168.1.1",
	browserInfo: "Test Browser (Test OS)",
	accountPageUrl: "https://ztnet.network/account",
};

describe("renderTemplateString", () => {
	it("renders every default template exactly as EJS did", () => {
		for (const makeTemplate of Object.values(mailTemplateMap)) {
			const { subject, body } = makeTemplate();
			expect(renderTemplateString(subject, SAMPLE_DATA)).toBe(
				ejs.render(subject, SAMPLE_DATA),
			);
			expect(renderTemplateString(body, SAMPLE_DATA)).toBe(ejs.render(body, SAMPLE_DATA));
			// And no template tag survives in the output.
			expect(renderTemplateString(body, SAMPLE_DATA)).not.toMatch(/<%/);
		}
	});

	it("substitutes a tag and HTML-escapes the value like EJS", () => {
		const out = renderTemplateString("Hi <%= toName %>", {
			toName: '<b>"Al"</b>',
		});
		expect(out).toBe("Hi &lt;b&gt;&#34;Al&#34;&lt;/b&gt;");
		expect(out).toBe(ejs.render("Hi <%= toName %>", { toName: '<b>"Al"</b>' }));
	});

	it("leaves backslashes and newlines in values untouched", () => {
		const value = "DOMAIN\\alice\nsecond";
		expect(
			renderTemplateString("<%= notificationMessage %>", {
				notificationMessage: value,
			}),
		).toBe(value);
	});

	it.each([
		["no spaces", "<%=toName%>"],
		["single spaces", "<%= toName %>"],
		["extra spaces", "<%=   toName   %>"],
		["newline trim marker", "<%= toName -%>"],
	])("handles whitespace variant: %s", (_label, tag) => {
		expect(renderTemplateString(tag, { toName: "Alice" })).toBe("Alice");
	});

	it("supports the raw (unescaped) <%- tag %> form", () => {
		const data = { body: "<i>hi</i>" };
		expect(renderTemplateString("<%- body %>", data)).toBe("<i>hi</i>");
		expect(renderTemplateString("<%- body %>", data)).toBe(
			ejs.render("<%- body %>", data),
		);
	});

	it("resolves dotted property access against the data", () => {
		expect(renderTemplateString("<%= org.name %>", { org: { name: "Acme" } })).toBe(
			"Acme",
		);
	});

	it("turns <%% into a literal <%", () => {
		expect(renderTemplateString("a <%% b", {})).toBe("a <% b");
	});

	it("renders an unknown variable as empty", () => {
		expect(renderTemplateString("[<%= missing %>]", {})).toBe("[]");
	});
});

describe("renderTemplateString - unsupported tags in older templates", () => {
	it("does not evaluate expressions inside a tag", () => {
		const out = renderTemplateString("MARK-<%= 7*7 %>-<%= [].constructor.name %>", {});
		expect(out).toBe("MARK--");
		expect(out).not.toContain("49");
		expect(out).not.toContain("Array");
	});

	it("leaves out a tag that is not a plain variable", () => {
		const tpl = 'x<%= helper.run("something") %>y';
		expect(renderTemplateString(tpl, {})).toBe("xy");
	});

	it("leaves out scriptlet and comment tags", () => {
		expect(renderTemplateString("a<% doThing() %>b", {})).toBe("ab");
		expect(renderTemplateString("a<%# comment %>b", {})).toBe("ab");
	});

	it("never throws on a malformed template", () => {
		expect(() => renderTemplateString("<%= %><% <%= a", { a: "x" })).not.toThrow();
	});
});
