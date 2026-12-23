// Рендер отчёта (report/build.js) в PDF через pdfmake. Шрифт — DejaVu Sans
// (пакет dejavu-fonts-ttf, лицензия Bitstream Vera — свободное распространение
// и встраивание разрешено явно). Он нужен, потому что 14 стандартных PDF-шрифтов
// (Helvetica и т.п.) не поддерживают кириллицу вообще — без встроенного
// Unicode-шрифта русский текст в PDF не отобразится.
//
// Оформление (12.08.2026, замечание владельца — "просто текст, должен быть
// как документ и ещё удобный") — это отчёт-аналитика, не юридический
// документ (в отличие от modules/document-templates/render.js, там нужен
// был ГОСТ Р 7.0.97), поэтому переделка другая: не Times/поля-под-подшивку,
// а профессиональная вёрстка бизнес-отчёта — оглавление для навигации по
// 8 разделам, карточки нарушений с цветной полосой риска вместо цветного
// текста, колонтитулы с номером отчёта и страницы на каждой странице,
// читаемые таблицы с заголовком-подложкой. Шрифт остаётся тем же
// (DejaVu Sans) — это аналитика, а не гражданско-правовой документ,
// рубленый шрифт здесь уместен и совпадает с остальным брендом продукта.
const path = require('path');
const PdfPrinter = require('pdfmake/src/printer');

const FONT_DIR = path.dirname(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
const FONTS = {
  DejaVuSans: {
    normal: path.join(FONT_DIR, 'DejaVuSans.ttf'),
    bold: path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'),
    italics: path.join(FONT_DIR, 'DejaVuSans-Oblique.ttf'),
    bolditalics: path.join(FONT_DIR, 'DejaVuSans-BoldOblique.ttf'),
  },
};

const RISK_COLORS = [
  { min: 9, color: '#c0392b' }, // критично
  { min: 7, color: '#e67e22' }, // высокий
  { min: 5, color: '#f1c40f' }, // средний
  { min: 0, color: '#27ae60' }, // низкий
];
function riskColor(risk) {
  return RISK_COLORS.find((r) => risk >= r.min).color;
}

const ZONE_COLORS = { green: '#27ae60', yellow: '#f1c40f', red: '#c0392b' };
const ZONE_BG = { green: '#EAFAF1', yellow: '#FEF9E7', red: '#FDEDEC' };

// Горизонтальный индикатор-шкала (26.08.2026, "следующий уровень" по
// прямой просьбе владельца — раньше статус был просто цветной текст в
// плашке, теперь визуальная метрика на обложке). Через canvas, не svg —
// svg-to-pdfkit не установлен как зависимость, а rect с r (радиус угла)
// в canvas хватает для скруглённой шкалы без новой зависимости.
function progressBar(percent, color, width, height) {
  const filled = Math.max(0, Math.min(width, (width * percent) / 100));
  return {
    canvas: [
      { type: 'rect', x: 0, y: 0, w: width, h: height, r: height / 2, color: '#EBEBEB' },
      ...(filled > 0 ? [{ type: 'rect', x: 0, y: 0, w: filled, h: height, r: height / 2, color }] : []),
    ],
  };
}

function pluralItems(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'пункт';
  if ([2, 3, 4].includes(mod10) && ![12, 13, 14].includes(mod100)) return 'пункта';
  return 'пунктов';
}

// Визуальный таймлайн дорожной карты — линия + узел на каждый срок,
// подписи с количеством пунктов под ней. Ширина подобрана под контентную
// область страницы (595pt A4 - 40pt поля с каждой стороны = 515, оставляем
// запас).
function roadmapTimeline(buckets) {
  const width = 460;
  const n = buckets.length;
  const step = width / (n - 1);
  const y = 7;
  const elements = [{ type: 'line', x1: 0, y1: y, x2: width, y2: y, lineWidth: 2, lineColor: '#DDDDDD' }];
  buckets.forEach((b, i) => {
    elements.push({ type: 'ellipse', x: i * step, y, r1: 6, r2: 6, color: b.count > 0 ? '#2A2A2E' : '#CCCCCC' });
  });
  return {
    margin: [0, 4, 0, 18],
    stack: [
      { canvas: elements },
      {
        margin: [0, 6, 0, 0],
        columns: buckets.map((b) => ({
          width: '*',
          alignment: 'center',
          text: [
            { text: `${b.label}\n`, bold: true, fontSize: 9 },
            { text: `${b.count} ${pluralItems(b.count)}`, fontSize: 8, color: '#888888' },
          ],
        })),
      },
    ],
  };
}

function money(value) {
  if (value == null) return '—';
  return `${value.toLocaleString('ru-RU')} ₽`;
}

// Заголовок раздела — номер в цветном кружке + текст, одна и та же форма
// на титульной странице оглавления и перед самим разделом, чтобы читатель
// узнавал структуру документа взглядом, а не только по оглавлению.
function sectionHeader(number, text) {
  return {
    pageBreak: 'before',
    margin: [0, 0, 0, 14],
    columns: [
      {
        width: 26,
        table: { widths: [26], heights: [26], body: [[{ text: String(number), alignment: 'center', color: '#FFFFFF', bold: true, fontSize: 13, border: [false, false, false, false] }]] },
        layout: { fillColor: () => '#2A2A2E', paddingTop: () => 5 },
      },
      { width: 12, text: '' },
      { text, style: 'sectionTitle', margin: [0, 3, 0, 0] },
    ],
  };
}

// Карточка нарушения — цветная полоса слева (риск) + содержимое в лёгкой
// подложке, вместо разноцветного текста построчно (было раньше) — так
// нарушение читается как отдельная законченная единица, а не абзац.
function violationBlock(v, index) {
  const color = riskColor(v.risk);
  return {
    margin: [0, 0, 0, 12],
    columns: [
      { width: 4, table: { widths: [4], heights: [1], body: [[{ text: '', border: [false, false, false, false] }]] }, layout: { fillColor: () => color } },
      {
        width: '*',
        table: {
          widths: ['*'],
          body: [[{
            border: [false, false, false, false],
            stack: [
              { text: `№${index + 1}  ${v.title}`, bold: true, fontSize: 12 },
              { text: v.description, margin: [0, 4, 0, 6], fontSize: 10, color: '#444444' },
              { text: [{ text: 'Риск: ', color: '#888888' }, { text: `${v.risk}/10`, color, bold: true }], fontSize: 10, margin: [0, 0, 0, 2] },
              { text: [{ text: 'Ответственность: ', color: '#888888' }, { text: v.fineText }], fontSize: 9.5, margin: [0, 0, 0, 4] },
              { text: [{ text: 'Основание: ', color: '#888888' }, { text: v.normBase }], fontSize: 9, margin: [0, 0, 0, 4] },
              { text: [{ text: 'Что сделать: ', color: '#888888' }, { text: v.solution }], fontSize: 10, bold: false, margin: [0, 0, 0, v.howTo && v.howTo.length > 0 ? 6 : 4] },
              v.howTo && v.howTo.length > 0
                ? {
                    margin: [0, 0, 0, 6],
                    ol: v.howTo.map((step) => ({ text: step, fontSize: 9, color: '#333333', margin: [0, 0, 0, 3] })),
                  }
                : null,
              { text: `${v.free ? 'Бесплатно' : money(v.costMin)} · ${v.daysMin}${v.daysMax && v.daysMax !== v.daysMin ? '–' + v.daysMax : ''} дн.`, fontSize: 9, color: '#888888' },
            ],
          }]],
        },
        layout: { fillColor: () => '#FAFAFA', paddingLeft: () => 12, paddingRight: () => 10, paddingTop: () => 10, paddingBottom: () => 10 },
      },
    ],
  };
}

function roadmapBucket(title, items) {
  if (items.length === 0) return null;
  return {
    margin: [0, 4, 0, 12],
    stack: [
      { text: title, bold: true, margin: [0, 0, 0, 6], fontSize: 11 },
      { ul: items.map((v) => `${v.title} — ${v.free ? 'бесплатно' : money(v.costMin)}, ${v.daysMin} дн.`), fontSize: 10 },
    ],
  };
}

// Таблица с подложкой на заголовке и лёгкой зеброй на строках — читается
// быстрее, чем таблица без заливки (было раньше).
function styledTable(widths, headerRow, rows) {
  return {
    table: {
      widths,
      headerRows: 1,
      body: [headerRow.map((h) => ({ text: h, bold: true, color: '#FFFFFF', fontSize: 10 })), ...rows],
    },
    layout: {
      fillColor: (rowIndex) => (rowIndex === 0 ? '#2A2A2E' : rowIndex % 2 === 0 ? '#FAFAFA' : null),
      hLineWidth: () => 0.5,
      vLineWidth: () => 0,
      hLineColor: () => '#EBEBEB',
      paddingTop: () => 6,
      paddingBottom: () => 6,
      paddingLeft: () => 8,
    },
  };
}

function buildDocDefinition(report) {
  const { titlePage, summary, vulnerabilityMap, roadmap, mandatoryDocuments, attentionZones, recommendations, authorities, nextSteps, whatIfFined, platformBridge, disclaimer } = report;

  const content = [
    // --- Титульный лист (04.10.2026: «как у консалтинга» — для кого,
    // итог в трёх цифрах и что делать первым, вместо пустого листа) ---
    { text: 'БЕЗОПАСНЫЙ БИЗНЕС', fontSize: 11, bold: true, color: '#888888', characterSpacing: 2, margin: [0, 40, 0, 0] },
    { text: 'Заключение о соответствии требованиям', fontSize: 24, bold: true, margin: [0, 10, 0, 4] },
    { text: [titlePage.niche, titlePage.legalForm].filter(Boolean).join(' · '), fontSize: 13, color: '#555555', margin: [0, 0, 0, 2] },
    titlePage.companyName ? { text: `Подготовлено для: ${titlePage.companyName}`, fontSize: 11, color: '#555555' } : null,
    { text: `№ ${titlePage.reportNumber} от ${titlePage.generatedAt.toLocaleDateString('ru-RU')}`, fontSize: 9, color: '#999999', margin: [0, 2, 0, 30] },
    {
      columns: [
        {
          width: 170,
          stack: [
            { text: `${Math.round(summary.indexPercent)}%`, fontSize: 44, bold: true, color: ZONE_COLORS[titlePage.zone] },
            { text: 'Индекс соответствия', fontSize: 9, color: '#888888', margin: [0, 0, 0, 10] },
            progressBar(summary.indexPercent, ZONE_COLORS[titlePage.zone], 150, 10),
            { text: titlePage.zoneLabel, bold: true, fontSize: 11, color: ZONE_COLORS[titlePage.zone], margin: [0, 8, 0, 0] },
          ],
        },
        {
          width: '*',
          table: {
            widths: ['*', '*', '*'],
            body: [[
              { stack: [{ text: String(summary.violationsCount), fontSize: 22, bold: true }, { text: 'нарушений найдено', fontSize: 9, color: '#666666' }] },
              { stack: [{ text: String(summary.freeCount), fontSize: 22, bold: true, color: '#1E8449' }, { text: 'можно закрыть без затрат', fontSize: 9, color: '#666666' }] },
              { stack: [{ text: `${Math.round(summary.projectedPercent)}%`, fontSize: 22, bold: true }, { text: 'индекс после первых двух недель плана', fontSize: 9, color: '#666666' }] },
            ]],
          },
          layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 12 },
        },
      ],
      margin: [0, 0, 0, 30],
    },
    {
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: 'Главное', bold: true, fontSize: 13, margin: [0, 0, 0, 8] },
            { ul: [
              summary.violationsCount === 0
                ? 'По вашим ответам нарушений не найдено.'
                : `Найдено ${summary.violationsCount} нарушений; ${summary.freeCount} из них закрываются без затрат — документами и внутренними правилами.`,
              summary.worstViolation ? `Самый серьёзный риск: «${summary.worstViolation.title}» (риск ${summary.worstViolation.risk}/10).` : null,
              summary.firstAction ? `Начните с: «${summary.firstAction.title}» — ${summary.firstAction.free ? 'без затрат' : 'с небольшими затратами'}, ${summary.firstAction.days} дн.` : null,
              summary.fixableCount > 0 ? `Если выполнить первые две недели плана (${summary.fixableCount} пунктов), индекс вырастет до ${Math.round(summary.projectedPercent)}%.` : null,
            ].filter(Boolean), fontSize: 11, lineHeight: 1.25 },
          ],
        }]],
      },
      layout: { fillColor: () => '#F4F6F8', paddingLeft: () => 16, paddingRight: () => 14, paddingTop: () => 14, paddingBottom: () => 14 },
    },
    { text: 'Внутри: карта нарушений со ссылками на нормы, план устранения по неделям, перечень обязательных документов, кто и что проверяет.', fontSize: 9.5, color: '#666666', margin: [0, 16, 0, 0] },
    { text: 'Заключение носит информационный характер, составлено по ответам владельца и не является юридическим заключением.', fontSize: 8.5, italics: true, color: '#999999', margin: [0, 8, 0, 0] },

    // --- Резюме руководителя ---
    sectionHeader(1, 'Резюме руководителя'),
    styledTable(
      ['*', '*'],
      ['Показатель', 'Значение'],
      [
        [{ text: 'Статус бизнеса', fontSize: 10 }, { text: summary.zoneLabel, fontSize: 10, bold: true, color: ZONE_COLORS[titlePage.zone] }],
        [{ text: 'Индекс соответствия', fontSize: 10 }, { text: `${Math.round(summary.indexPercent)}%`, fontSize: 10, bold: true }],
        [{ text: 'Найдено нарушений', fontSize: 10 }, { text: String(summary.violationsCount), fontSize: 10 }],
        [{ text: 'Высокий риск (9–10 из 10)', fontSize: 10 }, { text: String(summary.criticalCount), fontSize: 10, color: summary.criticalCount > 0 ? '#c0392b' : undefined }],
        [{ text: 'Можно закрыть без затрат', fontSize: 10 }, { text: String(summary.freeCount), fontSize: 10, color: '#1E8449' }],
        [{ text: 'Ориентировочный бюджет устранения', fontSize: 10 }, { text: `от ${money(summary.budgetMin)}`, fontSize: 10 }],
      ]
    ),
    { text: '', margin: [0, 14, 0, 0] },
    summary.worstViolation ? { text: [{ text: 'Самое опасное нарушение: ', color: '#888888' }, { text: summary.worstViolation.title, bold: true }], fontSize: 11, margin: [0, 0, 0, 4] } : null,
    summary.firstAction ? { text: [{ text: 'Начать с: ', color: '#888888' }, { text: `${summary.firstAction.title} (${summary.firstAction.free ? 'без затрат' : 'с затратами'}, ${summary.firstAction.days} дн.)`, bold: true }], fontSize: 11, margin: [0, 0, 0, 14] } : null,

    { text: 'Общая карта безопасности', style: 'subheader', margin: [0, 10, 0, 8] },
    styledTable(
      ['*', 'auto', 'auto'],
      ['Блок', 'Баллы', 'Статус'],
      summary.blocks.map((b) => [
        { text: b.label, fontSize: 10 },
        { text: `${b.score}/${b.maxScore}`, fontSize: 10 },
        { text: b.zone === 'green' ? 'Зелёная' : b.zone === 'yellow' ? 'Жёлтая' : 'Красная', color: ZONE_COLORS[b.zone], bold: true, fontSize: 10 },
      ])
    ),

    summary.topThree.length > 0 ? { text: 'Три главные уязвимости', style: 'subheader', margin: [0, 20, 0, 10] } : null,
    ...summary.topThree.map((v, i) => violationBlock(v, i)),

    // --- Карта уязвимостей ---
    sectionHeader(2, 'Карта уязвимостей'),
    vulnerabilityMap.length === 0
      ? {
          stack: [
            { text: 'По результатам аудита критических нарушений не выявлено.', fontSize: 11 },
            { text: 'Однако отсутствие нарушений в рамках проверки не гарантирует отсутствие иных рисков бизнеса. Рекомендуем ознакомиться с разделом «Дополнительные зоны внимания».', fontSize: 10, color: '#666666', margin: [0, 6, 0, 0] },
          ],
        }
      : { stack: vulnerabilityMap.map((v, i) => violationBlock(v, i)) },

    // --- Дорожная карта устранения ---
    sectionHeader(3, 'Дорожная карта устранения'),
    roadmapTimeline([
      { label: 'Быстро', count: roadmap.today.length },
      { label: '7 дней', count: roadmap.week.length },
      { label: '14 дней', count: roadmap.twoWeeks.length },
      { label: '30 дней', count: roadmap.month.length },
    ]),
    roadmapBucket('Быстрые шаги — около дня на каждый', roadmap.today),
    roadmapBucket('В течение недели', roadmap.week),
    roadmapBucket('В течение двух недель', roadmap.twoWeeks),
    roadmapBucket('В течение месяца и дольше', roadmap.month),
    { text: `Ориентировочный бюджет устранения нарушений: от ${money(roadmap.budgetMin)}`, bold: true, fontSize: 11, margin: [0, 8, 0, 2] },
    { text: 'Важно: расчёт предварительный и зависит от региона, подрядчиков и особенностей бизнеса.', fontSize: 9, italics: true, color: '#999999' },

    // --- Обязательные документы ---
    sectionHeader(4, 'Обязательные документы'),
    ...mandatoryDocuments.map((section) => ({
      margin: [0, 0, 0, 14],
      stack: [
        { text: section.title, bold: true, margin: [0, 0, 0, 6], fontSize: 11 },
        { ul: section.items, fontSize: 10 },
      ],
    })),

    // --- Дополнительные зоны внимания ---
    sectionHeader(5, 'Дополнительные зоны внимания'),
    { text: 'Данный аудит не охватывает абсолютно все возможные риски бизнеса. Ниже перечислены дополнительные направления, которые рекомендуется проверить отдельно.', fontSize: 10, color: '#666666', margin: [0, 0, 0, 14] },
    ...attentionZones.map((zone) => ({
      margin: [0, 0, 0, 12],
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: zone.title, bold: true, fontSize: 11 },
            { text: zone.issue, fontSize: 10, margin: [0, 4, 0, 4] },
            { text: [{ text: 'Что проверить: ', color: '#888888' }, { text: zone.checkWhat }], fontSize: 10, margin: [0, 0, 0, 4] },
            { text: `Нормативная база: ${zone.normBase}`, fontSize: 9, italics: true, color: '#999999' },
          ],
        }]],
      },
      layout: { fillColor: () => '#FAFAFA', paddingLeft: () => 12, paddingRight: () => 10, paddingTop: () => 10, paddingBottom: () => 10 },
    })),

    // --- Персональные рекомендации ---
    sectionHeader(6, 'Персональные рекомендации'),
    { text: recommendations.mainVerdict, fontSize: 11, margin: [0, 0, 0, 14] },
    recommendations.topActions.length > 0
      ? { text: 'Что сделать в первую очередь', style: 'subheader', margin: [0, 0, 0, 8] }
      : null,
    { ul: recommendations.topActions.map((v) => `${v.title} (риск ${v.risk}/10) — ${v.solution}`), fontSize: 10, margin: [0, 0, 0, 14] },
    recommendations.freeFixes.length > 0
      ? {
          margin: [0, 0, 0, 14],
          stack: [
            { text: 'Что можно исправить без денег', style: 'subheader', margin: [0, 0, 0, 8] },
            { ul: recommendations.freeFixes.map((v) => v.solution), fontSize: 10 },
          ],
        }
      : null,
    recommendations.needsSpecialist.length > 0
      ? {
          margin: [0, 0, 0, 14],
          stack: [
            { text: 'Где может понадобиться помощь специалистов', style: 'subheader', margin: [0, 0, 0, 8] },
            { text: 'Часть выявленных вопросов может потребовать привлечения профильных специалистов. Это нормальная практика и не означает наличие серьёзных проблем в бизнесе.', fontSize: 9, color: '#666666', margin: [0, 0, 0, 6] },
            { ul: recommendations.needsSpecialist.map((v) => v.title), fontSize: 10 },
          ],
        }
      : null,
    {
      margin: [0, 0, 0, 14],
      text: `Прогноз: при выполнении мероприятий из первых двух блоков дорожной карты будет устранено ${recommendations.forecast.fixableCount} нарушений, уровень безопасности вырастет до ${recommendations.forecast.projectedPercent}%, количество критических рисков снизится с ${recommendations.forecast.criticalBefore} до ${recommendations.forecast.criticalAfter}.`,
      fontSize: 10,
    },
    { text: 'Рекомендации по управлению рисками', style: 'subheader', margin: [0, 0, 0, 8] },
    { text: recommendations.riskManagementText, fontSize: 10, margin: [0, 0, 0, 14] },
    {
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: `Готовность к проверке: ${recommendations.readiness.label}`, bold: true, fontSize: 11 },
            { text: recommendations.readiness.text, fontSize: 10, margin: [0, 4, 0, 0] },
          ],
        }]],
      },
      layout: { fillColor: () => '#F7F7F7', paddingLeft: () => 12, paddingRight: () => 10, paddingTop: () => 10, paddingBottom: () => 10 },
    },

    // --- Какие органы могут проверять бизнес ---
    sectionHeader(7, 'Какие органы могут проверять бизнес'),
    ...authorities.map((a) => ({
      margin: [0, 0, 0, 12],
      stack: [
        { text: a.name, bold: true, fontSize: 11 },
        { text: [{ text: 'Что проверяет: ', color: '#888888' }, { text: a.checks }], fontSize: 10, margin: [0, 4, 0, 2] },
        { text: [{ text: 'Что обычно запрашивает: ', color: '#888888' }, { text: a.requests }], fontSize: 10 },
      ],
    })),

    // --- Если вас уже оштрафовали ---
    sectionHeader(8, 'Если вас уже оштрафовали'),
    { text: 'Общий порядок действий, если проверка уже была и штраф уже выписан.', fontSize: 10, color: '#666666', margin: [0, 0, 0, 14] },
    ...whatIfFined.map((step, i) => ({
      margin: [0, 0, 0, 10],
      stack: [
        { text: `${i + 1}. ${step.title}`, bold: true, fontSize: 11 },
        { text: step.text, fontSize: 10, color: '#444444', margin: [0, 3, 0, 0] },
      ],
    })),

    // --- Что делать дальше ---
    sectionHeader(9, 'Что делать дальше'),
    { ol: nextSteps, fontSize: 11, margin: [0, 0, 0, 20] },
    {
      margin: [0, 0, 0, 14],
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: platformBridge.intro, fontSize: 10, margin: [0, 0, 0, 8] },
            ...platformBridge.links.map((l) => ({ text: [{ text: '→ ', color: '#888888' }, { text: `${l.label}: `, bold: true }, { text: l.url, color: '#2A2A2E' }], fontSize: 10, margin: [0, 0, 0, 4] })),
          ],
        }]],
      },
      layout: { fillColor: () => '#F7F7F7', paddingLeft: () => 12, paddingRight: () => 10, paddingTop: () => 10, paddingBottom: () => 10 },
    },

    // --- Дисклеймер ---
    { text: 'Дисклеймер', bold: true, fontSize: 10, color: '#999999', margin: [0, 20, 0, 6] },
    { text: disclaimer, fontSize: 8, color: '#999999' },
  ].filter(Boolean);

  return {
    content,
    defaultStyle: { font: 'DejaVuSans', fontSize: 10 },
    styles: {
      brand: { fontSize: 26, bold: true },
      sectionTitle: { fontSize: 18, bold: true },
      sectionHeader: { fontSize: 16, bold: true },
      subheader: { fontSize: 12, bold: true },
    },
    pageMargins: [40, 40, 40, 56],
    // Водяной знак (08.10.2026) — на каждой странице, по диагонали, бледный:
    // для кого и какой номер. Чтобы заключение нельзя было выдать за своё
    // другой студии или пустить по рукам как «образец». Номер отчёта —
    // тот же, что на титуле и в колонтитуле, по нему находим запись у себя.
    watermark: {
      text: titlePage.companyName ? `${titlePage.companyName} · № ${titlePage.reportNumber}` : `Заключение № ${titlePage.reportNumber}`,
      font: 'DejaVuSans',
      color: '#888888',
      opacity: 0.08,
      bold: true,
    },
    // Колонтитул — номер отчёта и страницы на каждой странице (не было
    // раньше вообще) — при распечатке отдельными листами понятно, что
    // к чему относится.
    footer: (currentPage, pageCount) => ({
      margin: [40, 12, 40, 0],
      columns: [
        {
          text: [`«Безопасный бизнес» · Отчёт ${titlePage.reportNumber}`, titlePage.companyName ? ` · для ${titlePage.companyName}` : ''].join(''),
          fontSize: 7,
          color: '#AAAAAA',
        },
        { text: `${currentPage} / ${pageCount}`, fontSize: 7, color: '#AAAAAA', alignment: 'right' },
      ],
    }),
  };
}

// Общее заключение без теста (23.12.2026): перечень ниши, без индекса,
// зоны и фразы «найдено N нарушений». Это не проверка конкретной точки.
function buildGeneralDocDefinition(report) {
  const { titlePage, items, mandatoryDocuments, attentionZones, authorities, disclaimer } = report;
  const content = [
    { text: 'БЕЗОПАСНЫЙ БИЗНЕС', fontSize: 11, bold: true, color: '#888888', characterSpacing: 2, margin: [0, 40, 0, 0] },
    { text: 'Общее заключение по нише', fontSize: 24, bold: true, margin: [0, 10, 0, 4] },
    { text: [titlePage.niche, titlePage.legalForm].filter(Boolean).join(' · '), fontSize: 13, color: '#555555', margin: [0, 0, 0, 2] },
    titlePage.companyName ? { text: `Подготовлено для: ${titlePage.companyName}`, fontSize: 11, color: '#555555' } : null,
    { text: `№ ${titlePage.reportNumber} от ${titlePage.generatedAt.toLocaleDateString('ru-RU')}`, fontSize: 9, color: '#999999', margin: [0, 2, 0, 24] },
    {
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: 'Что это за документ', bold: true, fontSize: 13, margin: [0, 0, 0, 8] },
            { text: 'Это общий разбор требований для выбранных услуг и оформления. Он не составлен по ответам о вашей точке и не говорит, чего именно у вас нет. Процент соответствия здесь не считается.', fontSize: 11, lineHeight: 1.3 },
          ],
        }]],
      },
      layout: { fillColor: () => '#F4F6F8', paddingLeft: () => 16, paddingRight: () => 14, paddingTop: () => 14, paddingBottom: () => 14 },
    },
    { text: `В перечне ${items.length} ${pluralItems(items.length)}. По каждому пункту — зачем он нужен, на что опирается и что обычно делают.`, fontSize: 10, color: '#555555', margin: [0, 16, 0, 0] },
    { text: 'Заключение носит информационный характер и не является юридическим заключением.', fontSize: 8.5, italics: true, color: '#999999', margin: [0, 8, 0, 0] },

    sectionHeader(1, 'Что обычно нужно оформить'),
    ...items.map((v, i) => violationBlock(v, i)),

    sectionHeader(2, 'Обязательные документы'),
    ...(mandatoryDocuments || []).map((section) => ({
      margin: [0, 0, 0, 14],
      stack: [
        { text: section.title, bold: true, margin: [0, 0, 0, 6], fontSize: 11 },
        { ul: section.items, fontSize: 10 },
      ],
    })),

    sectionHeader(3, 'Дополнительные зоны внимания'),
    { text: 'Ниже — направления, которые тоже стоит проверить отдельно. Это общий список, не результат осмотра вашей точки.', fontSize: 10, color: '#666666', margin: [0, 0, 0, 14] },
    ...(attentionZones || []).map((zone) => ({
      margin: [0, 0, 0, 12],
      table: {
        widths: ['*'],
        body: [[{
          border: [false, false, false, false],
          stack: [
            { text: zone.title, bold: true, fontSize: 11 },
            { text: zone.issue, fontSize: 10, margin: [0, 4, 0, 4] },
            { text: [{ text: 'Что проверить: ', color: '#888888' }, { text: zone.checkWhat }], fontSize: 10, margin: [0, 0, 0, 4] },
            { text: `Нормативная база: ${zone.normBase}`, fontSize: 9, italics: true, color: '#999999' },
          ],
        }]],
      },
      layout: { fillColor: () => '#FAFAFA', paddingLeft: () => 12, paddingRight: () => 10, paddingTop: () => 10, paddingBottom: () => 10 },
    })),

    sectionHeader(4, 'Какие органы могут проверять бизнес'),
    ...(authorities || []).map((a) => ({
      margin: [0, 0, 0, 12],
      stack: [
        { text: a.name, bold: true, fontSize: 11 },
        { text: [{ text: 'Что проверяет: ', color: '#888888' }, { text: a.checks }], fontSize: 10, margin: [0, 4, 0, 2] },
        { text: [{ text: 'Что обычно запрашивает: ', color: '#888888' }, { text: a.requests }], fontSize: 10 },
      ],
    })),

    { text: 'Дисклеймер', bold: true, fontSize: 10, color: '#999999', margin: [0, 20, 0, 6] },
    { text: disclaimer, fontSize: 8, color: '#999999' },
  ].filter(Boolean);

  return {
    content,
    defaultStyle: { font: 'DejaVuSans', fontSize: 10 },
    styles: {
      brand: { fontSize: 26, bold: true },
      sectionTitle: { fontSize: 18, bold: true },
      sectionHeader: { fontSize: 16, bold: true },
      subheader: { fontSize: 12, bold: true },
    },
    pageMargins: [40, 40, 40, 56],
    watermark: {
      text: titlePage.companyName ? `${titlePage.companyName} · № ${titlePage.reportNumber}` : `Заключение № ${titlePage.reportNumber}`,
      font: 'DejaVuSans',
      color: '#888888',
      opacity: 0.08,
      bold: true,
    },
    footer: (currentPage, pageCount) => ({
      margin: [40, 12, 40, 0],
      columns: [
        {
          text: [`«Безопасный бизнес» · Заключение ${titlePage.reportNumber}`, titlePage.companyName ? ` · для ${titlePage.companyName}` : ''].join(''),
          fontSize: 7,
          color: '#AAAAAA',
        },
        { text: `${currentPage} / ${pageCount}`, fontSize: 7, color: '#AAAAAA', alignment: 'right' },
      ],
    }),
  };
}

function renderPdf(report) {
  const printer = new PdfPrinter(FONTS);
  const doc = printer.createPdfKitDocument(report.general ? buildGeneralDocDefinition(report) : buildDocDefinition(report));

  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

module.exports = { renderPdf };
