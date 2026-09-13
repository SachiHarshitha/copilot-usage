import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { readXlsx, readPart } from '../export/xlsxPackage';
import { buildExcelReport } from '../export/excelReport';
import { ReportModel, REPORT_SCHEMA_VERSION } from '../export/reportModel';

const TEMPLATE_PATH = path.join(__dirname, '..', '..', 'resources', 'report-template.xlsx');

function loadTemplate(): Uint8Array {
  return new Uint8Array(fs.readFileSync(TEMPLATE_PATH));
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function makeModel(counts: { models: number; repos: number; workspaces: number; daily: number }): ReportModel {
  return {
    meta: {
      schemaVersion: REPORT_SCHEMA_VERSION,
      extensionVersion: '9.9.9',
      generatedAt: new Date(2025, 5, 15, 9, 30, 0),
      dateRangeLabel: 'all',
      shortenWorkspacePaths: true,
      timezone: 'Europe/Berlin (+02:00)',
      rangeStart: counts.daily > 0 ? new Date(2025, 0, 1) : undefined,
      rangeEnd: counts.daily > 0 ? new Date(2025, 0, counts.daily) : undefined,
      sessions: 42,
    },
    models: Array.from({ length: counts.models }, (_, i) => ({
      model: `model-${i} & co`,
      requests: 10 + i,
      promptTokens: 1000 - i,
      outputTokens: 100 - i,
      premiumUnits: 1,
      credits: 5,
    })),
    repos: Array.from({ length: counts.repos }, (_, i) => ({
      repository: `org/repo-${i}`,
      requests: 5 + i,
      promptTokens: 500 - i,
      outputTokens: 50 - i,
      premiumUnits: 1,
      credits: 3,
      topModel: 'gpt-5',
    })),
    workspaces: Array.from({ length: counts.workspaces }, (_, i) => ({
      workspace: `…/code/project-${i}`,
      requests: 7 + i,
      promptTokens: 700 - i,
      outputTokens: 70 - i,
      premiumUnits: 1,
      credits: 4,
      topModel: 'gpt-5',
    })),
    daily: Array.from({ length: counts.daily }, (_, i) => ({
      date: new Date(2025, 0, 1 + i),
      requests: 3,
      promptTokens: 300,
      outputTokens: 30,
      toolRounds: 2,
      premiumUnits: 1,
      credits: 2,
      sessions: 1,
    })),
  };
}

function tableRef(parts: Record<string, Uint8Array>, part: string): string {
  const match = readPart(parts, part).match(/\bref="([A-Z]+\d+:[A-Z]+\d+)"/);
  assert.ok(match, `table ${part} has no ref`);
  return match![1];
}

function lastRowOfRef(ref: string): number {
  return Number(ref.split(':')[1].replace(/[A-Z]+/, ''));
}

function chartParts(parts: Record<string, Uint8Array>): string[] {
  return Object.keys(parts).filter(p => /^xl\/(?:drawings\/)?charts\/chart\d+\.xml$/.test(p));
}

/** The calculation chain is intentionally dropped: it indexes formulas the exporter moves. */
const DROPPED_PARTS = ['xl/calcChain.xml'];

suite('Export: workbook round trip', () => {
  test('the template resource ships with the extension', () => {
    assert.ok(fs.existsSync(TEMPLATE_PATH), `missing template at ${TEMPLATE_PATH}`);
  });

  test('the produced workbook is a readable package with every template part', () => {
    const template = loadTemplate();
    const output = readXlsx(buildExcelReport(template, makeModel({ models: 3, repos: 2, workspaces: 2, daily: 10 })));
    const original = readXlsx(template);

    for (const part of Object.keys(original)) {
      if (DROPPED_PARTS.includes(part)) {
        assert.ok(!output[part], `${part} should have been dropped`);
        continue;
      }
      assert.ok(output[part], `output is missing part ${part}`);
    }
  });

  test('a dropped part leaves no dangling content type or relationship behind', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 2, workspaces: 2, daily: 5 })));

    assert.ok(!decode(parts['[Content_Types].xml']).includes('calcChain'), 'calcChain content type still declared');
    assert.ok(!decode(parts['xl/_rels/workbook.xml.rels']).includes('calcChain'), 'calcChain relationship still declared');
  });

  test('styles, theme and drawings are copied through byte for byte', () => {
    const template = loadTemplate();
    const original = readXlsx(template);
    const output = readXlsx(buildExcelReport(template, makeModel({ models: 3, repos: 2, workspaces: 2, daily: 10 })));

    const untouched = Object.keys(original).filter(part =>
      part === 'xl/styles.xml'
      || part.startsWith('xl/theme/')
      || part.startsWith('xl/drawings/drawing'),
    );
    assert.ok(untouched.length >= 3, 'expected styles, theme and at least one drawing');

    for (const part of untouched) {
      assert.deepStrictEqual(
        Array.from(output[part]),
        Array.from(original[part]),
        `${part} was modified`,
      );
    }
  });

  test('chart definitions only change in their range references', () => {
    const template = loadTemplate();
    const original = readXlsx(template);
    const output = readXlsx(buildExcelReport(template, makeModel({ models: 3, repos: 2, workspaces: 2, daily: 10 })));

    const charts = chartParts(original);
    assert.strictEqual(charts.length, 4, 'expected the template to define four charts');

    const stripRanges = (xml: string) => xml.replace(/\$[A-Z]+\$\d+:\$[A-Z]+\$\d+/g, '<range>');
    for (const chart of charts) {
      assert.strictEqual(
        stripRanges(decode(output[chart])),
        stripRanges(decode(original[chart])),
        `${chart} changed beyond its ranges`,
      );
    }
  });

  test('table ranges follow the row counts, growing and shrinking', () => {
    const template = loadTemplate();

    for (const counts of [
      { models: 2, repos: 1, workspaces: 1, daily: 3 },
      { models: 40, repos: 25, workspaces: 30, daily: 400 },
    ]) {
      const parts = readXlsx(buildExcelReport(template, makeModel(counts)));
      assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table1.xml')), 4 + counts.models);
      assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table2.xml')), 4 + counts.repos);
      assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table3.xml')), 4 + counts.workspaces);
      assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table4.xml')), 4 + counts.daily);
    }
  });

  test('an empty dataset still produces a valid single-row table', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 0, repos: 0, workspaces: 0, daily: 0 })));

    // Excel tables must contain at least one data row.
    assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table1.xml')), 5);
    assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table4.xml')), 5);
  });

  test('share formulas point at the real last data row', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 12, repos: 3, workspaces: 4, daily: 5 })));

    const models = decode(parts['xl/worksheets/sheet2.xml']);
    assert.ok(models.includes('E5/SUM($E$5:$E$16)'), 'first model share formula is wrong');
    assert.ok(models.includes('E16/SUM($E$5:$E$16)'), 'last model share formula is wrong');
    assert.ok(!models.includes('$E$17'), 'a share formula overshoots the data range');
  });

  test('total rows are written below the data with their template formulas intact', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 3, repos: 2, workspaces: 2, daily: 4 })));
    const models = decode(parts['xl/worksheets/sheet2.xml']);

    // 3 data rows → rows 5-7, spacer on 8, total on 9.
    assert.ok(/<(?:x:)?row r="9"[\s\S]*?<(?:x:)?f>/.test(models), 'no total row formula found');
    const totalRequests = 10 + 11 + 12;
    assert.ok(new RegExp(`<(?:x:)?v>${totalRequests}</(?:x:)?v>`).test(models), 'total row is not showing a cached sum');
  });

  test('conditional formatting is extended to the last data row', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 20, repos: 2, workspaces: 2, daily: 4 })));
    const models = decode(parts['xl/worksheets/sheet2.xml']);

    const sqrefs = models.match(/<(?:x:)?conditionalFormatting sqref="[A-Z]+\d+:[A-Z]+(\d+)"/g) ?? [];
    assert.ok(sqrefs.length > 0, 'template no longer has conditional formatting on the Models sheet');
    for (const sqref of sqrefs) {
      assert.ok(sqref.endsWith('24"'), `conditional formatting was not extended: ${sqref}`);
    }
  });

  test('the daily chart includes every day selected in the dashboard', () => {
    const template = loadTemplate();
    const dailyCount = 400;
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 2, workspaces: 2, daily: dailyCount })));

    const lastRow = 4 + dailyCount;
    const chartXml = chartParts(parts).map(p => decode(parts[p])).join('');

    for (const column of ['A', 'C', 'D']) {
      assert.ok(
        new RegExp(`'?DailyData'?!\\$${column}\\$5:\\$${column}\\$${lastRow}`).test(chartXml),
        `daily chart column ${column} does not include the full selected date range`,
      );
    }
    assert.strictEqual(lastRowOfRef(tableRef(parts, 'xl/tables/table4.xml')), lastRow);
  });

  test('metadata records the export provenance', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 2, workspaces: 2, daily: 5 })));
    const metadata = decode(parts['xl/worksheets/sheet6.xml']);

    assert.ok(metadata.includes('9.9.9'), 'extension version missing');
    assert.ok(metadata.includes(REPORT_SCHEMA_VERSION), 'schema version missing');
    assert.ok(metadata.includes('Europe/Berlin (+02:00)'), 'timezone missing');
    assert.ok(metadata.includes('Shortened'), 'path policy missing');
    assert.ok(new RegExp('<(?:x:)?v>42</(?:x:)?v>').test(metadata), 'session count missing');
  });

  test('the dashboard carries no stale cached formula results', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 2, workspaces: 2, daily: 5 })));
    const dashboard = decode(parts['xl/worksheets/sheet1.xml']);

    assert.ok(!/<\/(?:x:)?f><(?:x:)?v>/.test(dashboard), 'a dashboard formula still carries a cached value');
    assert.ok(dashboard.includes('Range: all'), 'the dashboard subtitle was not written');
  });

  test('the workbook asks viewers to recalculate on open', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 2, workspaces: 2, daily: 5 })));
    assert.ok(decode(parts['xl/workbook.xml']).includes('fullCalcOnLoad="1"'));
  });

  test('text values are XML-escaped rather than corrupting the sheet', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 1, repos: 1, workspaces: 1, daily: 1 })));
    const models = decode(parts['xl/worksheets/sheet2.xml']);
    assert.ok(models.includes('model-0 &amp; co'), 'ampersand was not escaped');
    assert.ok(!models.includes('model-0 & co'), 'raw ampersand leaked into the sheet');
  });

  test('writes metered columns into existing Models and DailyData sheets', () => {
    const template = loadTemplate();
    const report = makeModel({ models: 1, repos: 1, workspaces: 1, daily: 1 });
    report.models[0].meteredRounds = 9;
    report.models[0].meteredInputTokens = 1000;
    report.models[0].meteredOutputTokens = 120;
    report.models[0].meteredCachedTokens = 800;
    report.models[0].meteredCredits = 12.5;
    report.models[0].meteredCoveragePct = 100;

    report.daily[0].meteredRounds = 3;
    report.daily[0].meteredInputTokens = 220;
    report.daily[0].meteredOutputTokens = 44;
    report.daily[0].meteredCachedTokens = 100;
    report.daily[0].meteredCredits = 2.5;
    report.daily[0].meteredCoveragePct = 66.7;

    const parts = readXlsx(buildExcelReport(template, report));
    const models = decode(parts['xl/worksheets/sheet2.xml']);
    const daily = decode(parts['xl/worksheets/sheet5.xml']);

    assert.ok(models.includes('Metered Rounds'), 'models metered header missing');
    assert.ok(models.includes('Metered Coverage %'), 'models metered coverage header missing');
    assert.ok(models.includes('r="I5"'), 'models metered rounds column missing');
    assert.ok(models.includes('r="N5"'), 'models metered coverage column missing');

    assert.ok(daily.includes('Metered Rounds'), 'daily metered header missing');
    assert.ok(daily.includes('r="I5"'), 'daily metered rounds column missing');
    assert.ok(daily.includes('r="N5"'), 'daily metered coverage column missing');
  });

  test('writes metered coverage into Repos and Workspaces tables', () => {
    const template = loadTemplate();
    const report = makeModel({ models: 1, repos: 1, workspaces: 1, daily: 1 });
    report.repos[0].meteredCoveragePct = 75;
    report.workspaces[0].meteredCoveragePct = 66.7;

    const parts = readXlsx(buildExcelReport(template, report));
    const repos = decode(parts['xl/worksheets/sheet3.xml']);
    const workspaces = decode(parts['xl/worksheets/sheet4.xml']);
    const reposTable = decode(parts['xl/tables/table2.xml']);
    const workspacesTable = decode(parts['xl/tables/table3.xml']);

    assert.strictEqual(tableRef(parts, 'xl/tables/table2.xml'), 'A4:J5');
    assert.strictEqual(tableRef(parts, 'xl/tables/table3.xml'), 'A4:J5');
    assert.ok(reposTable.includes('count="10"'), 'repos table column count was not extended');
    assert.ok(workspacesTable.includes('count="10"'), 'workspaces table column count was not extended');
    assert.ok(reposTable.includes('name="Metered Coverage %"'), 'repos coverage table column missing');
    assert.ok(workspacesTable.includes('name="Metered Coverage %"'), 'workspaces coverage table column missing');
    assert.ok(repos.includes('Metered Coverage %'), 'repos coverage header missing');
    assert.ok(workspaces.includes('Metered Coverage %'), 'workspaces coverage header missing');
    assert.match(repos, /<(?:x:)?c r="J5"[^>]*><(?:x:)?v>75<\/(?:x:)?v>/);
    assert.match(workspaces, /<(?:x:)?c r="J5"[^>]*><(?:x:)?v>66\.7<\/(?:x:)?v>/);
  });

  test('metered columns stay empty when no metered data was collected', () => {
    const template = loadTemplate();
    const parts = readXlsx(buildExcelReport(template, makeModel({ models: 2, repos: 1, workspaces: 1, daily: 2 })));

    for (const sheet of ['xl/worksheets/sheet2.xml', 'xl/worksheets/sheet5.xml']) {
      const xml = decode(parts[sheet]);
      for (const ref of ['I5', 'J5', 'K5', 'L5', 'M5', 'N5']) {
        const cell = xml.match(new RegExp(`<(?:x:)?c r="${ref}"(?:[^>]*\\/>|[^>]*>[\\s\\S]*?<\\/(?:x:)?c>)`));
        assert.ok(cell, `${sheet} is missing cell ${ref}`);
        assert.ok(cell![0].endsWith('/>'), `${sheet} leaked template sample data into ${ref}: ${cell![0]}`);
      }
    }

    for (const sheet of ['xl/worksheets/sheet3.xml', 'xl/worksheets/sheet4.xml']) {
      const xml = decode(parts[sheet]);
      const cell = xml.match(/<(?:x:)?c r="J5"(?:[^>]*\/>|[^>]*>[\s\S]*?<\/(?:x:)?c>)/);
      assert.ok(cell, `${sheet} is missing coverage cell J5`);
      assert.ok(cell![0].endsWith('/>'), `${sheet} wrote unavailable coverage into J5: ${cell![0]}`);
    }
  });
});
