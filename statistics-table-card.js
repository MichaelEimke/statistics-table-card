const VERSION = '0.4.0';

console.info(
  `%c STATISTICS-TABLE-CARD %c v${VERSION} `,
  'color: white; background: #1976d2; font-weight: bold; padding: 2px 4px;',
  'color: #1976d2; background: white; font-weight: bold; padding: 2px 4px;'
);

const SUPPORTED_FUNCTIONS = ['abs', 'min', 'max'];
const MONTH_FORMATS = ['short', 'long', 'numeric', '2-digit'];
const PERIODS = ['year', 'months'];
// Named intervals follow the calendar year; plain numbers count from the first displayed month
const CALENDAR_INTERVALS = { quarter: 3, half_year: 6, year: 12 };

const TRANSLATIONS = {
  en: { month: 'Month', total: 'Total', average: 'Average', loading: 'Loading…', fetch_error: 'Failed to fetch statistics', export: 'Export', copy_tsv: 'Copy as TSV', copied: 'Copied!', download_csv: 'Download CSV' },
  de: { month: 'Monat', total: 'Summe', average: 'Durchschnitt', loading: 'Lädt…', fetch_error: 'Statistiken konnten nicht geladen werden', export: 'Exportieren', copy_tsv: 'Als TSV kopieren', copied: 'Kopiert!', download_csv: 'CSV herunterladen' },
  fr: { month: 'Mois', total: 'Total', average: 'Moyenne', loading: 'Chargement…', fetch_error: 'Impossible de charger les statistiques', export: 'Exporter', copy_tsv: 'Copier en TSV', copied: 'Copié !', download_csv: 'Télécharger CSV' },
  it: { month: 'Mese', total: 'Totale', average: 'Media', loading: 'Caricamento…', fetch_error: 'Impossibile caricare le statistiche', export: 'Esporta', copy_tsv: 'Copia come TSV', copied: 'Copiato!', download_csv: 'Scarica CSV' },
  es: { month: 'Mes', total: 'Total', average: 'Promedio', loading: 'Cargando…', fetch_error: 'No se pudieron cargar las estadísticas', export: 'Exportar', copy_tsv: 'Copiar como TSV', copied: '¡Copiado!', download_csv: 'Descargar CSV' },
  nl: { month: 'Maand', total: 'Totaal', average: 'Gemiddelde', loading: 'Laden…', fetch_error: 'Statistieken konden niet worden geladen', export: 'Exporteren', copy_tsv: 'Kopiëren als TSV', copied: 'Gekopieerd!', download_csv: 'CSV downloaden' },
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function parseMonthCount(value, option) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`statistics-table-card: ${option} must be a positive whole number`);
  }
  return count;
}

function parseInterval(value, option) {
  if (value === undefined || value === null || value === false) return null;
  if (Object.hasOwn(CALENDAR_INTERVALS, value)) return { months: CALENDAR_INTERVALS[value], calendar: true };
  const count = Number(value);
  if (value === true || !Number.isInteger(count) || count < 1) {
    throw new Error(`statistics-table-card: ${option} must be a number of months or one of ${Object.keys(CALENDAR_INTERVALS).join(', ')}`);
  }
  return { months: count, calendar: false };
}

// Months are counted continuously (year * 12 + month) so periods can span several years
function monthStart(index) {
  return new Date(Math.floor(index / 12), index % 12, 1);
}

class StatisticsTableCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._year = new Date().getFullYear();
    this._monthOffset = 0; // months between the end of the displayed period and now (period: months)
    this._hass = null;
    this._config = null;
    this._loading = false;
    this._error = null;
    this._data = null;
  }

  disconnectedCallback() {
    if (this._closeExportMenu) {
      document.removeEventListener('click', this._closeExportMenu);
      this._closeExportMenu = null;
    }
  }

  set hass(hass) {
    const firstSet = !this._hass;
    this._hass = hass;
    if (firstSet && this._config) {
      this._fetchAndRender();
    }
  }

  setConfig(config) {
    if (!config.entities || !Array.isArray(config.entities) || config.entities.length === 0) {
      throw new Error('statistics-table-card: entities array is required');
    }
    const missing = config.missing ?? 'zero';
    if (!['zero', 'strict'].includes(missing)) {
      throw new Error('statistics-table-card: missing must be "zero" or "strict"');
    }
    const normalizedEntities = config.entities.map((entry, index) => this._normalizeEntity(entry, index, missing));
    normalizedEntities.forEach((entity) => {
      if (entity.type !== 'derived') return;
      entity.formulaAst = this._parseFormula(entity.formula);
      this._bindFormulaReferences(entity.formulaAst, normalizedEntities);
    });
    this._validateDerivedGraph(normalizedEntities);
    if (config.month_format !== undefined && !MONTH_FORMATS.includes(config.month_format)) {
      throw new Error(`statistics-table-card: month_format must be one of ${MONTH_FORMATS.join(', ')}`);
    }
    const period = config.period ?? 'year';
    if (!PERIODS.includes(period)) {
      throw new Error(`statistics-table-card: period must be one of ${PERIODS.join(', ')}`);
    }
    this._monthOffset = 0;
    this._config = {
      title: config.title || 'Monthly Statistics',
      hide_empty: config.hide_empty ?? false,
      period,
      months: parseMonthCount(config.months ?? 12, 'months'),
      include_current_month: config.include_current_month ?? true,
      show_total: config.show_total ?? true,
      show_average: config.show_average ?? false,
      total_interval: parseInterval(config.total_interval, 'total_interval'),
      average_interval: parseInterval(config.average_interval, 'average_interval'),
      language: config.language || null,
      month_format: config.month_format || 'short',
      labels: config.labels || {},
      entities: normalizedEntities,
    };
    if (config.year !== undefined) {
      const parsedYear = Number.parseInt(config.year, 10);
      if (!Number.isNaN(parsedYear)) {
        this._year = parsedYear;
      }
    }
    if (this._hass) {
      this._fetchAndRender();
    }
  }

  _normalizeEntity(entry, index, missing) {
    if (typeof entry === 'string') entry = { entity: entry };

    const isDerived = entry.type === 'derived' || !!entry.formula;
    const entity = {
      unit: '',
      decimals: 1,
      yoy: false,
      mom: false,
      invert_delta: false,
      hidden: false,
      ...entry,
    };

    if (entity.yoy === true) entity.yoy = 'percent';
    if (entity.mom === true) entity.mom = 'percent';

    if (isDerived) {
      if (!entity.formula || typeof entity.formula !== 'string') {
        throw new Error('statistics-table-card: derived columns require a formula string');
      }
      const missingMode = entity.missing ?? missing;
      if (!['zero', 'strict'].includes(missingMode)) {
        throw new Error('statistics-table-card: missing must be "zero" or "strict"');
      }
      return {
        ...entity,
        type: 'derived',
        missing: missingMode,
        id: entity.id || `derived_${index}`,
        name: entity.name || entity.id || `Derived ${index + 1}`,
      };
    }

    if (!entity.entity) {
      throw new Error('statistics-table-card: entity is required for non-derived columns');
    }

    return {
      ...entity,
      type: 'entity',
      id: entity.id || entity.entity,
      name: entity.name || entity.entity,
    };
  }

  _currentMonthIndex() {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }

  // First month and number of months currently displayed
  _period() {
    if (this._config.period === 'year') return { first: this._year * 12, count: 12 };
    const { months: count, include_current_month } = this._config;
    const last = this._currentMonthIndex() - (include_current_month ? 0 : 1) - this._monthOffset;
    return { first: last - count + 1, count };
  }

  _canGoForward() {
    return this._config.period === 'year'
      ? this._year < new Date().getFullYear()
      : this._monthOffset > 0;
  }

  _navigate(direction) {
    if (this._config.period === 'year') {
      this._year += direction;
    } else {
      this._monthOffset = Math.max(0, this._monthOffset - direction * this._config.months);
    }
    this._fetchAndRender();
  }

  async _fetchAndRender() {
    if (!this._hass || !this._config) return;

    this._loading = true;
    this._error = null;
    this._update();

    try {
      const needsYoy = this._config.entities.some(e => e.yoy);
      const { first, count } = this._period();
      const startTime = monthStart(needsYoy ? first - 12 : first).toISOString();
      const endTime = monthStart(first + count).toISOString();
      const statIds = this._config.entities
        .filter(e => e.type === 'entity')
        .map(e => e.entity);

      this._data = await this._hass.callWS({
        type: 'recorder/statistics_during_period',
        start_time: startTime,
        end_time: endTime,
        period: 'month',
        statistic_ids: statIds,
        types: ['change'],
      });
    } catch (err) {
      this._error = err.message || this._t('fetch_error');
    }

    this._loading = false;
    this._update();
  }

  _resolveSourceIndex(ref, entities) {
    const sourceIndex = entities.findIndex(entity => entity.id === ref || entity.entity === ref);
    if (sourceIndex === -1) {
      throw new Error(`statistics-table-card: unknown source "${ref}"`);
    }
    return sourceIndex;
  }

  _tokenizeFormula(formula) {
    const tokens = [];
    let index = 0;

    while (index < formula.length) {
      const char = formula[index];

      if (/\s/.test(char)) {
        index++;
        continue;
      }

      if ('+-*/(),'.includes(char)) {
        tokens.push({ type: char, value: char });
        index++;
        continue;
      }

      if (/\d/.test(char) || (char === '.' && /\d/.test(formula[index + 1] || ''))) {
        let end = index + 1;
        while (end < formula.length && /[\d.]/.test(formula[end])) end++;
        const value = Number(formula.slice(index, end));
        if (Number.isNaN(value)) {
          throw new Error(`statistics-table-card: invalid number in formula "${formula}"`);
        }
        tokens.push({ type: 'number', value });
        index = end;
        continue;
      }

      if (/[A-Za-z_]/.test(char)) {
        let end = index + 1;
        while (end < formula.length && /[A-Za-z0-9_.:-]/.test(formula[end])) end++;
        tokens.push({ type: 'identifier', value: formula.slice(index, end) });
        index = end;
        continue;
      }

      throw new Error(`statistics-table-card: invalid token "${char}" in formula "${formula}"`);
    }

    return tokens;
  }

  _parseFormula(formula) {
    const tokens = this._tokenizeFormula(formula);
    let position = 0;

    const peek = () => tokens[position];
    const consume = (type) => {
      const token = tokens[position];
      if (!token || token.type !== type) {
        throw new Error(`statistics-table-card: expected "${type}" in formula "${formula}"`);
      }
      position++;
      return token;
    };

    const parsePrimary = () => {
      const token = peek();
      if (!token) {
        throw new Error(`statistics-table-card: unexpected end of formula "${formula}"`);
      }

      if (token.type === 'number') {
        position++;
        return { type: 'number', value: token.value };
      }

      if (token.type === 'identifier') {
        position++;
        if (peek() && peek().type === '(') {
          const functionName = token.value;
          if (!SUPPORTED_FUNCTIONS.includes(functionName)) {
            throw new Error(`statistics-table-card: unsupported function "${functionName}"`);
          }
          consume('(');
          const args = [];
          if (peek() && peek().type !== ')') {
            while (true) {
              args.push(parseExpression());
              if (!peek() || peek().type !== ',') break;
              consume(',');
            }
          }
          consume(')');
          return { type: 'function', name: functionName, args };
        }
        return { type: 'ref', ref: token.value };
      }

      if (token.type === '(') {
        consume('(');
        const expression = parseExpression();
        consume(')');
        return expression;
      }

      if (token.type === '+' || token.type === '-') {
        position++;
        return { type: 'unary', op: token.type, arg: parsePrimary() };
      }

      throw new Error(`statistics-table-card: unexpected token "${token.value}" in formula "${formula}"`);
    };

    const parseMultiplicative = () => {
      let node = parsePrimary();
      while (peek() && (peek().type === '*' || peek().type === '/')) {
        const op = consume(peek().type).type;
        node = { type: 'binary', op, left: node, right: parsePrimary() };
      }
      return node;
    };

    const parseExpression = () => {
      let node = parseMultiplicative();
      while (peek() && (peek().type === '+' || peek().type === '-')) {
        const op = consume(peek().type).type;
        node = { type: 'binary', op, left: node, right: parseMultiplicative() };
      }
      return node;
    };

    const ast = parseExpression();
    if (position !== tokens.length) {
      throw new Error(`statistics-table-card: unexpected token "${tokens[position].value}" in formula "${formula}"`);
    }
    return ast;
  }

  _bindFormulaReferences(node, entities) {
    if (node.type === 'ref') {
      node.index = this._resolveSourceIndex(node.ref, entities);
      return;
    }

    if (node.type === 'binary') {
      this._bindFormulaReferences(node.left, entities);
      this._bindFormulaReferences(node.right, entities);
      return;
    }

    if (node.type === 'unary') {
      this._bindFormulaReferences(node.arg, entities);
      return;
    }

    if (node.type === 'function') {
      node.args.forEach((arg) => this._bindFormulaReferences(arg, entities));
    }
  }

  _evalFormulaNode(node, entities, values, visiting, missing) {
    if (node.type === 'number') return node.value;

    if (node.type === 'ref') {
      const value = this._resolveEntityValue(entities, node.index, values, visiting);
      if (missing === 'zero' && entities[node.index].type === 'entity' && value == null) {
        return 0;
      }
      return value;
    }

    if (node.type === 'unary') {
      const value = this._evalFormulaNode(node.arg, entities, values, visiting, missing);
      if (value === null || value === undefined || isNaN(value)) return null;
      return node.op === '-' ? -value : value;
    }

    if (node.type === 'binary') {
      const left = this._evalFormulaNode(node.left, entities, values, visiting, missing);
      const right = this._evalFormulaNode(node.right, entities, values, visiting, missing);
      if (left === null || left === undefined || isNaN(left) || right === null || right === undefined || isNaN(right)) {
        return null;
      }
      if (node.op === '+') return left + right;
      if (node.op === '-') return left - right;
      if (node.op === '*') return left * right;
      if (node.op === '/') return right === 0 ? null : left / right;
    }

    if (node.type === 'function') {
      const args = node.args.map((arg) => this._evalFormulaNode(arg, entities, values, visiting, missing));
      if (args.some((value) => value === null || value === undefined || isNaN(value))) return null;
      if (node.name === 'abs') return args.length === 1 ? Math.abs(args[0]) : null;
      if (node.name === 'min') return args.length > 0 ? Math.min(...args) : null;
      if (node.name === 'max') return args.length > 0 ? Math.max(...args) : null;
    }

    return null;
  }

  _resolveEntityValue(entities, entityIndex, values, visiting = new Set()) {
    const currentValue = values[entityIndex];
    if (currentValue !== undefined) return currentValue;

    const entity = entities[entityIndex];
    if (entity.type !== 'derived') return currentValue;

    if (visiting.has(entityIndex)) {
      throw new Error(`statistics-table-card: circular dependency involving "${entity.id}"`);
    }

    visiting.add(entityIndex);
    const computed = this._evalFormulaNode(entity.formulaAst, entities, values, visiting, entity.missing);
    values[entityIndex] = computed;
    visiting.delete(entityIndex);
    return computed;
  }

  _validateDerivedGraph(entities) {
    entities.forEach((entity, index) => {
      if (entity.type !== 'derived') return;
      this._resolveEntityValue(entities, index, new Array(entities.length));
    });
  }

  _evaluateDerivedValues(entities, values) {
    const hasData = entities.some((entity, index) =>
      entity.type === 'entity' && Number.isFinite(values[index]));
    entities.forEach((entity, index) => {
      if (entity.type !== 'derived') return;
      values[index] = hasData ? this._resolveEntityValue(entities, index, values) : null;
    });
  }

  _language() {
    return this._config?.language
      || this._hass?.locale?.language
      || this._hass?.language
      || 'en';
  }

  _t(key) {
    const override = this._config?.labels[key];
    if (override !== undefined && override !== null) return String(override);
    const lang = this._language().toLowerCase();
    const table = TRANSLATIONS[lang] || TRANSLATIONS[lang.split('-')[0]] || TRANSLATIONS.en;
    return table[key] ?? TRANSLATIONS.en[key];
  }

  _numberLocale() {
    if (this._config?.language) return { locale: this._config.language, grouping: true };
    const format = this._hass?.locale?.number_format;
    // Mirrors the "Number format" choice in the HA user profile
    if (format === 'comma_decimal') return { locale: 'en-US', grouping: true };
    if (format === 'decimal_comma') return { locale: 'de', grouping: true };
    if (format === 'space_comma') return { locale: 'fr', grouping: true };
    if (format === 'quote_decimal') return { locale: 'de-CH', grouping: true };
    if (format === 'none') return { locale: 'en-US', grouping: false };
    if (format === 'system') return { locale: undefined, grouping: true };
    return { locale: this._language(), grouping: true };
  }

  _formatNumber(value, decimals) {
    const { locale, grouping } = this._numberLocale();
    const key = `${locale}|${grouping}|${decimals}`;
    this._numberFormatters = this._numberFormatters || {};
    if (!this._numberFormatters[key]) {
      const options = { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping };
      try {
        this._numberFormatters[key] = new Intl.NumberFormat(locale, options);
      } catch (_) {
        this._numberFormatters[key] = new Intl.NumberFormat('en', options);
      }
    }
    return this._numberFormatters[key].format(value);
  }

  _monthLabels() {
    const custom = this._config.labels.months;
    if (Array.isArray(custom) && custom.length === 12) return custom.map(String);

    const format = this._config.month_format;
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat(this._language(), { month: format });
    } catch (_) {
      formatter = new Intl.DateTimeFormat('en', { month: format });
    }
    return Array.from({ length: 12 }, (_, m) => {
      const label = formatter.format(new Date(2000, m, 1));
      // Some locales abbreviate with a trailing dot (e.g. de "Jan."), which looks noisy in a table
      return format === 'short' ? label.replace(/\.$/, '') : label;
    });
  }

  _monthYearLabel(index) {
    const month = this._monthLabels()[index % 12];
    const year = Math.floor(index / 12);
    // "2 2026" would be hard to read, so numeric months become "2/2026"
    return `${month}${/^\d+$/.test(month) ? '/' : ' '}${year}`;
  }

  _rangeLabel(first, last) {
    const label = index => (this._config.period === 'year'
      ? this._monthLabels()[index % 12]
      : this._monthYearLabel(index));
    return first === last ? label(first) : `${label(first)} – ${label(last)}`;
  }

  _buildRows() {
    const { entities } = this._config;
    const needsYoy = entities.some(e => e.yoy);
    const { first, count } = this._period();

    const rows = Array.from({ length: count }, (_, position) => ({
      position,
      month: first + position,
      label: this._rangeLabel(first + position, first + position),
      values: new Array(entities.length).fill(undefined),
      prev: needsYoy ? new Array(entities.length).fill(undefined) : null,
    }));

    entities.forEach((e, colIdx) => {
      if (e.type !== 'entity') return;
      const points = this._data[e.entity] || [];
      points.forEach(point => {
        const date = new Date(point.start);
        const position = date.getFullYear() * 12 + date.getMonth() - first;
        const value = point.change ?? null;
        // In periods longer than a year, a month can be both displayed and the previous year of a later month
        if (rows[position]) rows[position].values[colIdx] = value;
        if (needsYoy && rows[position + 12]) rows[position + 12].prev[colIdx] = value;
      });
    });

    rows.forEach((row) => {
      this._evaluateDerivedValues(entities, row.values);
      if (row.prev) this._evaluateDerivedValues(entities, row.prev);
    });

    return rows;
  }

  _deltaHtml(current, prev, entity, mode) {
    if (!mode || current === null || isNaN(current) || prev === null || isNaN(prev)) return '';
    const delta = current - prev;
    const sign = delta >= 0 ? '+' : '';
    const arrow = delta > 0 ? '▲' : delta < 0 ? '▼' : '▸';
    const positive = entity.invert_delta ? delta < 0 : delta > 0;
    const negative = entity.invert_delta ? delta > 0 : delta < 0;
    const cls = positive ? 'yoy-up' : negative ? 'yoy-dn' : 'yoy-flat';
    const rawDelta = `${sign}${this._formatNumber(delta, entity.decimals)}`;
    const pctDelta = prev === 0 ? null : `${sign}${this._formatNumber(delta / Math.abs(prev) * 100, 1)}%`;

    let text = `${arrow} ${rawDelta}`;
    if (mode === 'both') {
      if (pctDelta !== null) text = `${text} (${pctDelta})`;
    } else if (mode !== 'raw') {
      if (pctDelta === null) return `<div class="yoy yoy-flat">▸ n/a</div>`;
      text = `${arrow} ${pctDelta}`;
    }
    return `<div class="yoy ${cls}">${text}</div>`;
  }

  _yoyHtml(current, prev, entity) {
    return this._deltaHtml(current, prev, entity, entity.yoy);
  }

  _fmt(value, decimals) {
    if (value === null || value === undefined || isNaN(value)) return '—';
    return this._formatNumber(value, decimals);
  }

  _buildTotals(rows, entities, key) {
    const totals = new Array(entities.length);

    entities.forEach((entity, index) => {
      if (entity.type === 'entity') {
        const hasValue = rows.some((row) => row[key][index] !== null && !isNaN(row[key][index]));
        totals[index] = hasValue
          ? rows.reduce((sum, row) => sum + (row[key][index] ?? 0), 0)
          : null;
      }
    });

    this._evaluateDerivedValues(entities, totals);

    return totals;
  }

  // Mean of the monthly values in each column; months without a value are not counted
  _buildAverages(rows, entities, key) {
    return entities.map((_, index) => {
      const values = rows.map(row => row[key][index]).filter(Number.isFinite);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    });
  }

  _summaryRow(type, rows, label) {
    const { entities } = this._config;
    const build = key => (type === 'total'
      ? this._buildTotals(rows, entities, key)
      : this._buildAverages(rows, entities, key));
    return { summary: true, label, values: build('values'), prev: rows[0]?.prev ? build('prev') : null };
  }

  // Month rows with the interval totals/averages inserted after the last month of each interval.
  // Only displayed months are included, so the first and last interval can be shorter.
  _insertIntervalRows(rows) {
    const { first, count } = this._period();
    const { show_total, show_average, total_interval, average_interval } = this._config;
    // Number of the interval a month belongs to; month numbers are multiples of 12 in January,
    // which aligns calendar intervals with the calendar year
    const intervalOf = ({ months, calendar }, position) => Math.floor((calendar ? first + position : position) / months);
    const summaries = [
      { type: 'total', interval: total_interval, atEnd: show_total },
      { type: 'average', interval: average_interval, atEnd: show_average },
      // An interval covering the whole period would only repeat the row at the end
    ].filter(({ interval, atEnd }) => interval
      && !(atEnd && intervalOf(interval, 0) === intervalOf(interval, count - 1)));

    const result = [];
    for (let position = 0; position < count; position++) {
      const row = rows.find(r => r.position === position);
      if (row) result.push(row);
      summaries.forEach(({ type, interval }) => {
        const current = intervalOf(interval, position);
        if (position !== count - 1 && intervalOf(interval, position + 1) === current) return;
        let start = position;
        while (start > 0 && intervalOf(interval, start - 1) === current) start--;
        const intervalRows = rows.filter(r => r.position >= start && r.position <= position);
        if (!intervalRows.length) return; // all months hidden
        result.push(this._summaryRow(type, intervalRows, `${this._t(type)} ${this._rangeLabel(first + start, first + position)}`));
      });
    }
    return result;
  }

  _update() {
    const root = this.shadowRoot;

    if (this._loading) {
      root.innerHTML = `
        <style>
          :host { display: block; }
          .loading {
            padding: 40px 16px;
            text-align: center;
            color: var(--secondary-text-color);
            font-size: 13px;
            letter-spacing: 0.3px;
            opacity: 0.7;
          }
        </style>
        <ha-card><div class="loading">${escapeHtml(this._t('loading'))}</div></ha-card>
      `;
      return;
    }

    if (this._error) {
      root.innerHTML = `
        <style>
          :host { display: block; }
          .error {
            padding: 16px;
            color: var(--error-color);
            font-size: 13px;
            display: flex;
            align-items: center;
            gap: 8px;
          }
        </style>
        <ha-card><div class="error">&#9888; ${escapeHtml(this._error)}</div></ha-card>
      `;
      return;
    }

    const { entities, title, hide_empty, show_total, show_average, period, include_current_month } = this._config;
    const currentMonth = this._currentMonthIndex();
    const allRows = this._buildRows();
    const rows = allRows.filter(row =>
      (include_current_month || row.month !== currentMonth)
      && (!hide_empty || row.values.some(v => v !== null && !isNaN(v))));
    const bodyRows = this._insertIntervalRows(rows);
    const footerRows = [];
    if (show_total) footerRows.push(this._summaryRow('total', rows, this._t('total')));
    if (show_average) footerRows.push(this._summaryRow('average', rows, this._t('average')));

    const { first, count } = this._period();
    const isYear = period === 'year';
    const periodLabel = isYear ? String(this._year) : this._rangeLabel(first, first + count - 1);

    // Hidden columns stay in values/totals so formulas can use them; they are only skipped when rendering/exporting
    const visibleCols = entities.map((_, i) => i).filter(i => !entities[i].hidden);

    root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { overflow: hidden; }

        .card-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 14px 16px 10px;
          font-size: 15px;
          font-weight: 600;
          color: var(--primary-text-color);
          letter-spacing: 0.2px;
        }

        .year-nav {
          display: flex;
          align-items: center;
          gap: 0;
          background: var(--secondary-background-color, rgba(255,255,255,0.06));
          border-radius: 20px;
          padding: 2px;
        }
        .year-nav button {
          background: none;
          border: none;
          cursor: pointer;
          color: var(--primary-text-color);
          width: 28px;
          height: 28px;
          border-radius: 50%;
          font-size: 18px;
          line-height: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          opacity: 0.55;
          transition: opacity 0.15s, background 0.15s;
        }
        .year-nav button:hover:not([disabled]) {
          opacity: 1;
          background: var(--divider-color, rgba(255,255,255,0.12));
        }
        .year-nav button[disabled] { opacity: 0.2; cursor: default; }
        .year-label {
          min-width: 44px;
          white-space: nowrap;
          text-align: center;
          font-weight: 700;
          font-size: 14px;
          color: var(--primary-text-color);
          letter-spacing: 0.5px;
        }

        .table-wrap {
          position: relative;
        }
        .table-scroll {
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
        }
        .table-scroll::-webkit-scrollbar { height: 4px; }
        .table-scroll::-webkit-scrollbar-track { background: transparent; }
        .table-scroll::-webkit-scrollbar-thumb {
          background: var(--divider-color, rgba(255,255,255,0.15));
          border-radius: 2px;
        }

        table {
          --table-surface: var(--ha-card-background, var(--card-background-color, #fff));
          --table-stripe: color-mix(in srgb, var(--primary-text-color, #212121) 3%, var(--table-surface));
          --table-hover: color-mix(in srgb, var(--primary-text-color, #212121) 6%, var(--table-surface));
          --table-current: color-mix(in srgb, var(--primary-color, #1976d2) 8%, var(--table-surface));
          --table-current-hover: color-mix(in srgb, var(--primary-color, #1976d2) 12%, var(--table-surface));
          border-collapse: separate;
          border-spacing: 0;
          font-size: 13px;
          width: max-content;
          min-width: 100%;
        }
        th {
          background: var(--table-surface);
          border-bottom: 1px solid var(--divider-color);
          padding: 6px 12px 8px;
          text-align: right;
          color: var(--secondary-text-color);
          font-size: 10.5px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.7px;
          white-space: nowrap;
        }
        th:first-child {
          text-align: left;
          padding-left: 16px;
          position: sticky;
          left: 0;
          z-index: 2;
          background: var(--table-surface);
        }
        th:last-child { padding-right: 16px; }
        th:first-child, td:first-child {
          border-right: 1px solid var(--divider-color);
        }

        tbody tr {
          --row-background: var(--table-surface);
        }
        tbody tr:nth-child(even) { --row-background: var(--table-stripe); }
        tbody tr:last-child td { border-bottom: none; }
        tbody tr:hover { --row-background: var(--table-hover); }

        tbody tr.current-month {
          --row-background: var(--table-current);
        }
        tbody tr.current-month:hover { --row-background: var(--table-current-hover); }
        tbody tr.current-month td:first-child {
          color: var(--primary-text-color);
          font-weight: 700;
          box-shadow: inset 3px 0 var(--primary-color, #1976d2);
        }

        tbody tr.summary-row { --row-background: var(--table-hover); }
        tbody tr.summary-row td { font-weight: 600; }

        td {
          background: var(--row-background, var(--table-surface));
          border-bottom: 1px solid var(--divider-color);
          transition: background-color 0.12s;
          padding: 7px 12px;
          text-align: right;
          color: var(--primary-text-color);
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        td:first-child {
          text-align: left;
          padding-left: 16px;
          color: var(--secondary-text-color);
          font-size: 12.5px;
          font-weight: 500;
          position: sticky;
          left: 0;
          z-index: 1;
        }
        td:last-child { padding-right: 16px; }

        td.has-value {
          color: var(--primary-text-color);
          font-weight: 500;
        }
        td.no-value {
          color: var(--disabled-text-color, var(--secondary-text-color));
        }

        tfoot td {
          border-top: 2px solid var(--divider-color);
          border-bottom: none;
          padding: 9px 12px;
          text-align: right;
          font-weight: 600;
          font-size: 13px;
          color: var(--primary-text-color);
          font-variant-numeric: tabular-nums;
        }
        tfoot tr + tr td { border-top-width: 1px; }
        tfoot td:first-child {
          text-align: left;
          padding-left: 16px;
          color: var(--secondary-text-color);
          font-size: 12px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          position: sticky;
          left: 0;
          z-index: 1;
          background: var(--table-surface);
        }
        tfoot td:last-child { padding-right: 16px; }

        .unit {
          opacity: 0.5;
          font-size: 9.5px;
          margin-left: 1px;
          font-weight: 400;
          letter-spacing: 0;
          text-transform: none;
        }

        .export-wrap {
          position: relative;
        }
        .export-btn {
          background: none;
          border: none;
          cursor: pointer;
          color: var(--primary-text-color);
          opacity: 0.45;
          padding: 4px 6px;
          border-radius: 6px;
          font-size: 15px;
          line-height: 1;
          transition: opacity 0.15s, background 0.15s;
          display: flex;
          align-items: center;
        }
        .export-btn:hover { opacity: 0.9; background: var(--secondary-background-color, rgba(255,255,255,0.06)); }
        .export-menu {
          display: none;
          position: absolute;
          right: 0;
          top: calc(100% + 4px);
          background: var(--card-background-color, #1c1c1c);
          border: 1px solid var(--divider-color, rgba(255,255,255,0.12));
          border-radius: 8px;
          overflow: hidden;
          z-index: 10;
          min-width: 160px;
          box-shadow: 0 4px 16px rgba(0,0,0,0.4);
        }
        .export-menu.open { display: block; }
        .export-menu button {
          display: block;
          width: 100%;
          background: none;
          border: none;
          cursor: pointer;
          padding: 10px 14px;
          text-align: left;
          font-size: 13px;
          color: var(--primary-text-color);
          transition: background 0.1s;
          white-space: nowrap;
        }
        .export-menu button:hover { background: var(--secondary-background-color, rgba(255,255,255,0.06)); }

        .yoy {
          font-size: 10px;
          font-weight: 500;
          letter-spacing: 0.1px;
          margin-top: 1px;
          font-variant-numeric: tabular-nums;
        }
        .yoy-up   { color: var(--success-color, #4caf50); }
        .yoy-dn   { color: var(--error-color,   #f44336); }
        .yoy-flat { color: var(--secondary-text-color); opacity: 0.6; }
      </style>
      <ha-card>
        <div class="card-header">
          <span>${escapeHtml(title)}</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <div class="export-wrap">
              <button class="export-btn" id="btn-export" title="${escapeHtml(this._t('export'))}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
              </button>
              <div class="export-menu" id="export-menu">
                <button id="btn-copy">${escapeHtml(this._t('copy_tsv'))}</button>
                <button id="btn-download">${escapeHtml(this._t('download_csv'))}</button>
              </div>
            </div>
            <div class="year-nav">
              <button id="btn-prev">&#8249;</button>
              <span class="year-label">${escapeHtml(periodLabel)}</span>
              <button id="btn-next" ${this._canGoForward() ? '' : 'disabled'}>&#8250;</button>
            </div>
          </div>
        </div>
        <div class="table-wrap">
          <div class="table-scroll" id="tscroll">
            <table>
              <thead>
                <tr>
                  <th>${escapeHtml(this._t('month'))}</th>
                  ${visibleCols.map(i => entities[i]).map(e => `<th>${escapeHtml(e.name)}${e.unit ? `<span class="unit">${escapeHtml(e.unit)}</span>` : ''}</th>`).join('')}
                </tr>
              </thead>
              <tbody>
                ${bodyRows.map(row => `
                  <tr class="${row.summary ? 'summary-row' : row.month === currentMonth ? 'current-month' : ''}">
                    <td>${escapeHtml(row.label)}</td>
                    ${visibleCols.map(i => {
                      const v = row.values[i];
                      const hasVal = v !== null && !isNaN(v);
                      const yoy = this._yoyHtml(v, row.prev ? row.prev[i] : null, entities[i]);
                      const momPrev = row.position > 0 ? allRows[row.position - 1].values[i] : null;
                      const mom = entities[i].mom ? this._deltaHtml(v, momPrev, entities[i], entities[i].mom) : '';
                      return `<td class="${hasVal ? 'has-value' : 'no-value'}">${this._fmt(v, entities[i].decimals)}${yoy}${mom}</td>`;
                    }).join('')}
                  </tr>
                `).join('')}
              </tbody>
              <tfoot>
                ${footerRows.map(row => `
                  <tr>
                    <td>${escapeHtml(row.label)}</td>
                    ${visibleCols.map(i => {
                      const v = row.values[i];
                      const yoy = row.prev ? this._yoyHtml(v, row.prev[i], entities[i]) : '';
                      return `<td>${this._fmt(v, entities[i].decimals)}${yoy}</td>`;
                    }).join('')}
                  </tr>
                `).join('')}
              </tfoot>
            </table>
          </div>
        </div>
      </ha-card>
    `;

    root.getElementById('btn-prev').addEventListener('click', () => this._navigate(-1));
    if (this._canGoForward()) {
      root.getElementById('btn-next').addEventListener('click', () => this._navigate(1));
    }

    const fallbackCopy = (text, onDone) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      // execCommand is deprecated but remains the only clipboard option on non-HTTPS origins
      try { document.execCommand('copy'); onDone(); } catch (_) {}
      document.body.removeChild(ta);
    };

    const exportBtn = root.getElementById('btn-export');
    const exportMenu = root.getElementById('export-menu');

    exportBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exportMenu.classList.toggle('open');
    });

    if (this._closeExportMenu) document.removeEventListener('click', this._closeExportMenu);
    this._closeExportMenu = () => exportMenu.classList.remove('open');
    document.addEventListener('click', this._closeExportMenu);

    const buildExportData = () => {
      const header = [this._t('month'), ...visibleCols.map(i => entities[i]).map(e => e.unit ? `${e.name} (${e.unit})` : e.name)];
      // Export keeps plain dot-decimal numbers so spreadsheets and scripts can parse them reliably
      const exportRow = (label, values) => [label, ...visibleCols.map(i => {
        const value = values[i];
        return value !== null && !isNaN(value) ? value.toFixed(entities[i].decimals) : '';
      })];
      return [header, ...[...bodyRows, ...footerRows].map(row => exportRow(row.label, row.values))];
    };

    root.getElementById('btn-copy').addEventListener('click', () => {
      const tsv = buildExportData().map(r => r.join('\t')).join('\n');
      const confirm = () => {
        const btn = root.getElementById('btn-copy');
        if (btn) { btn.textContent = this._t('copied'); setTimeout(() => { btn.textContent = this._t('copy_tsv'); }, 1500); }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(tsv).then(confirm).catch(() => fallbackCopy(tsv, confirm));
      } else {
        fallbackCopy(tsv, confirm);
      }
      exportMenu.classList.remove('open');
    });

    root.getElementById('btn-download').addEventListener('click', () => {
      const csv = buildExportData().map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const isoMonth = index => `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
      const filePeriod = isYear ? this._year : `${isoMonth(first)}_${isoMonth(first + count - 1)}`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${title.replace(/\s+/g, '_')}_${filePeriod}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      exportMenu.classList.remove('open');
    });
  }

  getCardSize() {
    return 8;
  }

  getGridOptions() {
    return { columns: 18, rows: 'auto' };
  }

  static getStubConfig() {
    return {
      title: 'Monthly Statistics',
      entities: [
        { entity: 'sensor.example_energy', name: 'Import', unit: 'kWh', decimals: 1 },
      ],
    };
  }
}

customElements.define('statistics-table-card', StatisticsTableCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'statistics-table-card',
  name: 'Statistics Table Card',
  description: 'Displays long-term statistics in a table with period navigation, MoM/YoY comparisons, and CSV export',
  preview: false,
  documentationURL: 'https://github.com/Zarvinx/statistics-table-card',
});
