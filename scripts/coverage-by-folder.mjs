// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Adds coverage reports' per-file figures up by top-level folder, and prints them as one table
// with a column for each report: lines and branches covered, in per cent.
//
//   node scripts/coverage-by-folder.mjs coverage/unit/coverage-summary.json coverage/all/coverage-summary.json
//   node scripts/coverage-by-folder.mjs --markdown <the same>
//   node scripts/coverage-by-folder.mjs --docs     writes the table of every tier from coverage/ into docs/testing.md
//
// `npm run test:coverage` prints the table; `npm run coverage:docs` writes it into the page, so
// that nobody types the figures in by hand.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The reports `npm run test:coverage` writes, by the folder each is in under coverage/, with the name a column gets. */
export const TIER_REPORTS = [
  ['unit', 'Unit'],
  ['integration', 'Integration'],
  ['e2e', 'End to end'],
  ['all', 'All tiers'],
];

/** The folder a source file is counted under. */
export function folderOf(file) {
  const path = file.replaceAll('\\', '/');
  const server = path.match(/apps\/server\/src\/([^/]+)\//);
  if (server) {
    return server[1];
  }
  if (path.includes('apps/server/src/')) {
    return 'server (top level)';
  }
  if (path.includes('apps/web/src/')) {
    return 'web';
  }
  if (path.includes('packages/shared/src/')) {
    return 'shared';
  }
  return 'other';
}

/** Lines and branches covered in each folder, and in total. */
export function coverageByFolder(summaryFile) {
  const summary = JSON.parse(readFileSync(summaryFile, 'utf8'));
  const folders = new Map();
  const add = (name, entry) => {
    const sum = folders.get(name) ?? { lines: { total: 0, covered: 0 }, branches: { total: 0, covered: 0 } };
    for (const kind of ['lines', 'branches']) {
      sum[kind].total += entry[kind].total;
      sum[kind].covered += entry[kind].covered;
    }
    folders.set(name, sum);
  };
  for (const [file, entry] of Object.entries(summary)) {
    if (file !== 'total') {
      add(folderOf(file), entry);
      add('total', entry);
    }
  }
  const percent = ({ total, covered }) => (total === 0 ? 100 : Math.round((covered / total) * 1000) / 10);
  return [...folders.entries()]
    .sort(([a], [b]) => (a === 'total' ? 1 : b === 'total' ? -1 : a.localeCompare(b)))
    .map(([folder, sum]) => ({ folder, lines: percent(sum.lines), branches: percent(sum.branches), lineCount: sum.lines.total }));
}

const figures = (row) => (row ? `${row.lines.toFixed(1)} / ${row.branches.toFixed(1)}` : '–');
const rowsOf = (reports) => reports[0].rows.map((row) => [row.folder, row.lineCount, reports.map((report) => figures(report.rows.find((other) => other.folder === row.folder)))]);

/** One table for the terminal: a row per folder, a column per report, each holding lines / branches in per cent. */
export function formatTable(reports) {
  const head = ['Folder', 'Lines', ...reports.map((report) => report.name)];
  const body = rowsOf(reports).map(([folder, lineCount, cells]) => [folder === 'total' ? 'All folders' : folder, String(lineCount), ...cells]);
  const widths = head.map((title, column) => Math.max(title.length, ...body.map((cells) => cells[column].length)));
  const line = (cells) => `  ${cells.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join('  ')}`;
  return [line(head), ...body.map(line)].join('\n');
}

/** The same as a Markdown table. */
export function formatMarkdown(reports) {
  const head = `| Folder | Lines | ${reports.map((report) => report.name).join(' | ')} |`;
  const rule = `|---|---:|${reports.map(() => '---:|').join('')}`;
  const body = rowsOf(reports).map(([folder, lineCount, cells]) => `| ${folder === 'total' ? '**All folders**' : `\`${folder}\``} | ${lineCount} | ${cells.join(' | ')} |`);
  return [head, rule, ...body].join('\n');
}

/** Every tier's report under `coverage/`, as `npm run test:coverage` leaves them. */
export function tierReports(coverageFolder = 'coverage') {
  return TIER_REPORTS.map(([folder, name]) => ({ name, rows: coverageByFolder(path.join(coverageFolder, folder, 'coverage-summary.json')) }));
}

const START = '<!-- coverage-table:start -->';
const END = '<!-- coverage-table:end -->';

/** The page with its table of figures replaced: what lies between the two marks. */
export function withTable(page, table, measured) {
  const from = page.indexOf(START);
  const to = page.indexOf(END);
  if (from < 0 || to < from) {
    throw new Error(`The page has no place for the table: put ${START} and ${END} on lines of their own where it goes.`);
  }
  const block = [START, `Measured ${measured}. Each cell is lines / branches covered, in per cent; "Lines" is the folder's size. Written by \`npm run coverage:docs\`: do not edit it by hand.`, '', table, END].join('\n');
  return page.slice(0, from) + block + page.slice(to + END.length);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args[0] === '--docs') {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const page = path.join(root, 'docs', 'testing.md');
    let commit = 'at an unknown commit';
    try {
      const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      const changed = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== '';
      commit = `at commit ${head}${changed ? ' with changes not yet committed' : ''}`;
    } catch {
      // Not a git checkout: the date alone is given.
    }
    // The day where the figures were measured, as YYYY-MM-DD.
    const measured = `on ${new Date().toLocaleDateString('en-CA')}, ${commit}`;
    writeFileSync(page, withTable(readFileSync(page, 'utf8'), formatMarkdown(tierReports(path.join(root, 'coverage'))), measured));
    console.log(`Wrote the coverage table into ${path.relative(root, page)}.`);
  } else {
    const markdown = args[0] === '--markdown';
    const files = markdown ? args.slice(1) : args;
    if (files.length === 0) {
      console.error('Give one or more coverage-summary.json files, or --docs.');
      process.exit(2);
    }
    const reports = files.map((file) => ({ name: file.replaceAll('\\', '/').split('/').at(-2) ?? file, rows: coverageByFolder(file) }));
    console.log(markdown ? formatMarkdown(reports) : formatTable(reports));
  }
}
