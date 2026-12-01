import type { Footnote, LayoutInput, LayoutResult, Paragraph } from './layout';
import { paginate } from './layout';
import { parseFootnotes, parseParagraphs } from './parse';
import { applyImport, planImport, undoImport } from './import';
import type { ImportRecord } from './import';
import {
  SAMPLE_FOOTNOTES,
  SAMPLE_OLD_STARTS,
  SAMPLE_PAGE_LINES,
  SAMPLE_PARAGRAPHS,
} from './sample';
import './style.css';

interface ProofState {
  paragraphsText: string;
  footnotesText: string;
  linesPerPage: number;
  oldStartsText: string;
  /** 改注前的对照稿 */
  baseline: LayoutResult | null;
  /** 供稿（别班讲义）正文与脚注原文 */
  sourceParagraphsText: string;
  sourceFootnotesText: string;
  /** 勾选的供稿段下标 */
  selectedSource: number[];
  /** 本稿插入点段号 */
  anchorNumber: string;
  /** 历次成功摘入记录，栈顶为最近一次 */
  importStack: ImportRecord[];
  /** 摘入/撤回操作提示（只在当前会话保留） */
  importLog: { tone: 'ok' | 'bad' | 'info'; text: string }[];
}

const STORAGE_KEY = 'proof-paginator-state-v2';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function initialState(): ProofState {
  return {
    paragraphsText: SAMPLE_PARAGRAPHS,
    footnotesText: SAMPLE_FOOTNOTES,
    linesPerPage: SAMPLE_PAGE_LINES,
    oldStartsText: SAMPLE_OLD_STARTS,
    baseline: null,
    sourceParagraphsText: '',
    sourceFootnotesText: '',
    selectedSource: [],
    anchorNumber: '',
    importStack: [],
    importLog: [],
  };
}

function loadState(): ProofState {
  const fallback = initialState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ProofState>;
    return {
      paragraphsText:
        typeof parsed.paragraphsText === 'string' ? parsed.paragraphsText : SAMPLE_PARAGRAPHS,
      footnotesText:
        typeof parsed.footnotesText === 'string' ? parsed.footnotesText : SAMPLE_FOOTNOTES,
      linesPerPage:
        typeof parsed.linesPerPage === 'number' && parsed.linesPerPage > 0
          ? parsed.linesPerPage
          : SAMPLE_PAGE_LINES,
      oldStartsText:
        typeof parsed.oldStartsText === 'string' ? parsed.oldStartsText : SAMPLE_OLD_STARTS,
      baseline: null,
      sourceParagraphsText:
        typeof parsed.sourceParagraphsText === 'string' ? parsed.sourceParagraphsText : '',
      sourceFootnotesText:
        typeof parsed.sourceFootnotesText === 'string' ? parsed.sourceFootnotesText : '',
      selectedSource: Array.isArray(parsed.selectedSource)
        ? parsed.selectedSource.filter((n): n is number => typeof n === 'number')
        : [],
      anchorNumber: typeof parsed.anchorNumber === 'string' ? parsed.anchorNumber : '',
      importStack: Array.isArray(parsed.importStack) ? (parsed.importStack as ImportRecord[]) : [],
      importLog: [],
    };
  } catch {
    return fallback;
  }
}

const state = loadState();

function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        paragraphsText: state.paragraphsText,
        footnotesText: state.footnotesText,
        linesPerPage: state.linesPerPage,
        oldStartsText: state.oldStartsText,
        sourceParagraphsText: state.sourceParagraphsText,
        sourceFootnotesText: state.sourceFootnotesText,
        selectedSource: state.selectedSource,
        anchorNumber: state.anchorNumber,
        importStack: state.importStack,
      }),
    );
  } catch {
    /* 隐私模式下忽略 */
  }
}

function currentInput(): LayoutInput {
  const paragraphs: Paragraph[] = parseParagraphs(state.paragraphsText);
  const footnotes: Footnote[] = parseFootnotes(state.footnotesText);
  return {
    paragraphs,
    footnotes,
    linesPerPage: state.linesPerPage,
    oldPageStarts: state.oldStartsText
      .split(/[\s,，、;；]+/u)
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

function noteLineCount(footnote: Footnote): number {
  return footnote.lines.filter((line) => line.trim()).length;
}

/* ------------------------------------------------------------------ 渲染 */

function renderPage(page: LayoutResult['pages'][number], input: LayoutInput): string {
  const byId = new Map(input.footnotes.map((f) => [f.id.trim(), f]));
  const blocks = page.body
    .map((block) => {
      const lines = block.lines
        .map((line) => `<span class="body-line">${escapeHtml(line)}</span>`)
        .join('');
      const refs =
        block.footnoteRefs.length > 0
          ? `<div class="block-refs">引${block.footnoteRefs
              .map((id) => {
                const n = byId.get(id);
                const badge = n && page.sharedFootnoteIds.includes(id) ? ' ref--shared' : '';
                return `<span class="ref-id${badge}">${escapeHtml(id)}</span>`;
              })
              .join('')}</div>`
          : '';
      const mark = block.overflow
        ? `<div class="overflow-mark">此段连同脚注超过每页 ${input.linesPerPage} 行，无法整段排入</div>`
        : '';
      return `<article class="block${block.overflow ? ' block--overflow' : ''}">
        <div class="block-head"><span class="block-number">§${escapeHtml(block.number)}</span>${refs}</div>
        ${mark}
        <div class="block-lines">${lines}</div>
      </article>`;
    })
    .join('');

  const notes =
    page.footnoteIds.length === 0
      ? ''
      : `<div class="page-notes">
          <div class="notes-label">页底脚注 · ${page.footnoteLines} 行${
            page.sharedFootnoteIds.length > 0
              ? ` · ${page.sharedFootnoteIds.join('、')} 本页共用，只排一次`
              : ''
          }</div>
          <ol class="notes">${page.footnoteIds
            .map((id) => {
              const note = byId.get(id);
              const shared = page.sharedFootnoteIds.includes(id) ? ' note--shared' : '';
              const text = note
                ? note.lines
                    .filter((line) => line.trim())
                    .map((line) => `<span class="note-line">${escapeHtml(line)}</span>`)
                    .join('')
                : '<span class="note-missing">脚注表中没有这一条</span>';
              return `<li class="note${shared}" data-note="${escapeHtml(id)}">
                <span class="note-id">${escapeHtml(id)}</span>
                <span class="note-text">${text}</span>
              </li>`;
            })
            .join('')}</ol>
        </div>`;

  return `<section class="page${page.overflows ? ' page--overflow' : ''}" data-page="${page.number}">
    <header class="page-head">
      <span class="page-number">第 ${page.number} 页</span>
      <span class="page-start">页首 §${escapeHtml(page.startsWithParagraph)}</span>
      ${page.keepsLegacyStart ? '<span class="badge badge--legacy">旧稿页首</span>' : ''}
      ${page.sharedFootnoteIds.length > 0 ? '<span class="badge badge--shared">含共用脚注</span>' : ''}
    </header>
    ${blocks}
    ${notes}
    <footer class="page-foot">
      正文 ${page.bodyLines} 行 · 脚注 ${page.footnoteLines} 行 ·
      <span class="${page.overflows ? 'over' : ''}">合计 ${page.totalLines} / ${input.linesPerPage} 行</span>
    </footer>
  </section>`;
}

function stat(label: string, value: string, tone = ''): string {
  return `<div class="stat ${tone}"><span class="stat-value">${value}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
}

function renderResult(result: LayoutResult, input: LayoutInput): string {
  const sharedPages = result.pages.filter((p) => p.sharedFootnoteIds.length > 0);
  const legacyLine = !result.legacyApplied
    ? result.legacyWithdrawnReason
      ? '旧校样已撤下'
      : '未参与（无旧页首）'
    : `${result.legacyRetained} / ${result.legacyTotal}`;

  const banner = result.legacyWithdrawnReason
    ? `<div class="banner banner--withdraw" role="status">
        <strong>旧校样已撤下</strong>
        <span>${escapeHtml(result.legacyWithdrawnReason)}</span>
        <span>下方按新行数试排，标红段落需人工拆段或放宽行数。</span>
      </div>`
    : '';

  const warnings =
    result.warnings.length > 0
      ? `<ul class="warnings">${result.warnings.map((w) => `<li>⚠ ${escapeHtml(w)}</li>`).join('')}</ul>`
      : '';

  const baseline = state.baseline;
  let compare = '';
  if (baseline) {
    const delta = result.totalPages - baseline.totalPages;
    const deltaText = delta === 0 ? '总页数不变' : delta > 0 ? `多 ${delta} 页` : `少 ${-delta} 页`;
    compare = `<div class="compare">
      <span>对照稿 ${baseline.totalPages} 页 / 旧页首 ${baseline.legacyRetained}/${baseline.legacyTotal}</span>
      <span>现在 ${result.totalPages} 页 / 旧页首 ${result.legacyRetained}/${result.legacyTotal}</span>
      <span class="${delta > 0 ? 'change--bad' : 'change--ok'}">${deltaText}</span>
    </div>`;
  }

  const pagesHtml =
    input.paragraphs.length === 0
      ? '<div class="empty">还没有正文。按「## 段号 | 引用脚注」格式录入。</div>'
      : `<div class="pages">${result.pages.map((p) => renderPage(p, input)).join('')}</div>`;

  return `<div class="results">
    <div class="summary">
      ${stat('总页数', String(result.totalPages), 'stat--primary')}
      ${stat('正文段数', String(input.paragraphs.length))}
      ${stat('旧稿页首保留', legacyLine, result.legacyApplied ? 'stat--ok' : 'stat--muted')}
      ${stat('含共用脚注页', String(sharedPages.length))}
      ${stat(
        '装不下一页',
        result.overflowParagraphNumbers.length > 0
          ? `§${result.overflowParagraphNumbers.join('、§')}`
          : '无',
        result.overflowParagraphNumbers.length > 0 ? 'stat--bad' : '',
      )}
    </div>
    ${banner}
    ${compare}
    ${warnings}
    ${pagesHtml}
  </div>`;
}

/* ------------------------------------------------------------------ 编辑面板 */

function footnoteEditor(footnotes: Footnote[]): string {
  return `<div class="footnote-editor">
    <div class="editor-head">
      <h2>脚注逐行文字</h2>
      <div class="editor-hint">每行 <code>编号 | 文字</code>，段间用 <code>/</code> 分行。改完点「重新试排」。</div>
    </div>
    <textarea id="footnotes" spellcheck="false" aria-label="脚注逐行文字">${escapeHtml(
      state.footnotesText,
    )}</textarea>
    <ul class="footnote-stats">
      ${footnotes
        .map(
          (f) =>
            `<li><span>${escapeHtml(f.id)}</span><span>${noteLineCount(f)} 行</span></li>`,
        )
        .join('')}
    </ul>
  </div>`;
}

/* ------------------------------------------------------------------ 摘入面板 */

/** 渲染期计算预案；插入点缺省时默认本稿第一段 */
function buildImportPanelPlan() {
  const draftParagraphs = parseParagraphs(state.paragraphsText);
  const anchor =
    state.anchorNumber && draftParagraphs.some((p) => p.number.trim() === state.anchorNumber)
      ? state.anchorNumber
      : (draftParagraphs[0]?.number.trim() ?? '');
  return planImport(
    state.sourceParagraphsText,
    state.sourceFootnotesText,
    state.selectedSource,
    anchor,
    draftParagraphs,
    parseFootnotes(state.footnotesText),
  );
}

function renderImportPanel(): string {
  const plan = buildImportPanelPlan();
  const candidateHtml =
    plan.candidates.length === 0
      ? '<div class="empty">粘贴供稿正文后点「读取供稿」，这里会列出可摘的段。</div>'
      : `<ul class="pick-list">${plan.candidates
          .map((c) => {
            const checked = state.selectedSource.includes(c.index);
            const missing =
              c.missingRefs.length > 0
                ? `<span class="pick-warn">缺注 ${c.missingRefs
                    .map((m) => escapeHtml(m))
                    .join('、')}</span>`
                : '';
            const preview = c.paragraph.lines
              .filter((l) => l.trim())
              .slice(0, 2)
              .map((l) => escapeHtml(l))
              .join(' / ');
            return `<li class="pick-item${checked ? ' picked' : ''}">
              <label>
                <input type="checkbox" class="source-pick" data-index="${c.index}" ${
                  checked ? 'checked' : ''
                } />
                <span class="pick-number">供稿 §${escapeHtml(c.sourceNumber)}</span>
                ${missing}
                <span class="pick-preview">${preview}</span>
              </label>
            </li>`;
          })
          .join('')}</ul>`;

  const anchorOptions = plan.anchorNumbers
    .map(
      (n) =>
        `<option value="${escapeHtml(n)}"${
          n === state.anchorNumber ? ' selected' : ''
        }>§${escapeHtml(n)} 之前</option>`,
    )
    .join('');

  const planDetail =
    plan.paragraphs.length === 0
      ? '<div class="plan-empty">勾选供稿段并选择插入点后，这里给出摘入预案。</div>'
      : `<div class="plan-detail">
          <div class="plan-row"><strong>摘段落位</strong>
            <ol>${plan.paragraphs
              .map(
                (p) =>
                  `<li>供稿 §${escapeHtml(p.sourceNumber)} → 本稿新段 §${escapeHtml(
                    p.targetNumber,
                  )}，引 ${p.refs.length ? p.refs.map((r) => escapeHtml(r)).join('、') : '（无脚注）'}</li>`,
              )
              .join('')}</ol>
          </div>
          <div class="plan-row"><strong>脚注处置</strong>
            <ul>${plan.footnotes
              .map(
                (f) =>
                  `<li class="${f.shared ? 'plan-shared' : 'plan-new'}">${escapeHtml(
                    f.sourceId,
                  )} → ${escapeHtml(f.targetId)}${
                    f.shared ? '（同文共用，不新增）' : '（撞号或新见，另起号新增）'
                  }</li>`,
              )
              .join('')}</ul>
          </div>
        </div>`;

  const errorsHtml = plan.errors.length
    ? `<ul class="plan-errors">${plan.errors
        .map((e) => `<li>✕ ${escapeHtml(e)}</li>`)
        .join('')}</ul>`
    : '';
  const warnHtml = plan.warnings.length
    ? `<ul class="plan-warnings">${plan.warnings
        .map((w) => `<li>⚠ ${escapeHtml(w)}</li>`)
        .join('')}</ul>`
    : '';

  const logHtml = state.importLog.length
    ? `<ul class="import-log">${state.importLog
        .map((l) => `<li class="log--${l.tone}">${escapeHtml(l.text)}</li>`)
        .join('')}</ul>`
    : '';

  return `<section class="import-panel">
    <div class="editor-head">
      <h2>别班讲义摘入</h2>
      <div class="editor-hint">粘贴供稿 → 读取 → 勾选要摘的段并选本稿插入点 → 执行摘入；摘段照供稿顺序插到该段之前。</div>
    </div>
    <div class="import-grid">
      <div class="import-source">
        <label class="field"><span>供稿正文（同本稿语法）</span>
          <textarea id="sourceParagraphs" spellcheck="false" aria-label="供稿正文">${escapeHtml(
            state.sourceParagraphsText,
          )}</textarea>
        </label>
        <label class="field"><span>供稿脚注</span>
          <textarea id="sourceFootnotes" class="source-notes" spellcheck="false" aria-label="供稿脚注">${escapeHtml(
            state.sourceFootnotesText,
          )}</textarea>
        </label>
        <div class="import-actions">
          <button id="loadSource" class="button">读取供稿</button>
          <button id="doImport" class="button button--primary" ${
            plan.errors.length ? 'disabled' : ''
          }>执行摘入</button>
          <button id="undoImport" class="button" ${
            state.importStack.length === 0 ? 'disabled' : ''
          }>撤回上一次摘入（${state.importStack.length}）</button>
        </div>
      </div>
      <div class="import-plan">
        <label class="field"><span>本稿插入点（摘段插到该段之前）</span>
          <select id="importAnchor" ${plan.anchorNumbers.length === 0 ? 'disabled' : ''}>
            ${anchorOptions}
          </select>
        </label>
        ${candidateHtml}
        ${errorsHtml}
        ${warnHtml}
        ${planDetail}
        ${logHtml}
      </div>
    </div>
  </section>`;
}

function readImportEditors(): void {
  const sp = document.querySelector<HTMLTextAreaElement>('#sourceParagraphs');
  const sf = document.querySelector<HTMLTextAreaElement>('#sourceFootnotes');
  if (sp) state.sourceParagraphsText = sp.value;
  if (sf) state.sourceFootnotesText = sf.value;
}

function render(): void {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) return;
  const input = currentInput();
  const result = paginate(input);

  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div>
        <h1>校样分页台</h1>
        <p class="subtitle">改一条脚注，重排页底与分页：先求总页数最少，再尽量保住旧稿页首段号。</p>
      </div>
      <div class="top-actions">
        <button id="layout" class="button button--primary">重新试排</button>
        <button id="baseline" class="button">存为对照稿</button>
        <button id="reset" class="button button--ghost">恢复样例</button>
      </div>
    </header>

    <section class="settings">
      <label class="field">
        <span>每页行数上限</span>
        <input id="linesPerPage" type="number" min="1" step="1" value="${input.linesPerPage}" />
      </label>
      <label class="field field--wide">
        <span>旧稿页首段号</span>
        <input id="oldStarts" type="text" value="${escapeHtml(state.oldStartsText)}" />
      </label>
      <div class="settings-note">正文与脚注的行数合计不得超过上限；旧页首按段号匹配。</div>
    </section>

    <section class="workspace">
      <div class="editor">
        <div class="editor-head">
          <h2>正文（已断行）</h2>
          <div class="editor-hint">每段以 <code>## 段号 | 引用脚注</code> 起头，其下每行一个排版行。</div>
        </div>
        <textarea id="paragraphs" spellcheck="false" aria-label="正文已断行段落">${escapeHtml(
          state.paragraphsText,
        )}</textarea>
      </div>
      <div class="editor">
        ${footnoteEditor(input.footnotes)}
      </div>
    </section>

    ${renderImportPanel()}

    <section class="result-panel">
      ${renderResult(result, input)}
    </section>
  </main>`;
  bindEvents();
}

/* ------------------------------------------------------------------ 交互 */

function readEditors(): void {
  const paragraphs = document.querySelector<HTMLTextAreaElement>('#paragraphs');
  const footnotes = document.querySelector<HTMLTextAreaElement>('#footnotes');
  const lines = document.querySelector<HTMLInputElement>('#linesPerPage');
  const starts = document.querySelector<HTMLInputElement>('#oldStarts');
  if (paragraphs) state.paragraphsText = paragraphs.value;
  if (footnotes) state.footnotesText = footnotes.value;
  if (lines) {
    const value = Math.floor(Number(lines.value));
    state.linesPerPage = Number.isFinite(value) && value > 0 ? value : SAMPLE_PAGE_LINES;
  }
  if (starts) state.oldStartsText = starts.value;
}

function bindEvents(): void {
  document.querySelector<HTMLButtonElement>('#layout')?.addEventListener('click', () => {
    readEditors();
    persist();
    render();
  });

  document.querySelector<HTMLButtonElement>('#baseline')?.addEventListener('click', () => {
    readEditors();
    state.baseline = paginate(currentInput());
    persist();
    render();
  });

  document.querySelector<HTMLButtonElement>('#reset')?.addEventListener('click', () => {
    const fresh = initialState();
    state.paragraphsText = fresh.paragraphsText;
    state.footnotesText = fresh.footnotesText;
    state.linesPerPage = fresh.linesPerPage;
    state.oldStartsText = fresh.oldStartsText;
    state.baseline = null;
    state.sourceParagraphsText = fresh.sourceParagraphsText;
    state.sourceFootnotesText = fresh.sourceFootnotesText;
    state.selectedSource = fresh.selectedSource;
    state.anchorNumber = fresh.anchorNumber;
    state.importStack = fresh.importStack;
    state.importLog = fresh.importLog;
    persist();
    render();
  });

  // 行数上限与旧页首改动后立即重排，便于边改边看
  for (const id of ['#linesPerPage', '#oldStarts'] as const) {
    document.querySelector<HTMLInputElement>(id)?.addEventListener('change', () => {
      readEditors();
      persist();
      render();
    });
  }

  bindImportEvents();
}

/* ------------------------------------------------------------------ 摘入交互 */

function bindImportEvents(): void {
  document.querySelector<HTMLButtonElement>('#loadSource')?.addEventListener('click', () => {
    readImportEditors();
    state.selectedSource = [];
    const draft = parseParagraphs(state.paragraphsText);
    state.anchorNumber = state.anchorNumber || draft[0]?.number.trim() || '';
    state.importLog = [];
    persist();
    render();
  });

  document.querySelector<HTMLSelectElement>('#importAnchor')?.addEventListener('change', (e) => {
    readImportEditors();
    state.anchorNumber = (e.target as HTMLSelectElement).value;
    persist();
    render();
  });

  document.querySelectorAll<HTMLInputElement>('.source-pick').forEach((box) => {
    box.addEventListener('change', () => {
      readImportEditors();
      const index = Number(box.dataset.index);
      const set = new Set(state.selectedSource);
      if (box.checked) set.add(index);
      else set.delete(index);
      state.selectedSource = [...set].sort((a, b) => a - b);
      const draft = parseParagraphs(state.paragraphsText);
      if (!state.anchorNumber) state.anchorNumber = draft[0]?.number.trim() || '';
      persist();
      render();
    });
  });

  document.querySelector<HTMLButtonElement>('#doImport')?.addEventListener('click', () => {
    readImportEditors();
    readEditors();
    const draftParagraphs = parseParagraphs(state.paragraphsText);
    const anchor =
      state.anchorNumber && draftParagraphs.some((p) => p.number.trim() === state.anchorNumber)
        ? state.anchorNumber
        : (draftParagraphs[0]?.number.trim() ?? '');
    const plan = planImport(
      state.sourceParagraphsText,
      state.sourceFootnotesText,
      state.selectedSource,
      anchor,
      draftParagraphs,
      parseFootnotes(state.footnotesText),
    );
    if (plan.errors.length > 0) {
      state.importLog = [{ tone: 'bad', text: plan.errors.join('；') }];
      render();
      return;
    }
    const applied = applyImport(state.paragraphsText, state.footnotesText, plan);
    const record: ImportRecord = {
      id: (state.importStack[state.importStack.length - 1]?.id ?? 0) + 1,
      createdAt: Date.now(),
      anchorNumber: plan.anchorNumber,
      paragraphs: plan.paragraphs,
      footnotes: plan.footnotes,
    };
    state.paragraphsText = applied.paragraphsText;
    state.footnotesText = applied.footnotesText;
    state.importStack.push(record);
    const addedNotes = plan.footnotes.filter((f) => !f.shared).length;
    const sharedNotes = plan.footnotes.length - addedNotes;
    state.importLog = [
      {
        tone: 'ok',
        text: `已摘入 ${plan.paragraphs.length} 段（新段号 ${plan.paragraphs
          .map((p) => `§${p.targetNumber}`)
          .join('、')}），新增脚注 ${addedNotes} 条${
          sharedNotes > 0 ? `，同文共用 ${sharedNotes} 条` : ''
        }，插到 §${plan.anchorNumber} 之前，校样已重排。`,
      },
    ];
    persist();
    render();
  });

  document.querySelector<HTMLButtonElement>('#undoImport')?.addEventListener('click', () => {
    readImportEditors();
    readEditors();
    const record = state.importStack[state.importStack.length - 1];
    if (!record) {
      state.importLog = [{ tone: 'info', text: '没有可撤回的摘入。' }];
      render();
      return;
    }
    const { document: nextDoc, result } = undoImport(
      state.paragraphsText,
      state.footnotesText,
      record,
    );
    if (!result.ok) {
      state.importLog = [{ tone: 'bad', text: result.reason ?? '撤回失败，现稿保留。' }];
      render();
      return;
    }
    state.paragraphsText = nextDoc.paragraphsText;
    state.footnotesText = nextDoc.footnotesText;
    state.importStack.pop();
    const kept = result.keptFootnotes.length
      ? `；脚注 ${result.keptFootnotes
          .map((k) => `${k.id}（${k.reason}，保留）`)
          .join('、')}`
      : '，当次新增脚注已一并删除';
    state.importLog = [
      {
        tone: 'ok',
        text: `已撤回第 ${record.id} 次摘入，摘入段已移除、校样已重排${kept}。期间的其他改动照留。`,
      },
    ];
    persist();
    render();
  });
}

render();
