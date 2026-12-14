import { DynamicBorder, getSelectListTheme, getSettingsListTheme, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, Input, isFocusable, Key, matchesKey, SelectList, SettingsList, Spacer, Text, truncateToWidth,
	type Component, type SelectItem, type SettingItem } from "@earendil-works/pi-tui";

type Frame = { theme: Theme; title: (text: string) => void; hint: (text: string) => void };

function accent(theme: Theme, text: string) {
	return theme.fg("accent", typeof theme.bold === "function" ? theme.bold(text) : text);
}

export function screen<T>(ctx: ExtensionContext, title: string, build: (done: (value?: T) => void, frame: Frame) => Component) {
	return ctx.ui.custom<T | undefined>((tui, theme, _keys, done) => {
		const container = new Container();
		const heading = new Text("", 1, 0);
		const footer = new Text("", 1, 0);
		const frame: Frame = {
			theme,
			title(text) {
				const [first, ...lines] = text.split("\n");
				heading.setText([first.includes("* unsaved") || first.endsWith("[disabled]") ? theme.fg("warning", first) : accent(theme, first),
					...lines.map(line => line.startsWith("Warnings:") ? theme.fg("warning", line) : line)].join("\n"));
			},
			hint: text => footer.setText(text),
		};
		frame.title(title);
		const body = build(done, frame);
		container.addChild(new DynamicBorder(line => theme.fg("border", line)));
		container.addChild(heading);
		container.addChild(new Spacer());
		container.addChild(body);
		container.addChild(footer);
		container.addChild(new DynamicBorder(line => theme.fg("border", line)));
		return {
			capturesViewportInput: true,
			get focused() { return isFocusable(body) && body.focused; },
			set focused(value: boolean) { if (isFocusable(body)) body.focused = value; },
			render: width => container.render(width).map(line => truncateToWidth(line, width)),
			invalidate: () => container.invalidate(),
			handleInput(data) {
				if (matchesKey(data, Key.ctrl("c"))) return done(undefined);
				body.handleInput?.(data);
				tui.requestRender();
			},
		};
	});
}

const shortcut = "Ctrl+S save & apply · Esc twice to discard unsaved changes";

function editor(list: SettingsList | SelectList, frame: Frame, pending: () => number, save: () => void, submenu = () => false): Component {
	let armed = false;
	const hint = list instanceof SelectList ? "↑/↓ navigate · Enter edit · Ctrl+S save & apply · Esc twice to discard" : shortcut;
	frame.hint(hint);
	return {
		render: width => list.render(width),
		invalidate: () => list.invalidate(),
		handleInput(data) {
			if (submenu()) return list.handleInput(data);
			const count = pending();
			if (count && !armed && matchesKey(data, Key.escape)) {
				armed = true;
				return frame.hint(frame.theme.fg("warning", `Unsaved changes (${count}) — press Esc again to discard, or Ctrl+S to save.`));
			}
			armed = false;
			frame.hint(hint);
			if (matchesKey(data, Key.ctrl("s"))) return count ? save() : frame.hint("No unsaved changes.");
			list.handleInput(data);
		},
	};
}

export function select(ctx: ExtensionContext, title: string, items: SelectItem[], footer: string, edit?: { pending: number; save: string }) {
	return screen<string>(ctx, title, (done, frame) => {
		const list = new SelectList(items, 10, getSelectListTheme(), { minPrimaryColumnWidth: 22, maxPrimaryColumnWidth: edit ? 27 : 26 });
		list.onSelect = item => {
			if (edit && item.value === edit.save && !edit.pending) return frame.hint("No unsaved changes.");
			done(item.value);
		};
		list.onCancel = () => done();
		if (!edit) {
			frame.hint("\n↑/↓ navigate · Enter open · Esc close");
			return list;
		}
		const body = editor(list, frame, () => edit.pending, () => { if (items.some(item => item.value === edit.save)) done(edit.save); });
		const preview = new Text(footer, 1, 0);
		return { ...body, render: width => [...body.render(width), ...preview.render(width), ""] };
	});
}

export function editSettings(ctx: ExtensionContext, items: SettingItem[], change: (key: string, value: string) => string,
	title: string, save: string, pending: () => number) {
	return screen<boolean>(ctx, title, (done, frame) => {
		let submenu = false;
		for (const item of items) {
			if (item.values) continue;
			item.submenu = (current, close) => {
				submenu = true;
				const input = new Input({ prompt: `${item.label}: ` });
				input.focused = true;
				input.setValue(current);
				const finish = (value?: string) => {
					submenu = false;
					frame.hint(shortcut);
					close(value);
				};
				frame.hint("Enter accept · Esc cancel");
				input.onEscape = () => finish();
				input.onSubmit = value => value.trim() ? finish(value.trim()) : frame.hint(`${item.label} cannot be empty.`);
				return input;
			};
		}
		const status = () => pending() ? `${pending()} pending (Ctrl+S)` : "no changes";
		const rows = [...items, { id: save, label: save, currentValue: status(), values: [status()],
			description: "Review changed keys, write config.json (0600), and apply immediately (shortcut: Ctrl+S)." }];
		const list = new SettingsList(rows, 10, getSettingsListTheme(), (id, value) => {
			if (id === save) return done(true);
			frame.title(change(id, value));
			list.updateValue(save, status());
		}, () => done(false));
		return editor(list, frame, pending, () => done(true), () => submenu);
	});
}

export function readOnly(ctx: ExtensionContext, title: string, sections: { title: string; lines: string[] }[]) {
	return screen<void>(ctx, title, (done, frame) => {
		const text = new Text(sections.map(section => [accent(frame.theme, section.title), ...section.lines.map(line => `  ${line}`)].join("\n")).join("\n\n"), 1, 0);
		const page = 12;
		let offset = 0;
		return {
			invalidate: () => text.invalidate(),
			render(width) {
				const lines = text.render(width);
				offset = Math.max(0, Math.min(offset, lines.length - page));
				frame.hint(`\n${offset + 1}–${Math.min(offset + page, lines.length)} of ${lines.length} · ↑/↓ scroll · PgUp/PgDn page · Home/End · Esc back`);
				return lines.slice(offset, offset + page);
			},
			handleInput(data) {
				if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter)) done();
				else if (matchesKey(data, Key.down)) offset++;
				else if (matchesKey(data, Key.up)) offset--;
				else if (matchesKey(data, Key.pageDown)) offset += page;
				else if (matchesKey(data, Key.pageUp)) offset -= page;
				else if (matchesKey(data, Key.home)) offset = 0;
				else if (matchesKey(data, Key.end)) offset = Infinity;
			},
		};
	});
}
