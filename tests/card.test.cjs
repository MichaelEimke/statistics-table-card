const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
let Card;
const sandbox = {
  console: {info() {}}, Intl, Date, Set, Map, Number,
  HTMLElement: class {},
  customElements: {define(name, value) {Card = value;}},
  window: {},
  document: {addEventListener() {}, removeEventListener() {}},
  navigator: {clipboard: {writeText: async text => {sandbox.exported = text;}}},
  setTimeout() {},
};
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, '../statistics-table-card.js'), 'utf8'), sandbox);
function card(config, locale = {language: 'en', number_format: 'comma_decimal'}) {
  const c = Object.create(Card.prototype);
  c.setConfig(config);
  c._year = 2026;
  c._hass = {locale};
  const elements = new Map();
  c.shadowRoot = {
    innerHTML: '',
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, {classList: {toggle() {}, remove() {}}, addEventListener(event, callback) {this[event] = callback;}});
      return elements.get(id);
    },
  };
  c._data = {};
  return c;
}
const config = {hide_empty: true, entities: [
  {entity: 'sensor.day', id: 'day', name: 'Day', hidden: true},
  {entity: 'sensor.night', id: 'night', name: 'Night', hidden: true},
  {type: 'derived', id: 'grid', formula: 'day + night', name: 'Grid', unit: 'kWh'},
]};
const c = card(config);
c._data = {
  'sensor.day': [{start: '2026-01-15T00:00:00Z', change: 1200.5}],
  'sensor.night': [{start: '2026-01-15T00:00:00Z', change: 30.25}],
};
c._update();
assert.match(c.shadowRoot.innerHTML, /1,230.8/);
assert.doesNotMatch(c.shadowRoot.innerHTML, /<th>Day|<th>Night/);
assert.equal(c._buildTotals(c._buildRows(), c._config.entities, 'values')[2], 1230.75);
c.shadowRoot.getElementById('btn-copy').click();
assert.equal(sandbox.exported, 'Month\tGrid (kWh)\nJan\t1230.8\nTotal\t1230.8');
console.log('PASS hidden source formulas, footer totals, hidden rendering, numeric TSV export');
for (const [format, expected] of [['comma_decimal', '1,234.50'], ['decimal_comma', '1.234,50'], ['space_comma', '1\u202f234,50']]) {
  const c = card({entities: ['sensor.x']}, {language: 'de', number_format: format});
  assert.equal(c._fmt(1234.5, 2), expected);
}
console.log('PASS three explicit HA number formats');
for (const [format, expected] of [['none', '1234.50'], ['quote_decimal', '1’234.50']]) {
  const c = card({entities: ['sensor.x']}, {language: 'de', number_format: format});
  const actual = c._fmt(1234.5, 2);
  assert.equal(actual.replace(/[’']/g, "'"), expected.replace(/[’']/g, "'"));
}
const labels = card({entities: ['sensor.x'], labels: {total: '<Total>', export: 'Export "CSV"'}});
labels._update();
assert.match(labels.shadowRoot.innerHTML, /title="Export &quot;CSV&quot;"/);
assert.match(labels.shadowRoot.innerHTML, /<td>&lt;Total&gt;<\/td>/);
assert.doesNotMatch(labels.shadowRoot.innerHTML, /<Total>/);
console.log('PASS none and Swiss number formats; escaped text and attribute labels');

const point = (month, change, year = 2026) => ({start: new Date(year, month, 15).getTime(), change});
const missingConfig = {
  entities: [
    {entity: 'sensor.total', id: 'total'},
    {entity: 'sensor.appliance', id: 'appliance', hidden: true},
    {type: 'derived', id: 'remaining', formula: 'total - appliance', yoy: true},
  ],
};
function missingCard(config = missingConfig) {
  const c = card(config);
  c._data = {
    'sensor.total': [point(0, 100), point(1, 120), point(3, 0), point(4, 50), point(5, 60), point(6, null), point(7, null), point(0, 80, 2025)],
    'sensor.appliance': [point(1, 20), point(4, null), point(5, 0), point(6, 10), point(7, null)],
  };
  return c;
}
const zeroDefault = missingCard();
const zeroRows = zeroDefault._buildRows();
assert.deepEqual(Array.from(zeroRows, row => row.values[2]), [100, 100, null, 0, 50, 60, -10, null, null, null, null, null]);
assert.equal(zeroRows[0].values[1], undefined, 'zero substitution must not change source readings');
assert.equal(zeroRows[4].values[1], null, 'explicit null source must remain missing');
assert.equal(zeroRows[0].prev[2], 80, 'previous-year formulas use the same policy');
assert.equal(zeroDefault._buildTotals(zeroRows, zeroDefault._config.entities, 'values')[2], 300);

const strict = missingCard({...missingConfig, missing: 'strict'});
const strictRows = strict._buildRows();
assert.deepEqual(Array.from(strictRows, row => row.values[2]), [null, 100, null, null, null, 60, null, null, null, null, null, null]);
assert.equal(strictRows[0].prev[2], null);
assert.equal(strict._buildTotals(strictRows, strict._config.entities, 'values')[2], 300, 'totals still evaluate aggregated source readings');

for (const missing of ['zero', 'strict']) {
  const c = missingCard({...missingConfig, missing});
  c._data = {'sensor.total': [point(0, 100)]};
  const rows = c._buildRows();
  const expected = missing === 'zero' ? 100 : null;
  assert.equal(rows[0].values[2], expected);
  assert.equal(c._buildTotals(rows, c._config.entities, 'values')[2], expected);
  c._data = {};
  const empty = c._buildRows();
  assert.ok(empty.every(row => row.values[2] === null && row.prev[2] === null));
  assert.equal(c._buildTotals(empty, c._config.entities, 'values')[2], null);
}

const formulas = card({missing: 'strict', entities: [
  {entity: 'sensor.total', id: 'total'},
  {entity: 'sensor.appliance', id: 'appliance'},
  {type: 'derived', id: 'strict', formula: 'total - appliance'},
  {type: 'derived', id: 'override', formula: 'total - appliance', missing: 'zero'},
  {type: 'derived', id: 'strict_chain', formula: 'strict + 1', missing: 'zero'},
  {type: 'derived', id: 'chain', formula: 'override + 1'},
  {type: 'derived', id: 'ratio', formula: 'total / appliance', missing: 'zero'},
  {type: 'derived', id: 'ratio_chain', formula: 'ratio + 1', missing: 'zero'},
  {type: 'derived', id: 'minimum', formula: 'min(total, appliance)', missing: 'zero'},
  {type: 'derived', id: 'unary', formula: 'abs(-appliance) + total', missing: 'zero'},
  {type: 'derived', id: 'constant', formula: '42'},
]});
formulas._data = {'sensor.total': [point(0, 100), point(1, 0)]};
const formulaRows = formulas._buildRows();
assert.deepEqual(Array.from(formulaRows[0].values.slice(2)), [null, 100, null, 101, null, null, 0, 100, 42]);
assert.equal(formulaRows[1].values[3], 0, 'a recorded zero is data');
assert.ok(formulaRows[2].values.slice(2).every(value => value === null), 'constants must not populate empty months');
formulas._data = {'sensor.total': [point(0, 100)], 'sensor.appliance': [point(0, NaN)]};
assert.equal(formulas._buildRows()[0].values[3], null, 'invalid numbers must not become zero');
formulas._data = {'sensor.total': [point(0, NaN)]};
assert.ok(formulas._buildRows()[0].values.slice(2).every(value => value === null));

const forwardReference = card({entities: [
  {type: 'derived', id: 'later', formula: 'remaining + 1'},
  ...missingConfig.entities,
]});
forwardReference._data = {'sensor.total': [point(0, 100)]};
assert.equal(forwardReference._buildRows()[0].values[0], 101);

const columnStrict = missingCard({entities: missingConfig.entities.map(entity =>
  entity.type === 'derived' ? {...entity, missing: 'strict'} : entity)});
assert.equal(columnStrict._buildRows()[0].values[2], null);
const hiddenEmpty = missingCard({...missingConfig, hide_empty: true});
hiddenEmpty._data = {};
hiddenEmpty._update();
assert.doesNotMatch(hiddenEmpty.shadowRoot.innerHTML, /<td>Jan<\/td>/);
hiddenEmpty.shadowRoot.getElementById('btn-copy').click();
assert.equal(sandbox.exported, 'Month\tsensor.total\tremaining\nTotal\t\t');

assert.throws(() => card({...missingConfig, missing: 'invalid'}), /missing must be/);
assert.throws(() => card({entities: [{type: 'derived', formula: '1', missing: 'invalid'}]}), /missing must be/);
for (const missing of ['zero', 'strict']) {
  assert.throws(() => card({missing, entities: [
    {type: 'derived', id: 'a', formula: 'b + 1'},
    {type: 'derived', id: 'b', formula: 'a + 1'},
  ]}), /circular dependency/);
}
console.log('PASS missing-as-zero default, strict overrides, empty months, zero readings, formulas, totals, comparisons, exports and validation');

const averageConfig = {hide_empty: true, show_average: true, entities: [
  {entity: 'sensor.a', id: 'a', name: 'A', yoy: 'raw'},
  {entity: 'sensor.b', id: 'b', name: 'B'},
  {entity: 'sensor.none', id: 'none', name: 'None'},
  {type: 'derived', id: 'ratio', name: 'Ratio', formula: 'a / b'},
]};
const averageData = {
  'sensor.a': [point(0, 10), point(1, 20), point(2, 0), point(0, 4, 2025), point(1, 8, 2025)],
  'sensor.b': [point(0, 10), point(1, 5), point(2, null)],
};
const average = card(averageConfig);
average._data = averageData;
average._update();
assert.match(average.shadowRoot.innerHTML, /<td>Average<\/td>\s*<td>10\.0<div class="yoy yoy-up">▲ \+4\.0<\/div><\/td><td>7\.5<\/td><td>—<\/td><td>2\.5<\/td>/);
average.shadowRoot.getElementById('btn-copy').click();
assert.deepEqual(sandbox.exported.split('\n').slice(-2), ['Total\t30.0\t15.0\t\t2.0', 'Average\t10.0\t7.5\t\t2.5']);
const averageLabels = card({...averageConfig, labels: {average: '<Avg>'}});
averageLabels._update();
assert.match(averageLabels.shadowRoot.innerHTML, /<td>&lt;Avg&gt;<\/td>/);
const averageGerman = card({...averageConfig, language: 'de'});
averageGerman._update();
assert.match(averageGerman.shadowRoot.innerHTML, /<td>Durchschnitt<\/td>/);
const noAverage = card({...averageConfig, show_average: undefined});
noAverage._data = averageData;
noAverage._update();
assert.doesNotMatch(noAverage.shadowRoot.innerHTML, /<td>Average<\/td>/);
noAverage.shadowRoot.getElementById('btn-copy').click();
assert.doesNotMatch(sandbox.exported, /Average/);
console.log('PASS optional average row, missing months, derived columns, comparison, labels and export');

// Rolling months and interval rows, with "now" fixed to February 2026
function rollingCard(config, now = 2026 * 12 + 1) {
  const c = card({period: 'months', entities: [{entity: 'sensor.x', name: 'X', decimals: 0, yoy: 'raw'}], ...config});
  c._currentMonthIndex = () => now;
  c._data = {'sensor.x': Array.from({length: 36}, (_, i) => point(i % 12, i + 1, 2023 + Math.floor(i / 12)))
    .concat([point(0, 37), point(1, 38)])};
  return c;
}
function exportLines(c) {
  c._update();
  c.shadowRoot.getElementById('btn-copy').click();
  return sandbox.exported.split('\n').slice(1).map(line => line.replace('\t', '='));
}
const rolling = rollingCard({});
const rollingRows = rolling._buildRows();
assert.equal(rollingRows.length, 12);
assert.equal(rollingRows[0].label, 'Mar 2025');
assert.equal(rollingRows[11].label, 'Feb 2026');
assert.deepEqual([rollingRows[0].values[0], rollingRows[0].prev[0]], [27, 15]);
const longRows = rollingCard({months: 24})._buildRows();
assert.deepEqual([longRows[0].values[0], longRows[12].values[0], longRows[12].prev[0]], [15, 27, 15]);
assert.equal(rollingCard({months: 1, month_format: 'numeric'})._buildRows()[0].label, '2/2026');

assert.deepEqual(exportLines(rollingCard({months: 5, total_interval: 3, average_interval: 2, show_average: true})), [
  'Oct 2025=34', 'Nov 2025=35', 'Average Oct 2025 – Nov 2025=35',
  'Dec 2025=36', 'Total Oct 2025 – Dec 2025=105',
  'Jan 2026=37', 'Average Dec 2025 – Jan 2026=37',
  'Feb 2026=38', 'Total Jan 2026 – Feb 2026=75', 'Average Feb 2026=38',
  'Total=180', 'Average=36',
]);
assert.deepEqual(exportLines(rollingCard({months: 2, show_total: false})), ['Jan 2026=37', 'Feb 2026=38']);
assert.deepEqual(exportLines(rollingCard({months: 2, total_interval: 'quarter'})), ['Jan 2026=37', 'Feb 2026=38', 'Total=75']);
assert.deepEqual(exportLines(rollingCard({months: 2, total_interval: 'quarter', show_total: false})),
  ['Jan 2026=37', 'Feb 2026=38', 'Total Jan 2026 – Feb 2026=75']);
// The current month can be left out; rolling periods keep their length
assert.deepEqual(exportLines(rollingCard({months: 2, include_current_month: false, show_average: true})),
  ['Dec 2025=36', 'Jan 2026=37', 'Total=73', 'Average=37']);
assert.deepEqual(exportLines(rollingCard({period: 'year', hide_empty: true, include_current_month: false, total_interval: 'quarter'})),
  ['Jan=37', 'Total Jan – Mar=37', 'Total=37']);
const noCurrent = rollingCard({period: 'year', hide_empty: true, include_current_month: false});
noCurrent._update();
assert.match(noCurrent.shadowRoot.innerHTML, /<td>Total<\/td>\s*<td>37<div class="yoy yoy-up">▲ \+12</, 'previous-year total covers the same months');
// In January the current year has no completed month yet
assert.deepEqual(exportLines(rollingCard({period: 'year', hide_empty: true, include_current_month: false,
  entities: ['sensor.y']}, 2026 * 12)), ['Total=']);
// Past years are unaffected
const pastYear = rollingCard({period: 'year', include_current_month: false});
pastYear._year = 2025;
assert.equal(exportLines(pastYear).length, 13);

// Named intervals follow the calendar year, numbers count from the first month of the period
const summaryLines = config => exportLines(rollingCard({show_total: false, ...config})).filter(line => /^(Total|Average)/.test(line));
assert.deepEqual(summaryLines({months: 8, total_interval: 'quarter'}), [
  'Total Jul 2025 – Sep 2025=96', 'Total Oct 2025 – Dec 2025=105', 'Total Jan 2026 – Feb 2026=75']);
assert.deepEqual(summaryLines({months: 7, total_interval: 'quarter', average_interval: 'half_year'}), [
  'Total Aug 2025 – Sep 2025=65', 'Total Oct 2025 – Dec 2025=105', 'Average Aug 2025 – Dec 2025=34',
  'Total Jan 2026 – Feb 2026=75', 'Average Jan 2026 – Feb 2026=38']);
assert.deepEqual(summaryLines({months: 7, total_interval: 3}), [
  'Total Aug 2025 – Oct 2025=99', 'Total Nov 2025 – Jan 2026=108', 'Total Feb 2026=38']);
assert.deepEqual(summaryLines({months: 12, show_total: true, total_interval: 'year'}), [
  'Total Mar 2025 – Dec 2025=315', 'Total Jan 2026 – Feb 2026=75', 'Total=390']);
assert.deepEqual(summaryLines({months: 12, show_total: true, total_interval: 12}), ['Total=390']);
assert.deepEqual(exportLines(rollingCard({period: 'year', hide_empty: true, total_interval: 'half_year'})),
  ['Jan=37', 'Feb=38', 'Total Jan – Jun=75', 'Total=75']);

(async () => {
  const c = rollingCard({months: 6});
  const requests = [];
  const data = c._data;
  c._hass.callWS = async request => { requests.push(request); return data; };
  await c._fetchAndRender();
  assert.equal(requests[0].start_time, new Date(2024, 8, 1).toISOString(), 'includes the previous year for yoy');
  assert.equal(requests[0].end_time, new Date(2026, 2, 1).toISOString());
  assert.equal(c._canGoForward(), false);
  c._navigate(-1);
  assert.equal(c._buildRows()[5].label, 'Aug 2025');
  assert.equal(c._canGoForward(), true);
  c._navigate(1);
  assert.equal(c._buildRows()[5].label, 'Feb 2026');
  for (const bad of [{period: 'week'}, {months: 0}, {months: 1.5}, {total_interval: 'weekly'}, {average_interval: -3}, {total_interval: true}]) {
    assert.throws(() => rollingCard(bad), /statistics-table-card: /);
  }
  console.log('PASS rolling months, interval totals/averages, navigation, option validation');
})().catch(error => { console.error(error); process.exit(1); });
