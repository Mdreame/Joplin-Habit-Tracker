import joplin from 'api';
import { ContentScriptType, SettingItemType } from 'api/types';

const STORAGE_NOTE_TITLE = '__habit-tracker-data__';
const CONTENT_SCRIPT_ID = 'habitmap';

let memoryData: Record<string, Record<string, number>> | null = null;
let storageNoteId: string | null = null;

joplin.plugins.register({
	onStart: async function () {
		await registerSettings();

		await joplin.contentScripts.register(
			ContentScriptType.MarkdownItPlugin,
			CONTENT_SCRIPT_ID,
			'./contentScript/habitmap.js',
		);

		await joplin.contentScripts.onMessage(CONTENT_SCRIPT_ID, async (message: any) => {
			if (message.type === 'checkIn') return handleCheckIn(message.habit, message.date);
			if (message.type === 'loadData') return loadHabitData();
			if (message.type === 'getSettings') return getSettings();
		});
	},
});

async function registerSettings() {
	await joplin.settings.registerSection('habitmap', {
		label: 'Habit Tracker',
		iconName: 'fas fa-calendar-check',
	});

	await joplin.settings.registerSettings({
		weekStart: {
			value: '0',
			type: SettingItemType.String,
			public: true,
			section: 'habitmap',
			label: 'Week starts on / 每周起始',
			isEnum: true,
			options: {
				'0': 'Sunday / 周日',
				'1': 'Monday / 周一',
			},
		},
		language: {
			value: 'en',
			type: SettingItemType.String,
			public: true,
			section: 'habitmap',
			label: 'Language / 语言',
			isEnum: true,
			options: {
				'en': 'English',
				'zh': '中文',
			},
		},
		storageNoteId: {
			value: '',
			type: SettingItemType.String,
			public: false,
			label: 'Storage Note ID',
		},
	});
}

async function getSettings() {
	return {
		weekStart: parseInt(await joplin.settings.value('weekStart')),
		language: await joplin.settings.value('language'),
	};
}

async function findStorageNote(): Promise<{ id: string; body: string } | null> {
	// Try direct lookup by persisted ID first — avoids search index timing issues on startup
	const savedId = await joplin.settings.value('storageNoteId');
	if (savedId) {
		try {
			const note = await joplin.data.get(['notes', savedId], { fields: 'id,body' });
			if (note && note.id) return note;
		} catch {
			// Note was deleted; fall through to search
		}
	}

	const result = await joplin.data.get(['search'], {
		query: `title:${STORAGE_NOTE_TITLE}`,
		fields: 'id,body',
	});
	if (result.items?.length > 0) {
		const note = result.items[0];
		await joplin.settings.setValue('storageNoteId', note.id);
		return note;
	}
	return null;
}

async function loadHabitData(): Promise<Record<string, Record<string, number>>> {
	if (memoryData !== null) return memoryData;

	const note = await findStorageNote();
	if (note) {
		storageNoteId = note.id;
		try { memoryData = JSON.parse(note.body); } catch { memoryData = {}; }
	} else {
		memoryData = {};
	}
	return memoryData;
}

async function saveHabitData(data: Record<string, Record<string, number>>): Promise<void> {
	memoryData = data;
	const body = JSON.stringify(data, null, 2);

	if (storageNoteId) {
		await joplin.data.put(['notes', storageNoteId], null, { body });
	} else {
		const note = await findStorageNote();
		if (note) {
			storageNoteId = note.id;
			await joplin.data.put(['notes', storageNoteId], null, { body });
		} else {
			const created = await joplin.data.post(['notes'], null, {
				title: STORAGE_NOTE_TITLE,
				body,
			});
			storageNoteId = created.id;
			await joplin.settings.setValue('storageNoteId', storageNoteId);
		}
	}
}

async function handleCheckIn(
	habit: string,
	date: string,
): Promise<Record<string, Record<string, number>>> {
	const data = await loadHabitData();
	if (!data[habit]) data[habit] = {};

	if (data[habit][date]) {
		delete data[habit][date];
	} else {
		data[habit][date] = 1;
	}

	await saveHabitData(data);
	return data;
}
