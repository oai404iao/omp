import { DynamicBorder, getSelectListTheme, getSettingsListTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, Input, Key, matchesKey, SelectList, SettingsList, Spacer, Text, truncateToWidth,
	type Component, type SelectItem, type SettingItem } from "@earendil-works/pi-tui";

function screen<T>(ctx: ExtensionContext, title: string, build: (done: (value: T) => void, heading: Text) => Component, footer = "") {
	return ctx.ui.custom<T | undefined>((tui, theme, _keys, done) => {
		const container = new Container();
		const heading = new Text(title.replace(/^Warnings: .+$/m, line => theme.fg("warning", line)), 1, 0);
		const body = build(done, heading);
		container.addChild(new DynamicBorder(line => theme.fg("border", line)));
		container.addChild(heading);
		container.addChild(new Spacer());
		container.addChild(body);
		if (footer) container.addChild(new Text(footer, 1, 0));
		container.addChild(new DynamicBorder(line => theme.fg("border", line)));
		return {
			capturesViewportInput: true,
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

export function select(ctx: ExtensionContext, title: string, items: SelectItem[], footer: string) {
	return screen<string | undefined>(ctx, title, done => {
		const list = new SelectList(items, 10, getSelectListTheme(), { maxPrimaryColumnWidth: 48 });
		list.onSelect = item => done(item.value);
		list.onCancel = () => done(undefined);
		return list;
	}, footer);
}

export function editSettings(ctx: ExtensionContext, items: SettingItem[], change: (key: string, value: string) => string, title: string, save: string) {
	return screen<boolean>(ctx, title, (done, heading) => {
		for (const item of items) {
			if (item.values) continue;
			item.submenu = (current, close) => {
				const input = new Input({ prompt: `${item.label}: ` });
				input.focused = true;
				input.setValue(current);
				input.onEscape = () => close();
				input.onSubmit = value => {
					if (value.trim()) close(value.trim());
					else heading.setText(`${title}\n${item.label} cannot be empty.`);
				};
				return input;
			};
		}
		const rows = [...items, { id: save, label: save, currentValue: "", values: [""] }];
		return new SettingsList(rows, 10, getSettingsListTheme(), (id, value) => {
			if (id === save) done(true);
			else heading.setText(change(id, value));
		}, () => done(false));
	});
}

export function readOnly(ctx: ExtensionContext, title: string, content: string) {
	return screen<void>(ctx, title, done => {
		const text = new Text(content, 1, 0);
		const page = 12;
		let offset = 0;
		return {
			invalidate: () => text.invalidate(),
			render(width) {
				const lines = text.render(width);
				offset = Math.max(0, Math.min(offset, lines.length - page));
				return [...lines.slice(offset, offset + page), "", ` ${offset + 1}–${Math.min(offset + page, lines.length)} of ${lines.length} · ↑/↓ scroll · Esc back`];
			},
			handleInput(data) {
				if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter)) done();
				else if (matchesKey(data, Key.down)) offset++;
				else if (matchesKey(data, Key.up)) offset--;
				else if (matchesKey(data, Key.pageDown)) offset += page;
				else if (matchesKey(data, Key.pageUp)) offset -= page;
			},
		};
	});
}
