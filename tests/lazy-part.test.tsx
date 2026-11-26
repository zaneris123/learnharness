import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import type { LhViewMessage } from "../src/core/view.ts";
import { EAGER_PART_COUNT, LazyPart, LazyPartsProvider, eagerPartKeys, estimateTextHeight, isLazyPart, partKey } from "../components/lazy-part.tsx";

const text = (t: string) => ({ type: "text", text: t });
const step = { type: "step-start" };

describe("eagerPartKeys", () => {
	it("keeps the newest lazy-eligible assistant parts, counted from the end", () => {
		const messages: LhViewMessage[] = [
			{ id: "a1", role: "assistant", parts: [text("old 1"), step, text("old 2")] },
			{ id: "u1", role: "user", parts: [text("question")] },
			{ id: "a2", role: "assistant", parts: [step, text("new 1"), { type: "reasoning", text: "r" }, step, { type: "tool-quiz", state: "output-available" }] },
		];
		const keys = eagerPartKeys(messages, 4);
		// a2's three eligible parts, then the newest eligible part of a1.
		assert.deepEqual([...keys].sort(), [partKey(0, 2), partKey(2, 1), partKey(2, 2), partKey(2, 4)].sort());
	});

	it("never counts step markers, user messages or plugin cards", () => {
		assert.equal(isLazyPart(step), false);
		assert.equal(isLazyPart({ type: "tool-quiz", pluginQuestion: { status: "present" } as never }), false);
		assert.equal(isLazyPart({ type: "tool-x", pluginProblem: {} as never }), false);
		const messages: LhViewMessage[] = [{ id: "u", role: "user", parts: [text("hi")] }];
		assert.equal(eagerPartKeys(messages).size, 0);
	});

	it("defaults to the owner's count of 12", () => {
		const parts = Array.from({ length: 40 }, (_, i) => text(`p${i}`));
		const keys = eagerPartKeys([{ id: "a", role: "assistant", parts }]);
		assert.equal(EAGER_PART_COUNT, 12);
		assert.equal(keys.size, 12);
		assert.ok(keys.has(partKey(0, 39)) && keys.has(partKey(0, 28)) && !keys.has(partKey(0, 27)));
	});
});

describe("estimateTextHeight", () => {
	it("grows with length and paragraphs, within bounds", () => {
		assert.equal(estimateTextHeight(""), 24);
		assert.ok(estimateTextHeight("x".repeat(850)) > estimateTextHeight("x".repeat(85)));
		assert.ok(estimateTextHeight("a\n\nb\n\nc") > estimateTextHeight("abc"));
		assert.equal(estimateTextHeight("x".repeat(1_000_000)), 3000);
	});
});

describe("LazyPart server render", () => {
	const value = { allRevealed: false, revealAll() {}, observe: null };

	it("renders a height placeholder for a non-eager part, keeping its anchor id", () => {
		const html = renderToString(
			<LazyPartsProvider value={value}>
				<LazyPart eager={false} estimate={123} box id="msg-anchor" className="lh-source-passage"><p>heavy content</p></LazyPart>
			</LazyPartsProvider>,
		);
		assert.match(html, /data-lazy-part/);
		assert.match(html, /height:123px/);
		assert.match(html, /id="msg-anchor"/);
		assert.doesNotMatch(html, /heavy content/);
	});

	it("renders eager parts in full", () => {
		const html = renderToString(
			<LazyPartsProvider value={value}>
				<LazyPart eager estimate={123}><p>heavy content</p></LazyPart>
			</LazyPartsProvider>,
		);
		assert.match(html, /heavy content/);
		assert.match(html, /display:contents/);
	});

	it("renders everything once revealed, or with no provider", () => {
		const revealed = renderToString(
			<LazyPartsProvider value={{ ...value, allRevealed: true }}>
				<LazyPart eager={false} estimate={123}><p>heavy content</p></LazyPart>
			</LazyPartsProvider>,
		);
		assert.match(revealed, /heavy content/);
		assert.match(renderToString(<LazyPart eager={false} estimate={1}><p>heavy content</p></LazyPart>), /heavy content/);
	});
});
