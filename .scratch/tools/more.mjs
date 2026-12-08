import path from 'node:path';
export default async function (w, shot) {
  await w.getByRole('button', { name: 'Close page' }).click().catch(() => {});
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  await w.waitForTimeout(1500);
  await shot('8-review-sheet');
  await w.getByRole('dialog', { name: 'Review' }).getByRole('button', { name: 'Close' }).click();
  await w.getByRole('region', { name: 'Viewer' }).getByRole('button', { name: 'A numbered rule' }).click();
  await shot('9-review-findings');
  await w.getByRole('button', { name: 'Export' }).click();
  await shot('10-export-menu');
  await w.getByRole('menuitem', { name: 'Markdown' }).click();
  await shot('11-exported');
  await w.getByLabel('Other version').setInputFiles(path.join(process.cwd(), 'fixtures/booklet-v2.pdf'));
  await w.waitForTimeout(2500);
  await shot('12-compare');
  await w.getByRole('dialog', { name: 'Compare' }).getByRole('button', { name: 'Close' }).click();
  await w.getByRole('searchbox', { name: 'Search' }).fill('listing');
  await shot('13-search');
  await w.getByRole('searchbox', { name: 'Search' }).fill('');
  await w.evaluate(() => { localStorage.setItem('theme', 'light'); });
  await w.getByRole('button', { name: 'Settings' }).click();
  await w.getByLabel('Theme').selectOption('light');
  await shot('14-settings-light');
  await w.keyboard.press('Escape');
  await shot('15-study-light');
}
