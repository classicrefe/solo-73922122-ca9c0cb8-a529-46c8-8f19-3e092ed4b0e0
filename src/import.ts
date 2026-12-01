/**
 * 别班讲义摘入 / 撤回核心（纯函数，无 DOM 依赖）。
 *
 * 摘入规则（按需求逐条落实）：
 * - 粘贴供稿后，按供稿中的出现位置勾选要摘的段，并在本稿选一段作插入点；
 *   摘段照供稿顺序插到该段「之前」，各领一个本稿未用的段号。
 * - 共引的脚注只带入一次：本稿里同号脚注只有一条且逐行同文时共用；
 *   其他撞号（重号或同号异文）给摘来的注另起未用新号。
 * - 本稿「只引用、未登记」的脚注号也算占用，新号不能撞上。
 * - 摘段所引脚注在供稿里缺失，或供稿脚注重号，整次摘入退回（不产生任何改动）。
 *
 * 撤回规则：
 * - 撤回上一次摘入；撤回后，这期间的其他改动照留。
 * - 若摘入段已缺失、重号，或文字、引用与摘入时不同，提示原因并保留现稿（不动）。
 * - 脚注只删「当次新增、按号仍能唯一找到、内容如初、且未被剩余正文引用」的条目；
 *   不满足的条目保留，并在结果里说明。
 */
import type { Footnote, Paragraph } from './layout';
import { normalizeLines } from './layout';
import { formatFootnotes, formatParagraphs, parseFootnotes, parseParagraphs } from './parse';

/** 供稿里可供勾选的一个段（保留供稿中的原始顺序） */
export interface SourceCandidate {
  /** 在供稿段落数组中的下标（0 起），同时也是勾选标识 */
  index: number;
  /** 供稿原段号，仅用于展示 */
  sourceNumber: string;
  paragraph: Paragraph;
  /** 本段引用、但供稿脚注表里没有的脚注号（整次摘入会因此退回） */
  missingRefs: string[];
}

export interface FootnotePlanItem {
  /** 供稿原脚注号 */
  sourceId: string;
  /** 摘入后在本稿使用的脚注号（共用时等于 sourceId，撞号时为新号） */
  targetId: string;
  lines: string[];
  /** 与本稿同号脚注逐行同文，直接共用，不新增脚注条目 */
  shared: boolean;
}

export interface ParagraphPlanItem {
  sourceIndex: number;
  sourceNumber: string;
  /** 摘入后领到的本稿段号 */
  targetNumber: string;
  lines: string[];
  /** 已映射到本稿号的脚注引用（去重、保序） */
  refs: string[];
}

export interface ImportPlan {
  /** 本稿插入点段号；摘段插到该段之前 */
  anchorNumber: string;
  candidates: SourceCandidate[];
  /** 本稿当前可选的插入点段号（按正文顺序） */
  anchorNumbers: string[];
  paragraphs: ParagraphPlanItem[];
  footnotes: FootnotePlanItem[];
  /** 不允许执行的致命问题：供稿缺注、供稿脚注重号、勾选为空、插入点缺失等 */
  errors: string[];
  /** 仅提示，不阻止执行 */
  warnings: string[];
}

/** 一次成功摘入留下的记录，供撤回使用 */
export interface ImportRecord {
  id: number;
  createdAt: number;
  anchorNumber: string;
  paragraphs: ParagraphPlanItem[];
  footnotes: FootnotePlanItem[];
}

export interface UndoResult {
  ok: boolean;
  reason: string | null;
  /** 撤回后仍保留（未删）的当次新增脚注号及原因 */
  keptFootnotes: { id: string; reason: string }[];
  record: ImportRecord | null;
}

const ARABIC_MAX = 4096;

/** 段号是否为可自动续号的阿拉伯数字字符串 */
export function isNumericId(id: string): boolean {
  return /^\d+$/u.test(id.trim());
}

/** 脚注号是否为 n 加阿拉伯数字（如 n1、n12） */
function isNumericNoteId(id: string): boolean {
  return /^n\d+$/u.test(id.trim());
}

function noteNumber(id: string): number {
  return Number(id.trim().slice(1));
}

function uniqueTrimmed(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 本稿占用号 = 已登记脚注号 ∪ 正文引用到但未登记的号（只引未注也算占用） */
export function occupiedNoteIds(footnotes: Footnote[], paragraphs: Paragraph[]): Set<string> {
  const occupied = new Set<string>(footnotes.map((f) => f.id.trim()));
  for (const p of paragraphs) {
    for (const ref of p.footnoteRefs) occupied.add(ref.trim());
  }
  occupied.delete('');
  return occupied;
}

function duplicateIds(footnotes: Footnote[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const f of footnotes) {
    const id = f.id.trim();
    if (!id) continue;
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

/** 在占用号之外取一个未用脚注号；优先 n 续号，数字段溢出时退回 nx 前缀 */
export function nextFreeNoteId(occupied: Set<string>): string {
  let max = 0;
  for (const id of occupied) {
    if (isNumericNoteId(id)) max = Math.max(max, noteNumber(id));
  }
  for (let n = max + 1; n <= ARABIC_MAX; n++) {
    const id = `n${n}`;
    if (!occupied.has(id)) return id;
  }
  let suffix = 1;
  // 理论兜底：数字号用尽
  for (;;) {
    const id = `nx${suffix}`;
    if (!occupied.has(id)) return id;
    suffix++;
  }
}

/** 在已用段号之外取一个未用段号；优先阿拉伯数字续号，否则用 x 前缀 */
export function nextFreeParagraphNumber(used: Set<string>): string {
  let max = 0;
  for (const id of used) {
    if (isNumericId(id)) max = Math.max(max, Number(id.trim()));
  }
  for (let n = max + 1; n <= ARABIC_MAX; n++) {
    const id = String(n);
    if (!used.has(id)) return id;
  }
  let suffix = 1;
  for (;;) {
    const id = `x${suffix}`;
    if (!used.has(id)) return id;
    suffix++;
  }
}

function sameLines(a: string[], b: string[]): boolean {
  const na = normalizeLines(a);
  const nb = normalizeLines(b);
  return na.length === nb.length && na.every((line, i) => line === nb[i]);
}

/**
 * 规划一次摘入：只做计算，不改本稿。
 * @param sourceParagraphsText 供稿正文文本（与本稿同一套 `## 段号 | 引用` 语法）
 * @param sourceFootnotesText  供稿脚注文本
 * @param selectedIndexes      勾选的供稿段下标（任意顺序，规划时按供稿出现位置排序）
 * @param anchorNumber         本稿插入点段号；摘段插到该段之前
 */
export function planImport(
  sourceParagraphsText: string,
  sourceFootnotesText: string,
  selectedIndexes: number[],
  anchorNumber: string,
  draftParagraphs: Paragraph[],
  draftFootnotes: Footnote[],
): ImportPlan {
  const errors: string[] = [];
  const warnings: string[] = [];

  const sourceParagraphs = parseParagraphs(sourceParagraphsText);
  const sourceFootnotes = parseFootnotes(sourceFootnotesText);

  // 供稿脚注重号 → 整次退回
  const sourceDupNotes = duplicateIds(sourceFootnotes);
  if (sourceDupNotes.length > 0) {
    errors.push(`供稿脚注重号：${sourceDupNotes.join('、')}，无法判定该带哪一条，整次摘入退回。`);
  }
  const sourceNoteById = new Map(sourceFootnotes.map((f) => [f.id.trim(), f]));

  const selected = new Set(selectedIndexes);
  const candidates: SourceCandidate[] = [];
  for (const p of sourceParagraphs) {
    const index = candidates.length;
    const refs = uniqueTrimmed(p.footnoteRefs);
    const missingRefs = refs.filter((id) => !sourceNoteById.has(id));
    candidates.push({
      index,
      sourceNumber: p.number.trim(),
      paragraph: { ...p, number: p.number.trim(), footnoteRefs: refs },
      missingRefs,
    });
  }

  const chosen = candidates
    .filter((c) => selected.has(c.index))
    .sort((a, b) => a.index - b.index);

  if (chosen.length === 0) errors.push('还没有勾选要摘入的供稿段。');

  // 摘段所引脚注在供稿缺失 → 整次退回
  const missing = new Set<string>();
  for (const c of chosen) for (const id of c.missingRefs) missing.add(id);
  if (missing.size > 0) {
    errors.push(
      `摘段引用的脚注在供稿中缺失：${[...missing].join('、')}，整次摘入退回。`,
    );
  }

  const anchorNumbers = draftParagraphs.map((p) => p.number.trim());
  const anchor = anchorNumber.trim();
  if (!anchor) {
    errors.push('还没有选择本稿插入点。');
  } else if (!anchorNumbers.includes(anchor)) {
    errors.push(`插入点段「${anchor}」在本稿中找不到，整次摘入退回。`);
  }

  // 本稿脚注若重号，同号即不满足「只有一条」，不得共用
  const draftNoteById = new Map<string, Footnote>();
  for (const f of draftFootnotes) {
    const id = f.id.trim();
    if (id && !draftNoteById.has(id)) draftNoteById.set(id, f);
  }
  const draftDupNotes = duplicateIds(draftFootnotes);
  const draftDuplicatedIds = new Set(draftDupNotes);
  if (draftDupNotes.length > 0) {
    warnings.push(`本稿脚注重号：${draftDupNotes.join('、')}，该号不满足「只有一条」，摘入注一律另起新号。`);
  }

  const occupied = occupiedNoteIds(draftFootnotes, draftParagraphs);
  const usedParagraphNumbers = new Set(draftParagraphs.map((p) => p.number.trim()));

  const footnotePlans: FootnotePlanItem[] = [];
  const footnoteBySource = new Map<string, FootnotePlanItem>();
  const paragraphPlans: ParagraphPlanItem[] = [];

  // 先规划脚注：按摘段（供稿顺序）首次引用的次序处理，共引只带入一次
  for (const c of chosen) {
    for (const sourceId of c.paragraph.footnoteRefs) {
      if (footnoteBySource.has(sourceId)) continue;
      const sourceNote = sourceNoteById.get(sourceId);
      if (!sourceNote) continue; // 缺失已在上面记为致命错误
      const lines = normalizeLines(sourceNote.lines);
      const draftNote = draftNoteById.get(sourceId);
      let targetId: string;
      let shared = false;
      if (draftNote && !draftDuplicatedIds.has(sourceId) && sameLines(draftNote.lines, lines)) {
        // 本稿同号、唯一一条、且逐行同文 → 共用
        targetId = sourceId;
        shared = true;
      } else {
        // 撞号（本稿无此号、同号异文、或本稿该号本身重号）→ 另起新号
        targetId = nextFreeNoteId(occupied);
        occupied.add(targetId);
      }
      const item: FootnotePlanItem = { sourceId, targetId, lines, shared };
      footnotePlans.push(item);
      footnoteBySource.set(sourceId, item);
    }
  }

  // 再规划摘段段号：各领一个未用段号
  for (const c of chosen) {
    const targetNumber = nextFreeParagraphNumber(usedParagraphNumbers);
    usedParagraphNumbers.add(targetNumber);
    const refs = c.paragraph.footnoteRefs.map((id) =>
      footnoteBySource.get(id) ? footnoteBySource.get(id)!.targetId : id,
    );
    paragraphPlans.push({
      sourceIndex: c.index,
      sourceNumber: c.sourceNumber,
      targetNumber,
      lines: [...c.paragraph.lines],
      refs: uniqueTrimmed(refs),
    });
  }

  return {
    anchorNumber: anchor,
    candidates,
    anchorNumbers,
    paragraphs: paragraphPlans,
    footnotes: footnotePlans,
    errors,
    warnings,
  };
}

export interface AppliedDocument {
  paragraphsText: string;
  footnotesText: string;
}

/** 按规划把摘段与新增脚注写进本稿文本；规划有致命错误时抛错（调用方应先判断） */
export function applyImport(
  draftParagraphsText: string,
  draftFootnotesText: string,
  plan: ImportPlan,
): AppliedDocument {
  if (plan.errors.length > 0) {
    throw new Error(plan.errors[0]);
  }
  const paragraphs = parseParagraphs(draftParagraphsText);
  const footnotes = parseFootnotes(draftFootnotesText);

  const index = paragraphs.findIndex((p) => p.number.trim() === plan.anchorNumber);
  const newParagraphs: Paragraph[] = plan.paragraphs.map((item, i) => ({
    id: `imported-${item.sourceIndex}-${i}`,
    number: item.targetNumber,
    lines: [...item.lines],
    footnoteRefs: [...item.refs],
  }));

  const at = index < 0 ? paragraphs.length : index;
  const mergedParagraphs = [
    ...paragraphs.slice(0, at),
    ...newParagraphs,
    ...paragraphs.slice(at),
  ];

  const existingNoteIds = new Set(footnotes.map((f) => f.id.trim()));
  const newFootnotes = plan.footnotes
    .filter((f) => !f.shared)
    .filter((f) => !existingNoteIds.has(f.targetId))
    .map<Footnote>((f) => ({ id: f.targetId, lines: [...f.lines] }));

  return {
    paragraphsText: formatParagraphs(mergedParagraphs),
    footnotesText: formatFootnotes([...footnotes, ...newFootnotes]),
  };
}

/** 撤回前校验摘入段：缺失、重号、文字/引用变化都给出原因 */
export function verifyImportedParagraphs(
  paragraphs: Paragraph[],
  record: ImportRecord,
): { ok: boolean; reason: string | null } {
  const byNumber = new Map<string, Paragraph[]>();
  for (const p of paragraphs) {
    const number = p.number.trim();
    const list = byNumber.get(number) ?? [];
    list.push(p);
    byNumber.set(number, list);
  }
  for (const planned of record.paragraphs) {
    const list = byNumber.get(planned.targetNumber);
    if (!list || list.length === 0) {
      return {
        ok: false,
        reason: `摘入段「${planned.targetNumber}」（供稿原段 ${planned.sourceNumber}）已缺失，撤回会破坏现稿，已保留现稿。`,
      };
    }
    if (list.length > 1) {
      return {
        ok: false,
        reason: `摘入段「${planned.targetNumber}」在现稿中重号，无法唯一辨认，已保留现稿。`,
      };
    }
    const current = list[0];
    if (!sameLines(current.lines, planned.lines)) {
      return {
        ok: false,
        reason: `摘入段「${planned.targetNumber}」的正文与摘入时不同，已保留现稿。`,
      };
    }
    const currentRefs = uniqueTrimmed(current.footnoteRefs);
    const plannedRefs = uniqueTrimmed(planned.refs);
    if (
      currentRefs.length !== plannedRefs.length ||
      currentRefs.some((id, i) => id !== plannedRefs[i])
    ) {
      return {
        ok: false,
        reason: `摘入段「${planned.targetNumber}」的脚注引用与摘入时不同，已保留现稿。`,
      };
    }
  }
  return { ok: true, reason: null };
}

/**
 * 撤回上一次摘入。
 * 只删当次新增、按号仍能唯一找到、内容如初、且未被剩余正文引用的脚注；
 * 其余新增脚注保留并在结果中说明。期间的其他改动照留。
 */
export function undoImport(
  paragraphsText: string,
  footnotesText: string,
  record: ImportRecord,
): { document: AppliedDocument; result: UndoResult } {
  const paragraphs = parseParagraphs(paragraphsText);
  const footnotes = parseFootnotes(footnotesText);

  const verification = verifyImportedParagraphs(paragraphs, record);
  if (!verification.ok) {
    return {
      document: { paragraphsText, footnotesText },
      result: { ok: false, reason: verification.reason, keptFootnotes: [], record },
    };
  }

  const importedNumbers = new Set(record.paragraphs.map((p) => p.targetNumber));
  const remainingParagraphs = paragraphs.filter((p) => !importedNumbers.has(p.number.trim()));

  // 剩余正文仍引用到的脚注号（摘入段之外的「其他改动」可能引用了新脚注）
  const stillReferenced = new Set<string>();
  for (const p of remainingParagraphs) {
    for (const ref of p.footnoteRefs) stillReferenced.add(ref.trim());
  }

  const keptFootnotes: { id: string; reason: string }[] = [];
  const removableIds = new Set<string>();
  for (const planned of record.footnotes) {
    if (planned.shared) continue; // 共用的本就不是当次新增
    const matches = footnotes.filter((f) => f.id.trim() === planned.targetId);
    if (matches.length === 0) {
      keptFootnotes.push({ id: planned.targetId, reason: '现稿中已找不到' });
      continue;
    }
    if (matches.length > 1) {
      keptFootnotes.push({ id: planned.targetId, reason: '现稿中重号，无法唯一辨认' });
      continue;
    }
    if (!sameLines(matches[0].lines, planned.lines)) {
      keptFootnotes.push({ id: planned.targetId, reason: '内容已与摘入时不同' });
      continue;
    }
    if (stillReferenced.has(planned.targetId)) {
      keptFootnotes.push({ id: planned.targetId, reason: '仍被摘入段之外的正文引用' });
      continue;
    }
    removableIds.add(planned.targetId);
  }

  const remainingFootnotes = footnotes.filter((f) => !removableIds.has(f.id.trim()));

  return {
    document: {
      paragraphsText: formatParagraphs(remainingParagraphs),
      footnotesText: formatFootnotes(remainingFootnotes),
    },
    result: { ok: true, reason: null, keptFootnotes, record },
  };
}
