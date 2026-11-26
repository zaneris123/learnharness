"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { LhViewMessage, LhViewPart } from "@/src/core";

/**
 * Lazy transcript parts (owner, iPad chat-load round, 2026-11-26).
 *
 * A long chat projects into a FEW huge assistant groups (one real chat:
 * 6 view messages, 101 parts in one group, ~2,200 KaTeX nodes), so the
 * server render, the HTML and the client hydration all paid for every
 * part on open. Now only the newest EAGER_PART_COUNT lazy-eligible parts
 * render up front — on the server and on the client's first render alike,
 * so hydration matches — and every older one is a height-estimated
 * placeholder that renders once it comes within one viewport of the
 * transcript's visible area. A rendered part STAYS rendered (owner).
 *
 * revealAll() renders everything at once: the find bar calls it on open
 * (complete results), message/citation jumps call it before locating
 * their target (true heights above it).
 */

/** Newest lazy-eligible parts rendered immediately (owner: ~12). */
export const EAGER_PART_COUNT = 12;

/** Parts that may start as placeholders. Plugin problem/question cards
 *  can be live and interactive, so they always render. */
export function isLazyPart(part: LhViewPart): boolean {
	if (part.pluginProblem || part.pluginQuestion) return false;
	return part.type === "text" || part.type === "reasoning" || part.type === "data-plan-block" || part.type.startsWith("tool-");
}

export function partKey(messageIndex: number, partIndex: number): string {
	return `${messageIndex}:${partIndex}`;
}

/** Keys of the newest `count` lazy-eligible assistant parts, counted from
 *  the end of the transcript. Pure: the server and client agree. */
export function eagerPartKeys(messages: readonly LhViewMessage[], count = EAGER_PART_COUNT): Set<string> {
	const keys = new Set<string>();
	for (let mi = messages.length - 1; mi >= 0 && keys.size < count; mi--) {
		const message = messages[mi]!;
		if (message.role !== "assistant") continue;
		for (let pi = message.parts.length - 1; pi >= 0 && keys.size < count; pi--) {
			if (isLazyPart(message.parts[pi]!)) keys.add(partKey(mi, pi));
		}
	}
	return keys;
}

/** Placeholder height for a markdown text part: roughly wrapped lines plus
 *  paragraph spacing. Only scrollbar accuracy depends on it. */
export function estimateTextHeight(text: string): number {
	const lines = Math.ceil(text.length / 85);
	const paragraphs = text.split(/\n\s*\n/).length;
	return Math.min(3000, Math.max(24, lines * 22 + (paragraphs - 1) * 14));
}

export const PART_ESTIMATE = {
	reasoning: 28,
	answeredCard: 160,
	planBlock: 200,
	tool: 36,
} as const;

/** onVisible(above): above = the placeholder sat wholly above the visible area. */
type Observe = (element: Element, onVisible: (above: boolean) => void) => () => void;

export type LazyPartsValue = {
	allRevealed: boolean;
	revealAll: () => void;
	observe: Observe | null;
};

/** No provider = render everything (other surfaces, tests). */
const LazyPartsContext = createContext<LazyPartsValue>({ allRevealed: true, revealAll: () => {}, observe: null });

export const LazyPartsProvider = LazyPartsContext.Provider;

export function useLazyParts(): LazyPartsValue {
	return useContext(LazyPartsContext);
}

/** Owner state for one transcript: the reveal-all latch plus ONE shared
 *  IntersectionObserver rooted at the transcript scroller. */
export function useLazyPartsState(root: HTMLElement | null): LazyPartsValue {
	const [allRevealed, setAllRevealed] = useState(false);
	const revealAll = useCallback(() => setAllRevealed(true), []);
	const callbacks = useRef(new Map<Element, (above: boolean) => void>());
	const [observer, setObserver] = useState<IntersectionObserver | null>(null);
	useEffect(() => {
		if (!root || typeof IntersectionObserver === "undefined") return;
		const map = callbacks.current;
		const io = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				const onVisible = map.get(entry.target);
				if (!onVisible) continue;
				map.delete(entry.target);
				io.unobserve(entry.target);
				onVisible(entry.rootBounds !== null && entry.boundingClientRect.bottom <= entry.rootBounds.top);
			}
		}, { root, rootMargin: "100% 0px" });
		setObserver(io);
		return () => {
			io.disconnect();
			setObserver(null);
		};
	}, [root]);
	const observe = useMemo<Observe | null>(() => observer && ((element, onVisible) => {
		callbacks.current.set(element, onVisible);
		observer.observe(element);
		return () => {
			callbacks.current.delete(element);
			observer.unobserve(element);
		};
	}), [observer]);
	return useMemo(() => ({ allRevealed, revealAll, observe }), [allRevealed, revealAll, observe]);
}

let nativeAnchoring: boolean | null = null;
/** Browsers with CSS scroll anchoring keep the viewport steady themselves;
 *  only the others get the manual correction (never both at once). */
function hasNativeScrollAnchoring(): boolean {
	if (nativeAnchoring === null) nativeAnchoring = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");
	return nativeAnchoring;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
	for (let node = element.parentElement; node; node = node.parentElement) {
		const style = getComputedStyle(node);
		if (/(auto|scroll)/.test(style.overflowY)) return node;
	}
	return null;
}

/**
 * One transcript part: a placeholder of `estimate` px until it is eager,
 * revealed, or near the viewport — then the real content, for good.
 *
 * `box`: keep a real block box after reveal (text parts: the wrapper owns
 * the message anchor id and scroll margin). Otherwise the rendered wrapper
 * is display:contents, so the message layout is exactly what it was
 * before (a part that renders nothing adds no flex gap).
 */
export function LazyPart({ eager, estimate, box = false, className, style, children, ...rest }: {
	eager: boolean;
	estimate: number;
	box?: boolean;
	children: ReactNode;
	"data-source-message-id"?: string;
} & HTMLAttributes<HTMLDivElement>) {
	const { allRevealed, observe } = useLazyParts();
	const [shown, setShown] = useState(eager || allRevealed);
	// Latch: a part that was eager (or revealed) stays rendered after newer
	// parts push it out of the eager window.
	if (!shown && (eager || allRevealed)) setShown(true);
	const ref = useRef<HTMLDivElement | null>(null);
	// Set by the observer when the placeholder was above the visible area.
	const revealedAbove = useRef(false);

	useEffect(() => {
		if (shown || !observe || !ref.current) return;
		return observe(ref.current, (above) => {
			revealedAbove.current = above;
			setShown(true);
		});
	}, [shown, observe]);

	// A placeholder ABOVE the visible area that grows pushes the reader's
	// content down; scroll by the difference where the browser won't.
	useLayoutEffect(() => {
		if (!shown || !revealedAbove.current) return;
		revealedAbove.current = false;
		const element = ref.current;
		if (!element || hasNativeScrollAnchoring()) return;
		const root = scrollParent(element);
		if (!root) return;
		let height: number;
		if (box) height = element.getBoundingClientRect().height;
		else {
			const range = element.ownerDocument.createRange();
			range.selectNodeContents(element);
			height = element.childNodes.length > 0 ? range.getBoundingClientRect().height : 0;
		}
		root.scrollTop += height - estimate;
	}, [shown, estimate, box]);

	if (!shown) {
		return <div ref={ref} {...rest} className={className} data-lazy-part="" aria-hidden="true" style={{ ...style, height: estimate }} />;
	}
	return (
		<div ref={ref} {...rest} className={className} style={box ? style : { ...style, display: "contents" }}>
			{children}
		</div>
	);
}
