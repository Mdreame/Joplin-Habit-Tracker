import joplin from 'api';
import { ContentScriptType, ModelType, SettingItemType } from 'api/types';

const CONTENT_SCRIPT_ID = 'habitmap';
const LEGACY_STORAGE_NOTE_TITLE = '__habit-tracker-data__';
const ROOT_FOLDER_TITLE = 'Habit Tracker';

// Must match the plugin id in src/manifest.json — Joplin namespaces userData by
// plugin id.
const PLUGIN_ID = 'io.github.mdreame.habit-tracker';
const CHECK_KEY_PREFIX = 'check.';
const META_ROLE_KEY = 'meta.role';
const META_ROLE_ROOT = 'root';
const META_HABIT_KEY = 'meta.habit';
const JOURNAL_KEY_PREFIX = 'habit:';
const LEGACY_MIGRATION_FLAG = 'legacyMigrationComplete';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POST_SYNC_DELAY_MS = 1000;

const NOTE_FIELDS =
	'id,title,body,parent_id,user_data,deleted_time,created_time,updated_time,is_conflict,conflict_original_id';
const FOLDER_FIELDS = 'id,title,parent_id,user_data,deleted_time,created_time';
const LIST_PAGE_SIZE = 100;
const MAX_LIST_PAGES = 500;

type HabitData = Record<string, Record<string, number>>;
type CheckEntries = Record<string, UserDataEntry>;
type Journal = Record<string, CheckEntries>; // habit:<habit> -> checkKey -> entry

interface StorageNote {
	id: string;
	title?: string;
	body?: string;
	parent_id?: string;
	user_data?: string;
	is_conflict?: number;
	conflict_original_id?: string;
	deleted_time?: number;
	created_time?: number;
	updated_time?: number;
}

interface StorageFolder {
	id: string;
	title?: string;
	parent_id?: string;
	user_data?: string;
	deleted_time?: number;
	created_time?: number;
}

interface UserDataEntry {
	v: any;
	t?: number;
	d?: number;
}

type RawUserData = Record<string, Record<string, UserDataEntry>>;

let pendingJournal: Journal | null = null;
let journalLoaded = false;
let legacyDataPromise: Promise<LegacyData | null> | null = null;
let legacyMigrationComplete: boolean | null = null;
let rootFolderId: string | null = null;
let rootFolderPromise: Promise<StorageFolder | null> | null = null;
let rootNotesCache: StorageNote[] | null = null;
const habitNoteIdCache = new Map<string, string>();
let initializationPromise: Promise<void> | null = null;

// All storage reads/writes go through this promise chain so that concurrent
// toggles, migrations and sync reconciliation cannot interleave.
let operationQueue: Promise<unknown> = Promise.resolve();

function withLock<T>(task: () => Promise<T>): Promise<T> {
	const run = operationQueue.then(task, task);
	operationQueue = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

joplin.plugins.register({
	onStart: async function () {
		await registerSettings();

		await joplin.contentScripts.register(
			ContentScriptType.MarkdownItPlugin,
			CONTENT_SCRIPT_ID,
			'./contentScript/habitmap.js',
		);

		await joplin.contentScripts.onMessage(CONTENT_SCRIPT_ID, async (message: any) => {
			if (message.type === 'checkIn') {
				return withLock(async () => {
					const habits = Array.isArray(message.habits) ? message.habits : [];
					return handleCheckIn(message.habit, message.date, habits);
				});
			}
			if (message.type === 'loadData') {
				return withLock(async () => {
					const habits = Array.isArray(message.habits) ? message.habits : [];
					return loadHabitData(habits);
				});
			}
			if (message.type === 'getSettings') return getSettings();
		});

		await registerSyncHandler();

		// Create the root notebook and migrate legacy data on first use.
		void withLock(() => ensureInitializedInternal()).catch((e) => {
			console.warn('[habitmap] Initialization failed:', e);
		});

		// If the search index was still warming up at startup, retry legacy
		// migration once shortly afterwards.
		setTimeout(() => {
			void withLock(async () => {
				if (!(await isLegacyMigrationComplete())) await migrateLegacyData();
			}).catch((e) => {
				console.warn('[habitmap] Delayed legacy migration check failed:', e);
			});
		}, 5000);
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
		pendingCheckJournal: {
			value: '',
			type: SettingItemType.String,
			public: false,
			label: 'Pending Check-in Journal',
		},
		legacyMigrationComplete: {
			value: '',
			type: SettingItemType.String,
			public: false,
			label: 'Legacy Migration Complete',
		},
	});
}

const DARK_THEME_IDS = new Set([2, 4, 5, 6, 7, 22]);
const LIGHT_THEME_IDS = new Set([1, 3]);

async function getThemeDark(): Promise<boolean | null> {
	try {
		const settings: any = joplin.settings;
		if (typeof settings.globalValues === 'function') {
			const values = await settings.globalValues(['theme']);
			const themeId = Number(values && values[0]);
			if (DARK_THEME_IDS.has(themeId)) return true;
			if (LIGHT_THEME_IDS.has(themeId)) return false;
		}
	} catch (e) {
		console.warn('[habitmap] Could not read Joplin theme setting:', e);
	}
	return null;
}

async function getSettings() {
	return {
		weekStart: parseInt(await joplin.settings.value('weekStart')),
		language: await joplin.settings.value('language'),
		themeDark: await getThemeDark(),
	};
}

async function registerSyncHandler() {
	try {
		// Note: do not probe this method with something like
		// `typeof workspace.onSyncComplete === 'function'` — the plugin sandbox
		// proxy tracks the accessed property chain, and accessing it twice
		// corrupts the method path (e.g. workspace.onSyncComplete.onSyncComplete).
		const onSyncComplete = (joplin.workspace as any).onSyncComplete;
		if (onSyncComplete) {
			await onSyncComplete(() => {
				// Joplin immediately checks for outgoing changes and updates its
				// sync state after emitting SyncComplete. Any write made by the
				// plugin in that window makes Joplin schedule another sync right
				// away (and on mobile the plugin IPC is slow), so defer all
				// post-sync work slightly.
				setTimeout(() => {
					void withLock(async () => {
						// Remote changes may have arrived (new habit notes, a legacy
						// note, duplicate notebooks). Only drop lightweight caches;
						// do not re-run full startup initialization here.
						invalidatePostSyncCaches();
						await migrateLegacyData();
						await finalizePendingJournalsAfterSync();
					}).catch((e) => {
						console.warn('[habitmap] Post-sync processing failed:', e);
					});
				}, POST_SYNC_DELAY_MS);
			});
		}
	} catch (e) {
		// Older Joplin versions may not expose this event.
		console.warn('[habitmap] Could not register sync handler:', e);
	}
}

function invalidatePostSyncCaches() {
	legacyDataPromise = null;
	rootFolderId = null;
	rootFolderPromise = null;
	rootNotesCache = null;
	habitNoteIdCache.clear();
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

// Parses the old storage format (a JSON object in a note body). Returns null
// when the body is not valid habit JSON.
function parseHabitData(body: string | null | undefined): HabitData | null {
	if (!body || !body.trim()) return {};
	try {
		const raw = JSON.parse(body);
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
		const data: HabitData = {};
		for (const [habit, days] of Object.entries(raw)) {
			if (!days || typeof days !== 'object' || Array.isArray(days)) continue;
			const cleanDays: Record<string, number> = {};
			for (const [date, value] of Object.entries(days as Record<string, unknown>)) {
				if (value) cleanDays[date] = typeof value === 'number' ? value : 1;
			}
			data[habit] = cleanDays;
		}
		return data;
	} catch {
		return null;
	}
}

function habitDataHasEntries(data: HabitData): boolean {
	return Object.values(data).some((days) => Object.keys(days).length > 0);
}

function parseRawUserData(value: string | null | undefined): RawUserData {
	if (!value) return {};
	try {
		const raw = JSON.parse(value);
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
		const out: RawUserData = {};
		for (const [namespace, entries] of Object.entries(raw)) {
			if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
			out[namespace] = entries as Record<string, UserDataEntry>;
		}
		return out;
	} catch {
		return {};
	}
}

function getCheckEntries(raw: RawUserData): CheckEntries {
	const entries: CheckEntries = {};
	const namespace = raw[PLUGIN_ID];
	if (!namespace) return entries;
	for (const [key, entry] of Object.entries(namespace)) {
		if (!key.startsWith(CHECK_KEY_PREFIX)) continue;
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
		entries[key] = entry;
	}
	return entries;
}

function hashHabitName(habit: string): string {
	let hash = 2166136261;
	for (let i = 0; i < habit.length; i++) {
		hash ^= habit.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return 'h' + (hash >>> 0).toString(16);
}

// One userData key per habit+date. Keeping each check-in in its own key lets
// Joplin Sync merge concurrent edits to different dates.
function checkKey(habit: string, date: string): string {
	const maxHabitPart = 255 - CHECK_KEY_PREFIX.length - date.length - 1;
	const habitPart = habit.length <= maxHabitPart ? habit : hashHabitName(habit);
	return `${CHECK_KEY_PREFIX}${date}.${habitPart}`;
}

function parseCheckKey(key: string): { date: string; habitPart: string } | null {
	if (!key.startsWith(CHECK_KEY_PREFIX)) return null;
	const rest = key.slice(CHECK_KEY_PREFIX.length);
	const sep = rest.indexOf('.');
	if (sep === -1) return null;
	const date = rest.slice(0, sep);
	if (!DATE_RE.test(date)) return null;
	return { date, habitPart: rest.slice(sep + 1) };
}

function entriesFromHabitData(data: HabitData, timestamp: number): CheckEntries {
	const entries: CheckEntries = {};
	for (const [habit, days] of Object.entries(data)) {
		for (const [date, value] of Object.entries(days)) {
			if (!value) continue;
			entries[checkKey(habit, date)] = { v: habit, t: timestamp };
		}
	}
	return entries;
}

function entriesToHabitData(entries: CheckEntries): HabitData {
	const data: HabitData = {};
	for (const [key, entry] of Object.entries(entries)) {
		if (!entry || entry.d) continue;
		const parsed = parseCheckKey(key);
		if (!parsed) continue;
		const habit = typeof entry.v === 'string' && entry.v ? entry.v : parsed.habitPart;
		if (!data[habit]) data[habit] = {};
		data[habit][parsed.date] = 1;
	}
	return data;
}

function entryIsDeleted(entry: UserDataEntry | undefined): boolean {
	return !entry || !!entry.d;
}

function mergeEntriesByTimestamp(target: CheckEntries, source: CheckEntries) {
	for (const [key, entry] of Object.entries(source)) {
		const existing = target[key];
		if (!existing || (entry.t || 0) > (existing.t || 0)) {
			target[key] = { ...entry };
		}
	}
}

function sameEntry(a: UserDataEntry | undefined, b: UserDataEntry | undefined): boolean {
	if (!a || !b) return false;
	return (
		!!a.d === !!b.d &&
		(a.t || 0) === (b.t || 0) &&
		JSON.stringify(a.v) === JSON.stringify(b.v)
	);
}

function sameEntries(a: CheckEntries, b: CheckEntries): boolean {
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	if (keysA.length !== keysB.length) return false;
	return keysA.every((key) => sameEntry(a[key], b[key]));
}

function habitNoteTitle(habit: string): string {
	return habit.length > 200 ? habit.slice(0, 200) : habit;
}

function habitNoteExplanation(habit: string): string[] {
	return [
		`This note stores the check-in data for habit "${habit}".`,
		`此笔记用于保存习惯「${habit}」的打卡数据。`,
		'',
		'Data is kept in this note\'s metadata (userData) and syncs across devices via Joplin Sync. Please do not delete or move this note.',
		'数据保存在本笔记的元数据（userData）中，请不要删除或移动本笔记。',
	];
}

function habitNoteBody(habit: string): string {
	const configHabit = habit.replace(/\r?\n/g, ' ').trim();
	return [
		'```habitmap',
		`habit: ${configHabit}`,
		'view: year',
		'```',
		'',
		...habitNoteExplanation(habit),
	].join('\n');
}

function legacyHabitNoteBody(habit: string): string {
	return habitNoteExplanation(habit).join('\n');
}

// ─── Journal (local safety net) ─────────────────────────────────────────────
// Each device remembers its most recent unconfirmed check-ins per habit. If a
// sync overwrites local userData before the change was pushed, the entry is
// re-applied to the habit note instead of being silently lost.

async function loadJournal() {
	if (journalLoaded) return;
	journalLoaded = true;
	try {
		const raw = await joplin.settings.value('pendingCheckJournal');
		const parsed = raw ? JSON.parse(raw) : {};
		const journal: Journal = {};
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			for (const [jkey, entries] of Object.entries(parsed)) {
				// Ignore formats from older versions (keyed by note/folder IDs).
				if (!jkey.startsWith(JOURNAL_KEY_PREFIX)) continue;
				if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
				if ('v' in (entries as Record<string, unknown>)) continue;
				const clean: CheckEntries = {};
				for (const [key, entry] of Object.entries(entries)) {
					if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
					clean[key] = entry as UserDataEntry;
				}
				if (Object.keys(clean).length) journal[jkey] = clean;
			}
		}
		pendingJournal = journal;
	} catch {
		pendingJournal = {};
	}
}

async function saveJournal() {
	try {
		await joplin.settings.setValue(
			'pendingCheckJournal',
			JSON.stringify(pendingJournal || {}),
		);
	} catch (e) {
		console.warn('[habitmap] Could not persist pending check-in journal:', e);
	}
}

function journalKeyForHabit(habit: string): string {
	return `${JOURNAL_KEY_PREFIX}${habit}`;
}

// Must be called under lock. Returns the note with journal entries applied.
// Entries are only forgotten when `clearSatisfied` is true (after a completed
// sync), or when they are malformed. Re-applied entries are kept until the
// next completed sync confirms them.
async function applyPendingJournalToHabitNote(
	habit: string,
	note: StorageNote,
	clearSatisfied = false,
): Promise<StorageNote> {
	await loadJournal();
	const journal = pendingJournal || {};
	const jkey = journalKeyForHabit(habit);
	const habitJournal = journal[jkey];
	if (!habitJournal) return note;
	const keys = Object.keys(habitJournal);
	if (keys.length === 0) {
		delete journal[jkey];
		await saveJournal();
		return note;
	}

	const raw = parseRawUserData(note.user_data);
	const entries = getCheckEntries(raw);
	const namespace: Record<string, UserDataEntry> = { ...(raw[PLUGIN_ID] || {}) };
	let changed = false;
	let journalChanged = false;

	for (const key of keys) {
		const desired = habitJournal[key];
		if (!desired || typeof desired !== 'object') {
			delete habitJournal[key];
			journalChanged = true;
			continue;
		}

		const current = entries[key];
		const desiredDeleted = !!desired.d;
		const currentDeleted = entryIsDeleted(current);

		// The note already reflects the state we wanted.
		if (desiredDeleted ? currentDeleted : !currentDeleted) {
			if (clearSatisfied) {
				delete habitJournal[key];
				journalChanged = true;
			}
			continue;
		}

		// Another device made a newer change to the same entry; accept it.
		if (current && (current.t || 0) > (desired.t || 0)) {
			if (clearSatisfied) {
				delete habitJournal[key];
				journalChanged = true;
			}
			continue;
		}

		const restored: UserDataEntry = { v: desired.v, t: desired.t };
		if (desired.d) restored.d = desired.d;
		entries[key] = restored;
		namespace[key] = restored;
		changed = true;
	}

	if (Object.keys(habitJournal).length === 0) {
		delete journal[jkey];
		journalChanged = true;
	}

	let updatedNote = note;
	if (changed) {
		namespace[META_HABIT_KEY] = namespace[META_HABIT_KEY] || { v: habit, t: Date.now() };
		raw[PLUGIN_ID] = namespace;
		const userData = JSON.stringify(raw);
		await joplin.data.put(['notes', note.id], null, { user_data: userData });
		updatedNote = { ...note, user_data: userData };
	}
	if (journalChanged) await saveJournal();
	return updatedNote;
}

async function finalizePendingJournalsAfterSync() {
	await loadJournal();
	const journal = pendingJournal || {};
	const jkeys = Object.keys(journal);
	let changed = false;
	for (const jkey of jkeys) {
		if (!jkey.startsWith(JOURNAL_KEY_PREFIX)) {
			delete journal[jkey];
			changed = true;
			continue;
		}
		const habit = jkey.slice(JOURNAL_KEY_PREFIX.length);
		const note = await resolveHabitNote(habit, false);
		if (!note) {
			delete journal[jkey];
			changed = true;
			continue;
		}
		await applyPendingJournalToHabitNote(habit, note, true);
	}
	if (changed) await saveJournal();
}

// ─── Joplin item helpers ─────────────────────────────────────────────────────

function listItems(res: any): any[] | null {
	if (!res) return null;
	if (Array.isArray(res)) return res;
	if (Array.isArray(res.items)) return res.items;
	return null;
}

function listHasMore(res: any, count: number): boolean {
	if (Array.isArray(res)) return count === LIST_PAGE_SIZE;
	return !!(res && res.has_more);
}

async function listAllFolders(): Promise<StorageFolder[]> {
	const all: StorageFolder[] = [];
	for (let page = 1; page <= MAX_LIST_PAGES; page++) {
		const res = await joplin.data.get(['folders'], {
			fields: FOLDER_FIELDS,
			limit: LIST_PAGE_SIZE,
			page,
		});
		const items = listItems(res);
		if (!items) throw new Error('Unexpected response when listing folders');
		all.push(...(items as StorageFolder[]));
		if (!listHasMore(res, items.length) || items.length === 0) break;
	}
	return all.filter((f) => f && f.id && !f.deleted_time);
}

async function fetchFolder(id: string): Promise<StorageFolder | null> {
	let folder: any = null;
	try {
		folder = await joplin.data.get(['folders', id], { fields: FOLDER_FIELDS });
	} catch {
		try {
			folder = await joplin.data.get(['folders', id], {
				fields: 'id,title,user_data',
			});
		} catch {
			return null;
		}
	}
	if (folder && folder.id && !folder.deleted_time) return folder as StorageFolder;
	return null;
}

async function fetchNote(id: string): Promise<StorageNote | null> {
	let note: any = null;
	try {
		note = await joplin.data.get(['notes', id], { fields: NOTE_FIELDS });
	} catch {
		try {
			note = await joplin.data.get(['notes', id], {
				fields: 'id,title,body,parent_id,user_data',
			});
		} catch {
			return null;
		}
	}
	if (note && note.id && !note.deleted_time) return note as StorageNote;
	return null;
}

async function listAllNoteMetas(): Promise<any[]> {
	const all: any[] = [];
	for (let page = 1; page <= MAX_LIST_PAGES; page++) {
		const res = await joplin.data.get(['notes'], {
			fields: 'id,title,is_conflict,conflict_original_id,deleted_time,created_time',
			include_conflicts: '1',
			limit: LIST_PAGE_SIZE,
			page,
		});
		const items = listItems(res);
		if (!items) throw new Error('Unexpected response when listing notes');
		all.push(...items);
		if (!listHasMore(res, items.length) || items.length === 0) break;
	}
	return all;
}

async function listNotesInFolder(folderId: string): Promise<StorageNote[]> {
	const all: StorageNote[] = [];
	for (let page = 1; page <= MAX_LIST_PAGES; page++) {
		const res = await joplin.data.get(['folders', folderId, 'notes'], {
			fields: NOTE_FIELDS,
			limit: LIST_PAGE_SIZE,
			page,
		});
		const items = listItems(res);
		if (!items) throw new Error('Unexpected response when listing notes in folder');
		all.push(...(items as StorageNote[]));
		if (!listHasMore(res, items.length) || items.length === 0) break;
	}
	return all.filter((n) => n && n.id && !n.deleted_time);
}

function folderHasRole(folder: StorageFolder, role: string): boolean {
	const raw = parseRawUserData(folder.user_data);
	const entry = raw[PLUGIN_ID]?.[META_ROLE_KEY];
	return !!entry && !entry.d && entry.v === role;
}

function noteHabit(note: StorageNote): string | null {
	const raw = parseRawUserData(note.user_data);
	const entry = raw[PLUGIN_ID]?.[META_HABIT_KEY];
	if (!entry || entry.d || typeof entry.v !== 'string' || !entry.v) return null;
	return entry.v;
}

// ─── Root notebook ("Habit Tracker") ────────────────────────────────────────

async function getRootFolder(): Promise<StorageFolder | null> {
	if (rootFolderId) {
		const cached = await fetchFolder(rootFolderId);
		if (cached && folderHasRole(cached, META_ROLE_ROOT)) return cached;
		rootFolderId = null;
	}
	if (rootFolderPromise) return rootFolderPromise;
	rootFolderPromise = (async () => {
		const folders = await listAllFolders();
		const roots = folders
			.filter((f) => folderHasRole(f, META_ROLE_ROOT))
			.sort((a, b) => (a.created_time || 0) - (b.created_time || 0));

		if (roots.length > 0) {
			const canonical = roots[0];
			// Merge duplicate root notebooks (for example created on two
			// devices before their first sync): move their notes here.
			for (const other of roots.slice(1)) {
				try {
					const notes = await listNotesInFolder(other.id);
					for (const note of notes) {
						await joplin.data.put(['notes', note.id], null, { parent_id: canonical.id });
					}
					await joplin.data.delete(['folders', other.id]);
				} catch (e) {
					console.warn('[habitmap] Could not clean up duplicate root notebook:', other.id, e);
				}
			}
			rootFolderId = canonical.id;
			return canonical;
		}

		const created = await joplin.data.post(['folders'], null, { title: ROOT_FOLDER_TITLE });
		await joplin.data.userDataSet(ModelType.Folder, created.id, META_ROLE_KEY, META_ROLE_ROOT);
		const folder = (await fetchFolder(created.id)) || {
			id: created.id,
			title: ROOT_FOLDER_TITLE,
		};
		rootFolderId = folder.id;
		return folder;
	})();
	try {
		const result = await rootFolderPromise;
		if (result) rootFolderId = result.id;
		return result;
	} finally {
		rootFolderPromise = null;
	}
}

// ─── Per-habit data notes ───────────────────────────────────────────────────

async function refreshRootNotes(root: StorageFolder): Promise<StorageNote[]> {
	const notes = await listNotesInFolder(root.id);
	rootNotesCache = notes;
	habitNoteIdCache.clear();
	for (const note of notes) {
		const habit = noteHabit(note);
		if (habit) habitNoteIdCache.set(habit, note.id);
	}
	return notes;
}

// If several notes claim the same habit (sync race / conflict copies), merge
// their data by timestamp into the oldest non-conflict note and trash extras.
async function reconcileHabitNoteCandidates(
	habit: string,
	candidates: StorageNote[],
): Promise<StorageNote> {
	if (candidates.length === 1) return candidates[0];

	const sorted = candidates.slice().sort((a, b) => {
		const conflictDiff = (a.is_conflict ? 1 : 0) - (b.is_conflict ? 1 : 0);
		if (conflictDiff !== 0) return conflictDiff;
		return (a.created_time || 0) - (b.created_time || 0);
	});
	const canonical = sorted[0];
	const merged: CheckEntries = {};
	const parsedByNote = new Map<string, CheckEntries>();
	for (const note of sorted) {
		const entries = getCheckEntries(parseRawUserData(note.user_data));
		parsedByNote.set(note.id, entries);
		mergeEntriesByTimestamp(merged, entries);
	}

	let finalUserData = canonical.user_data || '';
	if (!sameEntries(getCheckEntries(parseRawUserData(finalUserData)), merged)) {
		const raw = parseRawUserData(canonical.user_data);
		const namespace: Record<string, UserDataEntry> = { ...(raw[PLUGIN_ID] || {}) };
		namespace[META_HABIT_KEY] = namespace[META_HABIT_KEY] || {
			v: habit,
			t: Date.now(),
		};
		for (const [key, entry] of Object.entries(merged)) namespace[key] = entry;
		raw[PLUGIN_ID] = namespace;
		finalUserData = JSON.stringify(raw);
		await joplin.data.put(['notes', canonical.id], null, { user_data: finalUserData });
	}
	const updatedCanonical: StorageNote = { ...canonical, user_data: finalUserData };

	for (const note of sorted.slice(1)) {
		try {
			await joplin.data.delete(['notes', note.id]);
		} catch (e) {
			console.warn('[habitmap] Could not remove duplicate habit note:', note.id, e);
		}
	}
	if (rootNotesCache) {
		rootNotesCache = rootNotesCache.filter(
			(n) => n.id === canonical.id || !sorted.some((s) => s.id === n.id),
		);
		if (!rootNotesCache.some((n) => n.id === canonical.id)) rootNotesCache.push(updatedCanonical);
		else {
			const idx = rootNotesCache.findIndex((n) => n.id === canonical.id);
			if (idx >= 0) rootNotesCache[idx] = updatedCanonical;
		}
	}
	habitNoteIdCache.set(habit, canonical.id);
	return updatedCanonical;
}

// Notes created by 1.4.0/1.4.1 only had the explanation text. Upgrade those
// untouched default bodies to include the annual overview heatmap.
async function upgradeHabitNoteBodyIfNeeded(habit: string, note: StorageNote): Promise<StorageNote> {
	if ((note.body || '').trim() !== legacyHabitNoteBody(habit).trim()) return note;
	const body = habitNoteBody(habit);
	try {
		await joplin.data.put(['notes', note.id], null, { body });
		if (rootNotesCache) {
			const cached = rootNotesCache.find((n) => n.id === note.id);
			if (cached) cached.body = body;
		}
		return { ...note, body };
	} catch (e) {
		console.warn('[habitmap] Could not add annual overview to habit note:', note.id, e);
		return note;
	}
}

async function createHabitNote(habit: string, root: StorageFolder): Promise<StorageNote> {
	const now = Date.now();
	const created = await joplin.data.post(['notes'], null, {
		title: habitNoteTitle(habit),
		body: habitNoteBody(habit),
		parent_id: root.id,
	});
	const namespace: Record<string, UserDataEntry> = {
		[META_HABIT_KEY]: { v: habit, t: now },
	};
	const userData = JSON.stringify({ [PLUGIN_ID]: namespace });
	await joplin.data.put(['notes', created.id], null, { user_data: userData });
	const note: StorageNote = {
		id: created.id,
		title: habitNoteTitle(habit),
		body: habitNoteBody(habit),
		parent_id: root.id,
		user_data: userData,
		created_time: created.created_time || now,
	};
	habitNoteIdCache.set(habit, note.id);
	if (rootNotesCache) rootNotesCache.push(note);
	return note;
}

// Must be called under lock. Finds the dedicated data note for a habit under
// the Habit Tracker notebook. With `create` true, creates it on first use.
async function resolveHabitNote(habit: string, create: boolean): Promise<StorageNote | null> {
	habit = String(habit || '').trim();
	if (!habit) return null;

	const cachedId = habitNoteIdCache.get(habit);
	if (cachedId) {
		const note = await fetchNote(cachedId);
		if (note) return upgradeHabitNoteBodyIfNeeded(habit, note);
		habitNoteIdCache.delete(habit);
		rootNotesCache = null;
	}

	const root = await getRootFolder();
	if (!root) return null;

	let notes = rootNotesCache;
	if (!notes) notes = await refreshRootNotes(root);
	let matches = notes.filter((n) => noteHabit(n) === habit);

	if (matches.length === 0) {
		// Another device may have added the note after our cache was loaded.
		notes = await refreshRootNotes(root);
		matches = notes.filter((n) => noteHabit(n) === habit);
	}

	if (matches.length > 0) {
		const note = await reconcileHabitNoteCandidates(habit, matches);
		const fresh = await fetchNote(note.id);
		if (fresh) {
			habitNoteIdCache.set(habit, fresh.id);
			return upgradeHabitNoteBodyIfNeeded(habit, fresh);
		}
		rootNotesCache = null;
		habitNoteIdCache.delete(habit);
	}

	if (!create) return null;
	return createHabitNote(habit, root);
}

// ─── Legacy data source (old __habit-tracker-data__ note) ───────────────────

interface LegacyData {
	// habit -> date -> timestamp
	entries: Record<string, Record<string, number>>;
	notes: StorageNote[];
}

async function isLegacyMigrationComplete(): Promise<boolean> {
	if (legacyMigrationComplete !== null) return legacyMigrationComplete;
	try {
		const value = await joplin.settings.value(LEGACY_MIGRATION_FLAG);
		legacyMigrationComplete = !!value;
	} catch {
		legacyMigrationComplete = false;
	}
	return legacyMigrationComplete;
}

async function markLegacyMigrationComplete() {
	legacyMigrationComplete = true;
	try {
		await joplin.settings.setValue(LEGACY_MIGRATION_FLAG, '1');
	} catch (e) {
		console.warn('[habitmap] Could not persist migration flag:', e);
	}
}

async function listLegacyNotes(): Promise<StorageNote[] | null> {
	// Cheap path: one indexed title search instead of enumerating the whole
	// note library (important on mobile, where every data API call is IPC).
	const searchFields = [NOTE_FIELDS, 'id,title,body,user_data', 'id,title,body'];
	for (const fields of searchFields) {
		try {
			const result = await joplin.data.get(['search'], {
				query: `title:${LEGACY_STORAGE_NOTE_TITLE}`,
				fields,
				type: 'note',
				limit: 100,
			});
			const items = listItems(result);
			if (!items) throw new Error('Unexpected search response');
			return (items as StorageNote[]).filter(
				(n) => n && n.id && !n.deleted_time && n.title === LEGACY_STORAGE_NOTE_TITLE,
			);
		} catch (e) {
			console.warn('[habitmap] Legacy note search failed:', e);
		}
	}

	// Fallback when the search API is unavailable: scan note metadata.
	try {
		const metas = (await listAllNoteMetas()).filter(
			(m) => !m.deleted_time && m.title === LEGACY_STORAGE_NOTE_TITLE,
		);
		const notes = await Promise.all(metas.map((m) => fetchNote(m.id)));
		return notes.filter((n): n is StorageNote => !!n);
	} catch (e) {
		console.warn('[habitmap] Legacy note scan failed:', e);
	}
	return null;
}

// Reads the old global data once (from 1.0.x body JSON and/or 1.1.x userData).
async function loadLegacyData(): Promise<LegacyData | null> {
	const notes = await listLegacyNotes();
	if (notes === null) return null;
	const merged: CheckEntries = {};
	const ownedNotes: StorageNote[] = [];
	for (const note of notes) {
		const checkEntries = getCheckEntries(parseRawUserData(note.user_data));
		const hasCheckEntries = Object.keys(checkEntries).length > 0;
		const legacy = parseHabitData(note.body);
		const bodyHasData = legacy !== null && habitDataHasEntries(legacy);
		if (!hasCheckEntries && !bodyHasData && legacy === null) continue;

		ownedNotes.push(note);
		if (hasCheckEntries) {
			mergeEntriesByTimestamp(merged, checkEntries);
		} else if (bodyHasData) {
			mergeEntriesByTimestamp(
				merged,
				entriesFromHabitData(legacy as HabitData, note.updated_time || 0),
			);
		}
	}
	const entries: Record<string, Record<string, number>> = {};
	for (const [key, entry] of Object.entries(merged)) {
		if (entryIsDeleted(entry)) continue;
		const parsed = parseCheckKey(key);
		if (!parsed) continue;
		const habit = typeof entry.v === 'string' && entry.v ? entry.v : parsed.habitPart;
		if (!entries[habit]) entries[habit] = {};
		entries[habit][parsed.date] = entry.t || 0;
	}
	return { entries, notes: ownedNotes };
}

function getLegacyData(): Promise<LegacyData | null> {
	if (!legacyDataPromise) legacyDataPromise = loadLegacyData();
	return legacyDataPromise;
}

// Splits legacy global data into per-habit data notes under Habit Tracker.
// After every habit has been copied successfully, the legacy note(s) are moved
// to the trash.
async function migrateLegacyData(): Promise<void> {
	if (await isLegacyMigrationComplete()) return;
	const legacy = await getLegacyData();
	if (!legacy) return;
	if (legacy.notes.length === 0 && Object.keys(legacy.entries).length === 0) {
		// Nothing found (yet). Don't mark complete: on a freshly synced device
		// the legacy note may only arrive with a later sync.
		legacyDataPromise = null;
		return;
	}

	let success = true;
	for (const [habit, days] of Object.entries(legacy.entries)) {
		try {
			const note = await resolveHabitNote(habit, true);
			if (!note) throw new Error('Could not create habit data note');
			const raw = parseRawUserData(note.user_data);
			const namespace: Record<string, UserDataEntry> = { ...(raw[PLUGIN_ID] || {}) };
			let changed = false;
			for (const [date, timestamp] of Object.entries(days)) {
				const key = checkKey(habit, date);
				const existing = namespace[key];
				if (existing && (existing.t || 0) >= (timestamp || 0)) continue;
				namespace[key] = { v: habit, t: timestamp || 0 };
				changed = true;
			}
			if (changed) {
				namespace[META_HABIT_KEY] = namespace[META_HABIT_KEY] || {
					v: habit,
					t: Date.now(),
				};
				raw[PLUGIN_ID] = namespace;
				const userData = JSON.stringify(raw);
				await joplin.data.put(['notes', note.id], null, { user_data: userData });
				// Keep cache in sync
				const cached = rootNotesCache?.find((n) => n.id === note.id);
				if (cached) cached.user_data = userData;
			}
		} catch (e) {
			success = false;
			console.warn(`[habitmap] Could not migrate legacy data for habit "${habit}":`, e);
		}
	}

	if (!success) {
		// Keep the legacy note as the source of truth until the next attempt.
		legacyDataPromise = null;
		return;
	}

	for (const note of legacy.notes) {
		try {
			// Soft delete: moves the old note to the Joplin trash.
			await joplin.data.delete(['notes', note.id]);
		} catch (e) {
			console.warn('[habitmap] Could not remove migrated legacy note:', note.id, e);
		}
	}
	legacyDataPromise = null;
	await markLegacyMigrationComplete();
}

// ─── Initialization ─────────────────────────────────────────────────────────

async function initializeStorage(): Promise<void> {
	try {
		await getRootFolder();
	} catch (e) {
		console.warn('[habitmap] Could not create/find Habit Tracker notebook:', e);
	}
	try {
		await migrateLegacyData();
	} catch (e) {
		console.warn('[habitmap] Legacy migration failed:', e);
	}
}

function ensureInitializedInternal(): Promise<void> {
	if (!initializationPromise) {
		initializationPromise = initializeStorage().catch((e) => {
			initializationPromise = null;
			throw e;
		});
	}
	return initializationPromise;
}

// ─── Public operations (called under lock) ──────────────────────────────────

async function readCombinedHabitData(habits: string[]): Promise<HabitData> {
	const unique = Array.from(
		new Set((habits || []).map((h) => String(h || '').trim()).filter(Boolean)),
	);
	const result: HabitData = {};
	for (const habit of unique) {
		try {
			let note = await resolveHabitNote(habit, false);
			if (!note) continue;
			note = await applyPendingJournalToHabitNote(habit, note, false);
			const entries = getCheckEntries(parseRawUserData(note.user_data));
			const data = entriesToHabitData(entries);
			for (const [h, days] of Object.entries(data)) {
				if (h !== habit) continue;
				if (!result[h]) result[h] = {};
				Object.assign(result[h], days);
			}
		} catch (e) {
			console.warn(`[habitmap] Could not load data for habit "${habit}":`, e);
		}
	}
	return result;
}

async function loadHabitData(habits: string[]): Promise<HabitData> {
	try {
		await ensureInitializedInternal();
	} catch (e) {
		console.warn('[habitmap] Initialization failed:', e);
	}
	return readCombinedHabitData(habits);
}

async function handleCheckIn(
	habit: string,
	date: string,
	pageHabits: string[] = [],
): Promise<HabitData> {
	habit = String(habit || '').trim();
	if (!habit) throw new Error('Missing habit name');
	await ensureInitializedInternal();

	const note = await resolveHabitNote(habit, true);
	if (!note) throw new Error('Could not find or create habit data note');

	const applied = await applyPendingJournalToHabitNote(habit, note, false);

	const raw = parseRawUserData(applied.user_data);
	const entries = getCheckEntries(raw);
	const key = checkKey(habit, date);
	const isChecked = !!(entries[key] && !entries[key].d);
	const timestamp = Date.now();

	if (isChecked) {
		await joplin.data.userDataDelete(ModelType.Note, applied.id, key);
	} else {
		await joplin.data.userDataSet(ModelType.Note, applied.id, key, habit);
	}

	await loadJournal();
	if (!pendingJournal) pendingJournal = {};
	const jkey = journalKeyForHabit(habit);
	if (!pendingJournal[jkey]) pendingJournal[jkey] = {};
	pendingJournal[jkey][key] = isChecked
		? { v: 0, t: timestamp, d: 1 }
		: { v: habit, t: timestamp };
	await saveJournal();

	const allHabits = [habit, ...pageHabits];
	return readCombinedHabitData(allHabits);
}
