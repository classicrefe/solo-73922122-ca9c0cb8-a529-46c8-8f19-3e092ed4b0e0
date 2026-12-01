// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

async function mount(): Promise<void> {
  localStorage.clear();
  document.body.innerHTML = '<div id="app"></div>';
  // app.ts 在导入时立即渲染，因此每次重新导入前先重置模块缓存
  const vitest = await import('vitest');
  vitest.vi.resetModules();
  await import('./app');
}

function pages(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.page')];
}

describe('校样页面', () => {
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
  });

  it('初始样例渲染 6 页，页底脚注同页只出现一次', async () => {
    await mount();
    const ps = pages();
    expect(ps).toHaveLength(6);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('6');

    for (const page of ps) {
      const notes = [...page.querySelectorAll<HTMLElement>('.note')];
      const ids = notes.map((n) => n.dataset.note ?? '');
      expect(ids.length).toBe(new Set(ids).size);
    }

    // 第 1 页两段都引 n1，页底只排一条 n1
    const first = ps[0];
    expect([...first.querySelectorAll('.ref-id')].map((e) => e.textContent)).toEqual([
      'n1',
      'n1',
      'n2',
    ]);
    expect([...first.querySelectorAll('.note-id')].map((e) => e.textContent)).toEqual([
      'n1',
      'n2',
    ]);
    expect(first.querySelector('.notes-label')?.textContent).toContain('本页共用，只排一次');
    // 正文 7 行 + 脚注 4 行 = 11 行，未超 12 行；按引用次数会算成 14 行
    expect(first.querySelector('.page-foot')?.textContent?.replace(/\s+/g, ' ')).toContain(
      '合计 11 / 12 行',
    );
  });

  it('改 n1 为 5 行后重排为 7 页，旧页首命中数下降', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(
      /n1 \| .*/,
      'n1 | 一 / 二 / 三 / 四 / 五',
    );
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(pages()).toHaveLength(7);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('7');
    const foot = pages()[0].querySelector('.page-foot')?.textContent ?? '';
    expect(foot).not.toMatch(/合计 (13|14|15)/); // 未把 n1 重复计行
    expect(pages()[0].querySelector('.page-foot')?.textContent).toContain('合计 9 / 12 行');
  });

  it('改 n1 为 8 行后第 2 段装不下：标红该段并撤下旧校样', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(/n1 \| .*/, 'n1 | 一 / 二 / 三 / 四 / 五 / 六 / 七 / 八');
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    const banner = document.querySelector('.banner--withdraw');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('旧校样已撤下');
    expect(banner?.textContent).toContain('第 2 段');

    const overflowBlock = document.querySelector('.block--overflow');
    expect(overflowBlock).not.toBeNull();
    expect(overflowBlock?.querySelector('.block-number')?.textContent).toBe('§2');
    expect(overflowBlock?.querySelector('.overflow-mark')?.textContent).toContain(
      '无法整段排入',
    );

    // 旧校样撤下后不再出现旧页首徽标
    expect(document.querySelectorAll('.badge--legacy')).toHaveLength(0);
    expect(document.querySelector('.stat--muted .stat-value')?.textContent).toBe(
      '旧校样已撤下',
    );
  });

  it('改行数上限立即重排，且可存对照稿比较', async () => {
    await mount();
    const lines = document.querySelector<HTMLInputElement>('#linesPerPage')!;
    lines.value = '11';
    lines.dispatchEvent(new Event('change'));
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('7');

    document.querySelector<HTMLButtonElement>('#baseline')!.click();
    expect(document.querySelector('.compare')?.textContent).toContain('对照稿 7 页');

    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(/n1 \| .*/, 'n1 | 一 / 二 / 三 / 四 / 五');
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(document.querySelector('.compare')?.textContent).toContain('多 1 页');
  });

  it('恢复样例按钮清空改注', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = 'n1 | 只剩一条';
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(document.querySelector('.warnings')?.textContent).toContain('n2');

    document.querySelector<HTMLButtonElement>('#reset')!.click();
    expect(pages()).toHaveLength(6);
    expect(document.querySelector('.warnings')).toBeNull();
  });
});

describe('别班讲义摘入 / 撤回（页面）', () => {
  const sourceParagraphs = `## 21 | n1,n8
供稿第一段，引 n1 与 n8。
## 22 | n8
供稿第二段，共引 n8。
## 23 | ghost
供稿第三段，引了缺失注。`;

  const sourceFootnotes = `n1 | 别班讲义对活字本的另一种说法。/ 与本稿注文不同，撞号应另起新号。
n8 | 供稿独有的一条注。`;

  async function prepareImport(): Promise<void> {
    await mount();
    document.querySelector<HTMLTextAreaElement>('#sourceParagraphs')!.value = sourceParagraphs;
    document.querySelector<HTMLTextAreaElement>('#sourceFootnotes')!.value = sourceFootnotes;
    document.querySelector<HTMLButtonElement>('#loadSource')!.click();
  }

  it('勾选两段插到 §3 之前：段号续号、撞号另起号、校样重排且可撤回', async () => {
    await prepareImport();
    const picks = () => [...document.querySelectorAll<HTMLInputElement>('.source-pick')];
    expect(picks()).toHaveLength(3);
    picks()[0].checked = true;
    picks()[0].dispatchEvent(new Event('change'));
    picks()[1].checked = true;
    picks()[1].dispatchEvent(new Event('change'));

    // 预案显示：新段 14、15；n1 与本稿异文撞号 → n8 起新号（n1..n7 已占），n8 新见
    const detail = document.querySelector('.plan-detail')!.textContent ?? '';
    expect(detail).toContain('§14');
    expect(detail).toContain('§15');
    expect(detail).toContain('n1 → n8');
    expect(detail).toContain('n8 → n9');

    const anchor = document.querySelector<HTMLSelectElement>('#importAnchor')!;
    anchor.value = '3';
    anchor.dispatchEvent(new Event('change'));

    const before = pages().length;
    document.querySelector<HTMLButtonElement>('#doImport')!.click();

    // 成功提示 + 摘入段落位在 §3 之前：正文区段号顺序含 1、2、14、15、3
    expect(document.querySelector('.log--ok')?.textContent).toContain('已摘入 2 段');
    const blockNumbers = [
      ...document.querySelectorAll<HTMLElement>('.block-number'),
    ].map((e) => e.textContent);
    expect(blockNumbers.slice(0, 5)).toEqual(['§1', '§2', '§14', '§15', '§3']);
    // 脚注表新增 n8、n9
    const noteStats = document.querySelector('.footnote-stats')?.textContent ?? '';
    expect(noteStats).toContain('n8');
    expect(noteStats).toContain('n9');
    // 校样已重排
    expect(pages().length).toBeGreaterThanOrEqual(before);

    // 撤回：摘入段与新增注删除，恢复 13 段 7 注
    document.querySelector<HTMLButtonElement>('#undoImport')!.click();
    expect(document.querySelector('.log--ok')?.textContent).toContain('已撤回');
    expect(
      [...document.querySelectorAll<HTMLElement>('.block-number')].map((e) => e.textContent),
    ).not.toContain('§14');
    expect(document.querySelector('.footnote-stats')?.textContent ?? '').not.toContain('n9');
  });

  it('供稿缺注时整次退回，本稿不变且按钮提示错误', async () => {
    await prepareImport();
    const beforeBlocks = document.querySelectorAll('.block-number').length;
    const picks = () => [...document.querySelectorAll<HTMLInputElement>('.source-pick')];
    picks()[2].checked = true; // 段 23 引 ghost，供稿没有
    picks()[2].dispatchEvent(new Event('change'));

    expect(document.querySelector('.plan-errors')?.textContent).toContain('缺失');
    expect(document.querySelector<HTMLButtonElement>('#doImport')!.disabled).toBe(true);
    // 强行触发也不会改动
    document.querySelector<HTMLButtonElement>('#doImport')!.click();
    expect(document.querySelectorAll('.block-number').length).toBe(beforeBlocks);
  });

  it('同文共用：供稿 n1 与本稿 n1 逐行同文时不新增脚注', async () => {
    await mount();
    const sameText = `## 21 | n1
供稿引同文 n1 的段。`;
    const sameNote = `n1 | 活字本指十六世纪欧洲所用的金属活字印刷。 / 此处据旧稿页边补注整理。`;
    document.querySelector<HTMLTextAreaElement>('#sourceParagraphs')!.value = sameText;
    document.querySelector<HTMLTextAreaElement>('#sourceFootnotes')!.value = sameNote;
    document.querySelector<HTMLButtonElement>('#loadSource')!.click();
    const box = document.querySelector<HTMLInputElement>('.source-pick')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(document.querySelector('.plan-shared')?.textContent).toContain('同文共用');
    document.querySelector<HTMLButtonElement>('#doImport')!.click();
    // 脚注表仍只有 n1..n7，没有新增
    const stats = document.querySelector('.footnote-stats')?.textContent ?? '';
    expect(stats).not.toContain('n8');
    expect(stats).toContain('n1');
  });

  it('摘入后本稿另一段引用了新脚注，撤回时该注保留并说明', async () => {
    await prepareImport();
    const picks = () => [...document.querySelectorAll<HTMLInputElement>('.source-pick')];
    picks()[0].checked = true;
    picks()[0].dispatchEvent(new Event('change'));
    document.querySelector<HTMLButtonElement>('#doImport')!.click();
    // 摘入带来 n8（撞号自 n1）、n9（自 n8）。让本稿原段 §13 改引 n8
    const body = document.querySelector<HTMLTextAreaElement>('#paragraphs')!;
    expect(body.value).toContain('## 13\n');
    body.value = body.value.replace('## 13\n', '## 13 | n8\n');
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    document.querySelector<HTMLButtonElement>('#undoImport')!.click();
    const log = document.querySelector('.log--ok')?.textContent ?? '';
    expect(log).toContain('n8');
    expect(log).toContain('保留');
    // n8 仍在脚注表，n9 已删；摘入段 §14 已移除
    const stats = document.querySelector('.footnote-stats')?.textContent ?? '';
    expect(stats).toContain('n8');
    expect(stats).not.toContain('n9');
    expect(
      [...document.querySelectorAll<HTMLElement>('.block-number')].map((e) => e.textContent),
    ).not.toContain('§14');
  });

  it('摘入段被改动后撤回被拒，提示原因并保留现稿', async () => {
    await prepareImport();
    const picks = () => [...document.querySelectorAll<HTMLInputElement>('.source-pick')];
    picks()[0].checked = true;
    picks()[0].dispatchEvent(new Event('change'));
    document.querySelector<HTMLButtonElement>('#doImport')!.click();

    const body = document.querySelector<HTMLTextAreaElement>('#paragraphs')!;
    body.value = body.value.replace('供稿第一段，引 n1 与 n8。', '被人工改过的摘入段正文。');
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    document.querySelector<HTMLButtonElement>('#undoImport')!.click();
    const bad = document.querySelector('.log--bad')?.textContent ?? '';
    expect(bad).toContain('正文');
    // 摘入段仍在
    expect(
      [...document.querySelectorAll<HTMLElement>('.block-number')].map((e) => e.textContent),
    ).toContain('§14');
  });
});
