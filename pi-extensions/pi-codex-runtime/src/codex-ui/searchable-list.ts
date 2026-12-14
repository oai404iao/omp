import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, getKeybindings, getSelectPageIndex, Input, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { screen } from "./native.js";

export type SearchChoice = { value: string; label: string; searchText: string; active?: boolean; metadata?: string; detail: string };

export function searchableList(ctx: ExtensionContext, title: string, items: SearchChoice[]) {
	return screen<string>(ctx, title, (done, { theme, hint }) => {
		const input = new Input({ prompt: "/ ", placeholder: "Search by model, source (user/bundled), status, or parent…",
			placeholderStyle: text => theme.fg("dim", text) });
		const page = 10;
		let rows = items;
		let index = 0;
		let query = "";
		function filter() {
			query = input.getValue().trim().toLowerCase();
			if (!/[^\s/]/.test(query)) query = "";
			rows = query ? fuzzyFilter(items, query, item => item.searchText) : items;
			const active = rows.findIndex(row => row.active && row.value.toLowerCase().includes(query));
			if (query && active > 0) rows = [rows[active], ...rows.slice(0, active), ...rows.slice(active + 1)];
			index = 0;
		}
		hint("\nType to filter · ↑/↓ navigate · PgUp/PgDn page · Enter select · Esc clear/back");
		return {
			get focused() { return input.focused; },
			set focused(value: boolean) { input.focused = value; },
			invalidate: () => input.invalidate(),
			handleInput(data) {
				const kb = getKeybindings();
				const count = rows.length;
				const jump = getSelectPageIndex(kb, data, index, count, page);
				if (kb.matches(data, "tui.select.cancel")) {
					if (!input.getValue()) return done();
					input.setValue("");
					filter();
				} else if (kb.matches(data, "tui.select.confirm")) {
					if (rows[index]) done(rows[index].value);
				} else if (count && kb.matches(data, "tui.select.up")) index = (index + count - 1) % count;
				else if (count && kb.matches(data, "tui.select.down")) index = (index + 1) % count;
				else if (jump !== undefined) index = jump;
				else {
					const before = input.getValue();
					input.handleInput(data);
					if (before !== input.getValue()) filter();
				}
			},
			render(width) {
				const lines = [...input.render(width), ""];
				if (!rows.length) return [...lines, "  No matching models — press Esc to clear search"];
				const start = Math.max(0, Math.min(index - 5, rows.length - page));
				const column = Math.min(34, Math.max(22, Math.floor(width * 0.38)));
				for (const row of rows.slice(start, start + page)) {
					const selected = row === rows[index];
					const marker = row.active ? " [active]" : "";
					const label = truncateToWidth(row.label, column - visibleWidth(marker)) + marker;
					const text = row.metadata ? `${label}${" ".repeat(column - visibleWidth(label) + 2)}${row.metadata}` : row.label;
					lines.push(selected ? theme.fg("accent", `→ ${text}`) : `  ${text}`);
				}
				const suffix = query ? ` · filtered from ${items.length}` : "";
				lines.push(theme.fg("dim", `  (${index + 1}/${rows.length}${suffix})`), "");
				for (const line of wrapTextWithAnsi(rows[index].detail, Math.max(1, width - 4))) lines.push(`  ${line}`);
				return lines;
			},
		};
	});
}
