// Client-side runtime for habitmap heatmaps.
// Runs inside Joplin's note renderer webview.

(function () {
	const SCRIPT_ID = 'habitmap';

	const I18N = {
		en: {
			months: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],
			days:   ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],
		},
		zh: {
			months: ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'],
			days:   ['日','一','二','三','四','五','六'],
		},
	};

	let dataCache = null;
	let settingsCache = null;
	let lastDataJson = null;
	let lastSettingsJson = null;
	let refreshing = false;

	async function pluginCall(msg) {
		return webviewApi.postMessage(SCRIPT_ID, msg);
	}

	function getHabitNames() {
		const names = [];
		document.querySelectorAll('.habitmap-container').forEach((el) => {
			if (el.dataset.habit && !names.includes(el.dataset.habit)) names.push(el.dataset.habit);
		});
		return names;
	}

	async function fetchData(force) {
		if (!force && dataCache !== null) return dataCache;
		try {
			const data = await pluginCall({
				type: 'loadData',
				habits: getHabitNames(),
			});
			if (data !== null && data !== undefined) dataCache = data;
		} catch (e) {
			console.warn('[habitmap] fetchData failed:', e);
			return null;
		}
		return dataCache || {};
	}

	async function fetchSettings(force) {
		if (!force && settingsCache !== null) return settingsCache;
		try {
			const settings = await pluginCall({ type: 'getSettings' });
			if (settings) settingsCache = settings;
		} catch (e) {
			if (settingsCache === null) settingsCache = { weekStart: 0, language: 'en' };
		}
		return settingsCache || { weekStart: 0, language: 'en' };
	}

	function isoDate(d) {
		const y = d.getFullYear();
		const m = String(d.getMonth() + 1).padStart(2, '0');
		const day = String(d.getDate()).padStart(2, '0');
		return `${y}-${m}-${day}`;
	}

	// ─── Helpers ──────────────────────────────────────────────────────────────

	// 7-element year-view day label array: always show rows 1,3,5,7 (0-indexed: 0,2,4,6)
	function yearDayLabels(lang, weekStart) {
		const d = I18N[lang].days;
		// weekStart=0 Sun-first  → rows 0,2,4,6 = Sun, Tue, Thu, Sat / 日,二,四,六
		// weekStart=1 Mon-first  → rows 0,2,4,6 = Mon, Wed, Fri, Sun / 一,三,五,日
		return weekStart === 0
			? [d[0], '', d[2], '', d[4], '', d[6]]
			: [d[1], '', d[3], '', d[5], '', d[0]];
	}

	// Ordered 7 day headers for month/week view starting from weekStart
	function orderedDays(lang, weekStart) {
		const d = I18N[lang].days; // ['Sun','Mon',...,'Sat'] or ['日','一',...]
		return weekStart === 0 ? d : [...d.slice(1), d[0]]; // Mon-first: shift left by 1
	}

	// Padding cells before the 1st of the month, given a weekStart
	function monthStartPad(firstDay, weekStart) {
		return weekStart === 0 ? firstDay.getDay() : (firstDay.getDay() + 6) % 7;
	}

	// Monday of the given ISO week
	function getMondayOfISOWeek(year, week) {
		const jan4 = new Date(year, 0, 4);
		const offset = (jan4.getDay() + 6) % 7;
		const monday = new Date(jan4);
		monday.setDate(jan4.getDate() - offset + (week - 1) * 7);
		return monday;
	}

	// Start of week for display, respecting weekStart
	function getWeekStart(year, week, weekStart) {
		const monday = getMondayOfISOWeek(year, week);
		if (weekStart === 0) monday.setDate(monday.getDate() - 1); // step back to Sunday
		return monday;
	}

	// ─── Year view ────────────────────────────────────────────────────────────

	function buildYearView(container, habit, year, habitData, settings) {
		const { weekStart, language: lang } = settings;
		const cellsEl = container.querySelector('.habitmap-cells');
		const labelsEl = container.querySelector('.habitmap-top-labels');
		const daysEl = container.querySelector('.habitmap-days-col');
		if (!cellsEl || !labelsEl || !daysEl) return;

		cellsEl.innerHTML = '';
		labelsEl.innerHTML = '';
		daysEl.innerHTML = '';

		yearDayLabels(lang, weekStart).forEach((text) => {
			const el = document.createElement('div');
			el.className = 'habitmap-day-label';
			el.textContent = text;
			daysEl.appendChild(el);
		});

		// Build week columns; offset = days to pad at start
		const start = new Date(year, 0, 1);
		const end = new Date(year, 11, 31);
		const offset = weekStart === 0 ? start.getDay() : (start.getDay() + 6) % 7;
		const weeks = [];
		let week = Array(offset).fill(null);

		const cur = new Date(start);
		while (cur <= end) {
			week.push(new Date(cur));
			if (week.length === 7) { weeks.push(week); week = []; }
			cur.setDate(cur.getDate() + 1);
		}
		if (week.length) {
			while (week.length < 7) week.push(null);
			weeks.push(week);
		}

		// Month name labels above grid
		const months = I18N[lang].months;
		let lastMonth = -1;
		weeks.forEach((w, i) => {
			const first = w.find(d => d !== null);
			if (first && first.getMonth() !== lastMonth) {
				lastMonth = first.getMonth();
				const el = document.createElement('span');
				el.textContent = months[lastMonth];
				el.style.gridColumn = String(i + 1);
				labelsEl.appendChild(el);
			}
		});

		// Align day-labels column with cell rows after browser layout
		requestAnimationFrame(() => {
			const h = labelsEl.offsetHeight;
			if (h > 0) daysEl.style.paddingTop = (h + 2) + 'px';
		});

		const today = isoDate(new Date());
		weeks.forEach((w) => {
			const col = document.createElement('div');
			col.className = 'habitmap-week-col';
			w.forEach((d) => {
				const cell = document.createElement('div');
				cell.className = 'habitmap-cell';
				if (!d) {
					cell.classList.add('habitmap-cell--empty');
				} else {
					const ds = isoDate(d);
					cell.dataset.date = ds;
					cell.dataset.level = habitData[ds] ? '1' : '0';
					if (ds === today) cell.classList.add('habitmap-cell--today');
					cell.title = ds;
					cell.addEventListener('click', () => toggle(habit, ds));
				}
				col.appendChild(cell);
			});
			cellsEl.appendChild(col);
		});
	}

	// ─── Month view ───────────────────────────────────────────────────────────

	function buildMonthView(container, habit, year, month, habitData, settings) {
		const { weekStart, language: lang } = settings;
		const cellsEl = container.querySelector('.habitmap-cells');
		const labelsEl = container.querySelector('.habitmap-top-labels');
		const daysEl = container.querySelector('.habitmap-days-col');
		if (!cellsEl || !labelsEl || !daysEl) return;

		cellsEl.innerHTML = '';
		labelsEl.innerHTML = '';
		daysEl.innerHTML = '';

		orderedDays(lang, weekStart).forEach((d) => {
			const el = document.createElement('div');
			el.className = 'habitmap-month-header-cell';
			el.textContent = d;
			labelsEl.appendChild(el);
		});

		const today = isoDate(new Date());
		const firstDay = new Date(year, month - 1, 1);
		const daysInMonth = new Date(year, month, 0).getDate();
		const startPad = monthStartPad(firstDay, weekStart);
		const numRows = Math.ceil((startPad + daysInMonth) / 7);

		for (let row = 0; row < numRows; row++) {
			const rowEl = document.createElement('div');
			rowEl.className = 'habitmap-month-row';
			for (let col = 0; col < 7; col++) {
				const dayNum = row * 7 + col - startPad + 1;
				const cell = document.createElement('div');
				cell.className = 'habitmap-cell habitmap-month-cell';
				if (dayNum < 1 || dayNum > daysInMonth) {
					cell.classList.add('habitmap-cell--empty');
				} else {
					const ds = isoDate(new Date(year, month - 1, dayNum));
					cell.dataset.date = ds;
					cell.dataset.level = habitData[ds] ? '1' : '0';
					if (ds === today) cell.classList.add('habitmap-cell--today');
					cell.title = ds;
					cell.textContent = String(dayNum);
					cell.addEventListener('click', () => toggle(habit, ds));
				}
				rowEl.appendChild(cell);
			}
			cellsEl.appendChild(rowEl);
		}
	}

	// ─── Week view ────────────────────────────────────────────────────────────

	function buildWeekView(container, habit, year, week, habitData, settings) {
		const { weekStart, language: lang } = settings;
		const cellsEl = container.querySelector('.habitmap-cells');
		const labelsEl = container.querySelector('.habitmap-top-labels');
		const daysEl = container.querySelector('.habitmap-days-col');
		if (!cellsEl || !labelsEl || !daysEl) return;

		cellsEl.innerHTML = '';
		labelsEl.innerHTML = '';
		daysEl.innerHTML = '';

		const startDay = getWeekStart(year, week, weekStart);
		const today = isoDate(new Date());
		const dayLabels = orderedDays(lang, weekStart);

		const row = document.createElement('div');
		row.className = 'habitmap-week-row';

		for (let i = 0; i < 7; i++) {
			const d = new Date(startDay);
			d.setDate(startDay.getDate() + i);
			const ds = isoDate(d);

			const wrap = document.createElement('div');
			wrap.className = 'habitmap-week-cell-wrap';

			const dayLabel = document.createElement('div');
			dayLabel.className = 'habitmap-week-day-label';
			dayLabel.textContent = dayLabels[i];

			const cell = document.createElement('div');
			cell.className = 'habitmap-cell habitmap-week-cell';
			cell.dataset.date = ds;
			cell.dataset.level = habitData[ds] ? '1' : '0';
			if (ds === today) cell.classList.add('habitmap-cell--today');
			cell.title = ds;
			cell.addEventListener('click', () => toggle(habit, ds));

			const dateLabel = document.createElement('div');
			dateLabel.className = 'habitmap-week-date-label';
			dateLabel.textContent = `${d.getMonth() + 1}/${d.getDate()}`;

			wrap.appendChild(dayLabel);
			wrap.appendChild(cell);
			wrap.appendChild(dateLabel);
			row.appendChild(wrap);
		}
		cellsEl.appendChild(row);
	}

	// ─── Core ─────────────────────────────────────────────────────────────────

	function buildSubtitle(view, year, month, week, lang) {
		const m = I18N[lang].months;
		if (lang === 'zh') {
			if (view === 'month') return `${year} 年 ${month} 月`;
			if (view === 'week')  return `${year} 年第 ${week} 周`;
			return `${year} 年`;
		}
		if (view === 'month') return `${m[month - 1]} ${year}`;
		if (view === 'week')  return `Week ${week} · ${year}`;
		return String(year);
	}

	function isDarkTheme(settings) {
		if (settings && typeof settings.themeDark === 'boolean') return settings.themeDark;
		try {
			const bg = getComputedStyle(document.body).backgroundColor;
			const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
			if (m) {
				const luminance = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
				return luminance < 128;
			}
		} catch (e) {
			// ignore and fall back to light theme
		}
		return false;
	}

	function render(container, data, settings) {
		const habit = container.dataset.habit;
		const view = container.dataset.view || 'year';
		const year = parseInt(container.dataset.year);
		const month = parseInt(container.dataset.month);
		const week = parseInt(container.dataset.week);
		const habitData = (data && data[habit]) || {};

		container.classList.toggle('habitmap-theme-dark', isDarkTheme(settings));

		// Update subtitle with localised text
		const subtitleEl = container.querySelector('.habitmap-subtitle');
		if (subtitleEl) subtitleEl.textContent = buildSubtitle(view, year, month, week, settings.language);

		if (view === 'month') buildMonthView(container, habit, year, month, habitData, settings);
		else if (view === 'week') buildWeekView(container, habit, year, week, habitData, settings);
		else buildYearView(container, habit, year, habitData, settings);
	}

	function rememberSnapshot(data, settings) {
		lastDataJson = JSON.stringify(data);
		lastSettingsJson = JSON.stringify(settings);
	}

	function renderAll(data, settings) {
		dataCache = data;
		settingsCache = settings;
		rememberSnapshot(data, settings);
		document.querySelectorAll('.habitmap-container').forEach((el) => {
			el.dataset.initialized = 'true';
			render(el, data, settings);
		});
	}

	// Re-fetch data from the plugin and re-render only if something changed.
	// Called when the window regains focus, when the app becomes visible, and
	// periodically — this is how synced changes from other devices show up.
	async function refresh() {
		if (refreshing) return;
		refreshing = true;
		try {
			const [data, settings] = await Promise.all([fetchData(true), fetchSettings(true)]);
			if (data === null) return;
			const dataJson = JSON.stringify(data);
			const settingsJson = JSON.stringify(settings);
			if (dataJson !== lastDataJson || settingsJson !== lastSettingsJson) {
				renderAll(data, settings);
			}
		} finally {
			refreshing = false;
		}
	}

	async function init(container) {
		const [data, settings] = await Promise.all([fetchData(), fetchSettings()]);
		if (data === null) {
			setTimeout(() => {
				if (document.contains(container) && !container.dataset.initialized) init(container);
			}, 1000);
			return;
		}
		if (lastDataJson === null) rememberSnapshot(data, settings);
		container.dataset.initialized = 'true';
		render(container, data, settings);
	}

	async function toggle(habit, date) {
		try {
			const newData = await pluginCall({
				type: 'checkIn',
				habits: getHabitNames(),
				habit,
				date,
			});
			if (!newData) return;
			const settings = await fetchSettings();
			renderAll(newData, settings);
		} catch (e) {
			console.warn('[habitmap] toggle failed:', e);
			// Pick up whatever state the plugin currently has
			refresh();
		}
	}

	function initPending() {
		document.querySelectorAll('.habitmap-container:not([data-initialized])').forEach(init);
	}

	function setup() {
		initPending();
		new MutationObserver(initPending).observe(document.body || document.documentElement, {
			childList: true,
			subtree: true,
		});
		window.addEventListener('focus', refresh);
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden) refresh();
		});
		window.addEventListener('pageshow', refresh);
		setInterval(() => {
			if (!document.hidden) refresh();
		}, 15000);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', setup);
	} else {
		setup();
	}
})();
