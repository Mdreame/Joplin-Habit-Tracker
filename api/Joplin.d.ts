import { ContentScriptType, ModelType, SettingItem } from './types';

interface JoplinData {
	get(path: string[], query?: Record<string, any>): Promise<any>;
	put(path: string[], query: Record<string, any> | null, body: any): Promise<any>;
	post(path: string[], query: Record<string, any> | null, body: any): Promise<any>;
	delete(path: string[]): Promise<void>;
	userDataGet<T>(itemType: ModelType, itemId: string, key: string): Promise<T>;
	userDataSet<T>(itemType: ModelType, itemId: string, key: string, value: T): Promise<void>;
	userDataDelete(itemType: ModelType, itemId: string, key: string): Promise<void>;
}

interface JoplinContentScripts {
	register(type: ContentScriptType, id: string, scriptPath: string): Promise<void>;
	onMessage(id: string, callback: (message: any) => any): Promise<void>;
}

interface PanelHandle { }

interface JoplinViewsPanels {
	create(id: string): Promise<PanelHandle>;
	setHtml(handle: PanelHandle, html: string): Promise<void>;
	addScript(handle: PanelHandle, scriptPath: string): Promise<void>;
	onMessage(handle: PanelHandle, callback: (message: any) => any): Promise<void>;
	postMessage(handle: PanelHandle, message: any): Promise<void>;
	show(handle: PanelHandle, show?: boolean): Promise<void>;
	visible(handle: PanelHandle): Promise<boolean>;
}

interface JoplinViewsToolbarButtons {
	create(id: string, commandName: string, location: string): Promise<void>;
}

interface JoplinViews {
	panels: JoplinViewsPanels;
	toolbarButtons: JoplinViewsToolbarButtons;
}

interface JoplinSettings {
	registerSection(name: string, section: { label: string; iconName?: string }): Promise<void>;
	registerSettings(settings: Record<string, SettingItem>): Promise<void>;
	value(key: string): Promise<any>;
	setValue(key: string, value: any): Promise<void>;
	globalValues(keys: string[]): Promise<any[]>;
	onChange(callback: (event: { key: string }) => void): Promise<void>;
}

interface JoplinWorkspace {
	selectedNote(): Promise<any>;
	onNoteSelectionChange(callback: (event: { value: string[] }) => void): Promise<void>;
	onSyncComplete(callback: () => Promise<void> | void): Promise<void>;
}

interface Command {
	name: string;
	label?: string;
	iconName?: string;
	execute(...args: any[]): Promise<any>;
	enabledCondition?: string;
}

interface JoplinCommands {
	register(command: Command): Promise<void>;
	execute(commandName: string, ...args: any[]): Promise<any>;
}

interface JoplinPlugins {
	register(plugin: { onStart: () => Promise<void> }): Promise<void>;
	dataDir(): Promise<string>;
}

export default class Joplin {
	get data(): JoplinData;
	get contentScripts(): JoplinContentScripts;
	get views(): JoplinViews;
	get settings(): JoplinSettings;
	get workspace(): JoplinWorkspace;
	get commands(): JoplinCommands;
	get plugins(): JoplinPlugins;
}
