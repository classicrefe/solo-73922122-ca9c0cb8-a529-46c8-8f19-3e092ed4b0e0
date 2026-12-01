import { describe, expect, it } from 'vitest';
import {
  applyImport,
  isNumericId,
  nextFreeNoteId,
  nextFreeParagraphNumber,
  occupiedNoteIds,
  planImport,
  undoImport,
} from './import';
import type { ImportRecord } from './import';
import { parseFootnotes, parseParagraphs, formatParagraphs } from './parse';

const draftParas = `## 1 | n1
本稿第一段。
## 2 | n2
本稿第二段。
## 3
本稿第三段。`;

const draftNotes = `n1 | 本稿注一甲 / 本稿注一乙
n2 | 本稿注二甲`;

const sourceParas = `## 甲1 | n1,n8
供稿第一段，引 n1 与 n8。
## 甲2 | n1
供稿第二段，共引 n1。
## 甲3 | n3,ghost
供稿第三段，引缺失注。
## 甲4
供稿无注段。`;

const sourceNotes = `n1 | 活字本指十六世纪欧洲所用的金属活字印刷。/ 此处据旧稿页边补注整理。
n8 | 供稿独有注。
n3 | 供稿注三。`;

function recordFrom(plan: ReturnType<typeof planImport>): ImportRecord {
  return {
    id: 1,
    createdAt: Date.now(),
    anchorNumber: plan.anchorNumber,
    paragraphs: plan.paragraphs,
    footnotes: plan.footnotes,
  };
}

describe('摘入规划', () => {
  it('按供稿顺序插到插入点之前，各领未用段号，共引脚注只带一次', () => {
    // 勾选顺序故意打乱，结果仍按供稿出现位置（甲1 在甲4 前）
    const plan = planImport(sourceParas, sourceNotes, [3, 0], '2', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(plan.errors).toEqual([]);
    expect(plan.paragraphs.map((p) => p.sourceNumber)).toEqual(['甲1', '甲4']);
    expect(plan.paragraphs.map((p) => p.targetNumber)).toEqual(['4', '5']);
    // n1、n8 各只规划一条
    expect(plan.footnotes.map((f) => f.sourceId)).toEqual(['n1', 'n8']);
    // n1 与本稿异文 → 不共用；n8 本稿没有 → 新增
    expect(plan.footnotes.map((f) => f.shared)).toEqual([false, false]);
    expect(plan.footnotes.map((f) => f.targetId)).toEqual(['n3', 'n4']);

    const applied = applyImport(draftParas, draftNotes, plan);
    const numbers = parseParagraphs(applied.paragraphsText).map((p) => p.number);
    // 摘段在插入点段 2 之前：1, 4, 5, 2, 3
    expect(numbers).toEqual(['1', '4', '5', '2', '3']);
    const notes = parseFootnotes(applied.footnotesText).map((f) => f.id);
    expect(notes).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('本稿同号且逐行同文时共用，不新增脚注条目', () => {
    const sameNote = `n1 | 活字本指十六世纪欧洲所用的金属活字印刷。/ 此处据旧稿页边补注整理。`;
    const plan = planImport(
      `## 甲1 | n1,n1\n供稿段。`,
      sameNote,
      [0],
      '1',
      parseParagraphs(draftParas),
      parseFootnotes(sameNote),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.footnotes).toHaveLength(1);
    expect(plan.footnotes[0].shared).toBe(true);
    expect(plan.footnotes[0].targetId).toBe('n1');
    const applied = applyImport(draftParas, sameNote, plan);
    // 脚注表没有新增条目
    expect(parseFootnotes(applied.footnotesText).map((f) => f.id)).toEqual(['n1']);
    // 摘段引用仍指向 n1（段内重复引用去重）
    const inserted = parseParagraphs(applied.paragraphsText).find((p) => p.number === '4')!;
    expect(inserted.footnoteRefs).toEqual(['n1']);
  });

  it('同号异文撞号时另起新号，且跳过本稿只引用未登记的占用号', () => {
    // 本稿段 3 引用 n3 但脚注表没有 n3 → n3 算占用，新号从 n4 起
    const draftWithGhostRef = `## 1 | n1\n本稿第一段。\n## 2 | n3\n本稿引了未登记的 n3。`;
    const plan = planImport(
      sourceParas,
      sourceNotes,
      [0],
      '1',
      parseParagraphs(draftWithGhostRef),
      parseFootnotes(draftNotes),
    );
    expect(plan.errors).toEqual([]);
    const targets = plan.footnotes.map((f) => [f.sourceId, f.targetId, f.shared] as const);
    expect(targets).toEqual([
      ['n1', 'n4', false], // n1 异文撞号
      ['n8', 'n5', false], // n8 新号；n3 被占用所以跳过
    ]);
    expect(occupiedNoteIds(parseFootnotes(draftNotes), parseParagraphs(draftWithGhostRef))).toContain('n3');
  });

  it('供稿脚注重号或摘段引用缺失注时整次退回（规划带错误，apply 拒绝执行）', () => {
    const dupNotes = `${sourceNotes}\nn8 | 重复的 n8。`;
    const dupPlan = planImport(sourceParas, dupNotes, [0], '1', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(dupPlan.errors.join()).toContain('重号');
    expect(() => applyImport(draftParas, draftNotes, dupPlan)).toThrow();

    const missingPlan = planImport(sourceParas, sourceNotes, [2], '1', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(missingPlan.errors.join()).toContain('缺失');
    expect(missingPlan.errors.join()).toContain('ghost');
    expect(() => applyImport(draftParas, draftNotes, missingPlan)).toThrow();
  });

  it('插入点在本稿找不到或未勾选段时退回', () => {
    const noPick = planImport(sourceParas, sourceNotes, [], '1', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(noPick.errors.join()).toContain('勾选');
    const badAnchor = planImport(sourceParas, sourceNotes, [0], '99', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(badAnchor.errors.join()).toContain('找不到');
  });

  it('本稿同号脚注重号时，即使第一条同文也不共用，改走新号并告警', () => {
    const draftDup = `n1 | 活字本指十六世纪欧洲所用的金属活字印刷。/ 此处据旧稿页边补注整理。
n1 | 本稿里另一条重号的 n1。
n2 | 本稿注二甲。`;
    const plan = planImport(
      `## 甲1 | n1\n供稿段。`,
      `n1 | 活字本指十六世纪欧洲所用的金属活字印刷。/ 此处据旧稿页边补注整理。`,
      [0],
      '1',
      parseParagraphs(draftParas),
      parseFootnotes(draftDup),
    );
    expect(plan.warnings.join()).toContain('本稿脚注重号');
    expect(plan.footnotes).toHaveLength(1);
    expect(plan.footnotes[0].shared).toBe(false);
    // n1、n2 已占（重号 n1 仍登记），新号取 n3
    expect(plan.footnotes[0].targetId).toBe('n3');
  });

  it('段号与脚注号都取未用号，数字号续号', () => {
    expect(isNumericId('12')).toBe(true);
    expect(isNumericId('甲1')).toBe(false);
    const plan = planImport(sourceParas, sourceNotes, [3], '3', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(plan.paragraphs[0].targetNumber).toBe('4');
  });

  it('数字号用尽时退回字母前缀，绝不复用占用号', () => {
    const noteOccupied = new Set(['n1', 'n2', 'n3']);
    expect(nextFreeNoteId(noteOccupied)).toBe('n4');
    const exhaustedNotes = new Set(['n4096', 'nx1']);
    expect(nextFreeNoteId(exhaustedNotes)).toBe('nx2');
    const paraUsed = new Set(['1', '2', '4095']);
    expect(nextFreeParagraphNumber(paraUsed)).toBe('4096');
    const exhaustedParas = new Set(['4096']);
    expect(nextFreeParagraphNumber(exhaustedParas)).toBe('x1');
    // 常规取号不碰已有号
    expect(nextFreeParagraphNumber(new Set(['1', '3']))).toBe('4');
  });
});

describe('撤回上一次摘入', () => {
  function setup() {
    const plan = planImport(sourceParas, sourceNotes, [0, 1], '2', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    expect(plan.errors).toEqual([]);
    const applied = applyImport(draftParas, draftNotes, plan);
    const record = recordFrom(plan);
    return { plan, applied, record };
  }

  it('撤回删掉摘入段与当次新增脚注，恢复到摘入前文本', () => {
    const { applied, record } = setup();
    const { document, result } = undoImport(applied.paragraphsText, applied.footnotesText, record);
    expect(result.ok).toBe(true);
    expect(document.paragraphsText).toBe(draftParas);
    expect(document.footnotesText).toBe(draftNotes);
  });

  it('撤回后期间的其他改动照留；新脚注被剩余正文引用时保留该注并说明', () => {
    const { applied, record } = setup();
    // 摘入后：把本稿段 3 改为引用摘入带来的新注 n3，并新写一段本稿自己的内容
    let paras = applied.paragraphsText.replace('## 3\n', '## 3 | n3\n');
    paras = `${paras}\n## 6\n撤回后也要留下的本稿新增段。`;
    const { document, result } = undoImport(paras, applied.footnotesText, record);
    expect(result.ok).toBe(true);
    // 摘入段 4、5 已删，本稿新增段 6 保留，段 3 的引用改动保留
    const remaining = parseParagraphs(document.paragraphsText);
    expect(remaining.map((p) => p.number)).toEqual(['1', '2', '3', '6']);
    expect(remaining.find((p) => p.number === '3')!.footnoteRefs).toEqual(['n3']);
    // n3 仍被剩余正文引用 → 保留；n4 无人引用 → 删除
    expect(result.keptFootnotes.map((k) => k.id)).toEqual(['n3']);
    expect(result.keptFootnotes[0].reason).toContain('引用');
    expect(parseFootnotes(document.footnotesText).map((f) => f.id)).toEqual(['n1', 'n2', 'n3']);
  });

  it('摘入段文字或引用变化、缺失、重号时提示原因并保留现稿', () => {
    const { applied, record } = setup();

    // 文字被改
    const changed = applied.paragraphsText.replace('供稿第一段，引 n1 与 n8。', '被人改过的供稿第一段。');
    let r = undoImport(changed, applied.footnotesText, record);
    expect(r.result.ok).toBe(false);
    expect(r.result.reason).toContain('正文');
    expect(r.document.paragraphsText).toBe(changed);

    // 引用被改
    const refChanged = applied.paragraphsText.replace('## 4 | n3,n4', '## 4 | n3');
    r = undoImport(refChanged, applied.footnotesText, record);
    expect(r.result.ok).toBe(false);
    expect(r.result.reason).toContain('引用');

    // 缺失：删掉段 5 的整段（含其正文行）
    const allParas = parseParagraphs(applied.paragraphsText);
    const removed = formatParagraphs(allParas.filter((p) => p.number.trim() !== '5'));
    r = undoImport(removed, applied.footnotesText, record);
    expect(r.result.ok).toBe(false);
    expect(r.result.reason).toContain('缺失');

    // 重号
    const duplicated = `${applied.paragraphsText}\n## 4\n又一个四号段。`;
    r = undoImport(duplicated, applied.footnotesText, record);
    expect(r.result.ok).toBe(false);
    expect(r.result.reason).toContain('重号');
  });

  it('连续两次摘入后按后进先出撤回，第二次撤回恢复到首次摘入前', () => {
    // 第一次摘入：甲4（无注段）
    const plan1 = planImport(sourceParas, sourceNotes, [3], '1', parseParagraphs(draftParas), parseFootnotes(draftNotes));
    const applied1 = applyImport(draftParas, draftNotes, plan1);
    const rec1 = { ...recordFrom(plan1), id: 1 };
    expect(plan1.paragraphs[0].targetNumber).toBe('4');

    // 第二次摘入：甲1，本稿已多了段 4，新段号取 5
    const plan2 = planImport(sourceParas, sourceNotes, [0], '1', parseParagraphs(applied1.paragraphsText), parseFootnotes(applied1.footnotesText));
    const applied2 = applyImport(applied1.paragraphsText, applied1.footnotesText, plan2);
    const rec2 = { ...recordFrom(plan2), id: 2 };
    expect(plan2.paragraphs[0].targetNumber).toBe('5');
    // 第二次插到锚点 §1 之前；§4 已在 §1 之前，故 §5 落在 §4 与 §1 之间
    expect(parseParagraphs(applied2.paragraphsText).map((p) => p.number)).toEqual([
      '4',
      '5',
      '1',
      '2',
      '3',
    ]);

    // 撤回第二次 → 回到 applied1
    const undo2 = undoImport(applied2.paragraphsText, applied2.footnotesText, rec2);
    expect(undo2.result.ok).toBe(true);
    expect(undo2.document.paragraphsText).toBe(applied1.paragraphsText);
    expect(undo2.document.footnotesText).toBe(applied1.footnotesText);

    // 再撤回第一次 → 回到原稿
    const undo1 = undoImport(undo2.document.paragraphsText, undo2.document.footnotesText, rec1);
    expect(undo1.result.ok).toBe(true);
    expect(undo1.document.paragraphsText).toBe(draftParas);
    expect(undo1.document.footnotesText).toBe(draftNotes);
  });

  it('脚注内容已被改动或重号时不删该注，其余新增注照常删除', () => {
    const { applied, record } = setup();
    // applied 中 n3 装的是供稿 n1 的文字（序列化后分隔符为 ` / `）；改 n3，n4 保持原样
    const n3Line = applied.footnotesText
      .split('\n')
      .find((l) => l.startsWith('n3 | '))!;
    const notesChanged = applied.footnotesText.replace(n3Line, 'n3 | 被改过的注。');
    const { document, result } = undoImport(applied.paragraphsText, notesChanged, record);
    expect(result.ok).toBe(true);
    expect(result.keptFootnotes.map((k) => [k.id, k.reason] as const)).toEqual([
      ['n3', '内容已与摘入时不同'],
    ]);
    expect(parseFootnotes(document.footnotesText).map((f) => f.id)).toEqual(['n1', 'n2', 'n3']);

    // n3 在本稿重号 → 无法唯一辨认，保留；n4 仍可正常删除
    const notesDup = `${applied.footnotesText}\nn3 | 多出来的一条 n3。`;
    const dup = undoImport(applied.paragraphsText, notesDup, record);
    expect(dup.result.ok).toBe(true);
    expect(dup.result.keptFootnotes.map((k) => [k.id, k.reason] as const)).toEqual([
      ['n3', '现稿中重号，无法唯一辨认'],
    ]);
    expect(parseFootnotes(dup.document.footnotesText).map((f) => f.id)).toEqual([
      'n1',
      'n2',
      'n3',
      'n3',
    ]);
  });
});
