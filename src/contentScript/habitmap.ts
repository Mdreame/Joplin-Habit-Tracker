// Markdown-it plugin: renders ```habitmap fenced blocks as interactive heatmaps

export default function (context: any) {
	return {
		plugin: async function (markdownIt: any) {
			const defaultFence =
				markdownIt.renderer.rules.fence?.bind(markdownIt.renderer.rules) ||
				function (tokens: any[], idx: number, options: any, _env: any, self: any) {
					return self.renderToken(tokens, idx, options);
				};

			markdownIt.renderer.rules.fence = function (
				tokens: any[],
				idx: number,
				options: any,
				env: any,
				self: any,
			) {
				const token = tokens[idx];
				if (token.info.trim() !== 'habitmap') {
					return defaultFence(tokens, idx, options, env, self);
				}
				return renderHeatmap(parseConfig(token.content.trim()));
			};
		},

		assets: function () {
			return [{ name: 'habitmap.css' }, { name: 'habitmap-runtime.js' }];
		},
	};
}

type ViewType = 'year' | 'month' | 'week';

interface HabitConfig {
	habit: string;
	view: ViewType;
	year: number;
	month: number; // 1–12
	week: number;  // ISO week number
	title?: string;
}

function getISOWeek(d: Date): number {
	const tmp = new Date(d);
	tmp.setHours(0, 0, 0, 0);
	tmp.setDate(tmp.getDate() + 3 - ((tmp.getDay() + 6) % 7));
	const w1 = new Date(tmp.getFullYear(), 0, 4);
	return 1 + Math.round(((tmp.getTime() - w1.getTime()) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

function parseConfig(content: string): HabitConfig {
	const cfg: Record<string, string> = {};
	for (const line of content.split('\n')) {
		const i = line.indexOf(':');
		if (i === -1) continue;
		const k = line.slice(0, i).trim();
		const v = line.slice(i + 1).trim();
		if (k) cfg[k] = v;
	}
	const now = new Date();
	const view = (['year', 'month', 'week'].includes(cfg['view']) ? cfg['view'] : 'year') as ViewType;
	return {
		habit: cfg['habit'] || 'habit',
		view,
		year: parseInt(cfg['year']) || now.getFullYear(),
		month: parseInt(cfg['month']) || now.getMonth() + 1,
		week: parseInt(cfg['week']) || getISOWeek(now),
		title: cfg['title'],
	};
}

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function subtitle(cfg: HabitConfig): string {
	if (cfg.view === 'month') return `${MONTHS[cfg.month - 1]} ${cfg.year}`;
	if (cfg.view === 'week') return `Week ${cfg.week} · ${cfg.year}`;
	return String(cfg.year);
}

function renderHeatmap(cfg: HabitConfig): string {
	const { habit, view, year, month, week, title } = cfg;
	const id = `habitmap-${habit}-${view}-${year}-${month}-${week}`.replace(/[^a-zA-Z0-9_-]/g, '_');

	return `<div class="habitmap-container habitmap-view-${view} joplin-editable"
     id="${id}"
     data-habit="${ea(habit)}"
     data-view="${view}"
     data-year="${year}"
     data-month="${month}"
     data-week="${week}">
  <div class="habitmap-header">
    <span class="habitmap-title">${eh(title || habit)}</span>
    <span class="habitmap-subtitle">${subtitle(cfg)}</span>
  </div>
  <div class="habitmap-body">
    <div class="habitmap-days-col"></div>
    <div class="habitmap-grid-wrap">
      <div class="habitmap-top-labels"></div>
      <div class="habitmap-cells"></div>
    </div>
  </div>
</div>`;
}

function eh(s: string) {
	return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function ea(s: string) {
	return s.replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
