export enum ModelType {
	Note = 1,
	Folder = 2,
	Setting = 3,
	Resource = 4,
	Tag = 5,
}

export enum ContentScriptType {
	MarkdownItPlugin = 'markdownItPlugin',
	CodeMirrorPlugin = 'codeMirrorPlugin',
}

export enum SettingItemType {
	Int = 1,
	String = 2,
	Bool = 3,
	Array = 4,
	Object = 5,
	Button = 6,
}

export interface SettingItem {
	value: any;
	type: SettingItemType;
	public: boolean;
	label: string;
	description?: string;
	section?: string;
	isEnum?: boolean;
	options?: Record<string, string>;
}

export interface MenuItem {
	commandName: string;
	label?: string;
}
