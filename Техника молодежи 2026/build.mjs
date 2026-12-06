// Собирает заявку на Выставку «Техника молодежи» 2026 в DOCX и PDF.
// Личные данные — в «данные.json». Пустые поля подсвечиваются жёлтым.
// Запуск: node build.mjs
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(DIR, "готово");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const d = JSON.parse((await readFile(path.join(DIR, "данные.json"), "utf8")).replace(/^\uFEFF/, ""));

const APP_URL = "https://safeway-school-vdonsk-4587.deed.page/";
const PROJECT = "SafeWay School — интерактивная карта безопасных маршрутов для школьников";
const NOMINATION = "6. IT-технологии";
const ORG_FULL =
  "Государственное бюджетное профессиональное образовательное учреждение Ростовской области «Волгодонский техникум информационных технологий, бизнеса и дизайна имени В.В. Самарского» (ГБПОУ РО «ВТИТБиД»)";
const ORG_ADDR = "347380, Ростовская область, г. Волгодонск, ул. Гагарина, 13";
const ORG_PHONE = "8 (8639) 24-96-04";
const ORG_MAIL = "lc105vol@rambler.ru";
const ORG_SITE = "http://www.vtitbid.ru";
const ORG_HEAD = "Кобелецкая Оксана Вильямовна";

// Фрагмент текста: строка или [значение, подсказка-если-пусто]
const v = (value, hint) => [value, hint];
const isEmpty = (part) => Array.isArray(part) && !String(part[0] || "").trim();

const a = d.author;
const s = d.supervisor;
const c = d.contact.fio ? d.contact : { fio: s.fio, phone: s.phone, email: s.email };
const contactHint = d.contact.fio ? "" : " (по умолчанию — научный руководитель)";

const authorLine = [
  v(a.fio, "ФИО автора полностью"), ", ",
  v(a.age, "возраст"), " лет, студент ",
  v(a.course, "курс"), " курса (",
  v(a.year, "год обучения, например 2026/2027"), "), специальность «",
  v(a.specialty, "специальность"), "», тел. ",
  v(a.phone, "телефон автора"),
];
const supervisorLine = [
  v(s.fio, "ФИО руководителя полностью"), ", ",
  v(s.degree, "звание (если нет — «без звания»)"), ", ",
  v(s.position, "должность, например преподаватель ГБПОУ РО «ВТИТБиД»"), ", тел. ",
  v(s.phone, "телефон руководителя"),
];

/* ---------- содержимое документов ---------- */

const application = {
  file: "Заявка",
  appendix: "Приложение № 1",
  title: "ЗАЯВКА",
  subtitle:
    "участника областной Выставки научно-технического творчества «Техника молодежи» студентов образовательных организаций среднего профессионального образования в 2026 году",
  note: "Данную форму необходимо заполнить на каждый проект!",
  rows: [
    ["Полное название организации", [ORG_FULL]],
    ["Контактное лицо", [v(c.fio, "ФИО контактного лица" + contactHint)]],
    ["Почтовый адрес", [ORG_ADDR]],
    ["Телефон / E-mail", [v(c.phone, "телефон контактного лица"), "; E-mail: ", v(c.email, "e-mail контактного лица")]],
    ["Название проекта (совпадает с описанием в приложении 2)", [PROJECT]],
    ["Номинация", [NOMINATION]],
    ["Автор (Ф.И.О. полностью, возраст, категория, контактный телефон)", authorLine],
    ["Научный руководитель (Ф.И.О. полностью, звание, должность, контактный телефон)", supervisorLine],
    [
      "Уровень проработки проекта",
      ["Законченная разработка: работающий прототип веб-приложения (опубликован в интернете), презентация, видео-презентация"],
    ],
  ],
};

const description = {
  file: "Описание проекта",
  appendix: "Приложение № 2",
  title: "ОПИСАНИЕ ПРОЕКТА",
  rows: [
    ["Название проекта", [PROJECT]],
    ["Номинация", [NOMINATION]],
    [
      "Ключевые слова",
      ["безопасный маршрут школьника; пешеходная навигация; оценка безопасности маршрута; веб-приложение (PWA); OpenStreetMap; пешеходные переходы; геолокация; SOS-оповещение родителей"],
    ],
    [
      "Назначение технологии",
      ["Навигаторы подбирают самый быстрый или удобный путь, но не показывают ребёнку и родителям, насколько он безопасен: сколько на нём переходов без светофора, железнодорожных переездов и участков вдоль оживлённых дорог. SafeWay School подбирает самый безопасный пешеходный маршрут «дом — школа», объясняет его оценку и ведёт ребёнка по нему с подсказками на каждом переходе, а родители получают SOS-сообщения и уведомления «вышел» и «дошёл»."],
    ],
    [
      "Основные принципы технологии",
      ["Приложение строит пешеходные маршруты по открытым данным OpenStreetMap, создаёт до 5 вариантов пути и оценивает каждый по 100-балльной шкале: пересечения крупных дорог (со светофором, по зебре, без перехода), участки вдоль оживлённых дорог, мосты, железнодорожные переезды, стройки, людные и охраняемые места. Для Волгодонска обработаны 452 пешеходных перехода, 361 участок крупных дорог, 89 переездов и 270 безопасных мест; выбирается вариант с лучшей оценкой, а опасные участки выделяются на карте цветом. Навигатор ведёт голосом, предупреждает перед переходами, сглаживает GPS фильтром Калмана; приложение работает в браузере и устанавливается на телефон (PWA) без регистрации."],
    ],
    [
      "Рынок",
      ["Потребители — школьники 7–17 лет и их родители, общеобразовательные организации (профилактика детского дорожно-транспортного травматизма), органы управления образованием и Госавтоинспекция. Потенциальные пользователи: МБОУ СШ № 1 г. Волгодонска, Управление образования г. Волгодонска (в городе 20 общеобразовательных учреждений). Решение масштабируется на любой город России: достаточно обработать данные OpenStreetMap этого города."],
    ],
    [
      "Преимущества",
      ["Аналоги: Яндекс Карты (ООО «Яндекс») и 2ГИС (ООО «ДубльГИС») — навигаторы общего назначения, оптимизируют время и удобство; «Безопасный маршрут 3.0» (Хабаровский край) — карта зон риска, которую вручную заполняют школы и Госавтоинспекция; Walkable (США) — оценка безопасности маршрута 0–100, англоязычное, платная подписка. SafeWay School автоматически оценивает каждый переход и участок пути по открытым данным, объясняет оценку и сам ведёт ребёнка. Функции именно для школьника: помощник на переходах, расчёт «во сколько выходить» по расписанию уроков, SOS со списком ближайших безопасных мест, отметки опасных мест, «звёзды безопасности». Бесплатно, без рекламы и регистрации."],
    ],
    [
      "Состояние разработки",
      [`Выполнены анализ проблемы и аналогов, разработка и тестирование работающего прототипа. Веб-приложение опубликовано: ${APP_URL} и проверено на маршрутах Старого и Нового города Волгодонска. Следующие этапы: апробация с учениками и родителями, уточнение данных о переходах совместно со школами.`],
    ],
    [
      "Защита интеллектуальной собственности",
      ["Не запатентовано. Планируется подача заявки на государственную регистрацию программы для ЭВМ в Роспатенте. Используются открытые данные OpenStreetMap (лицензия ODbL) и открытая библиотека Leaflet; алгоритм оценки безопасности, навигатор и обработка данных по Волгодонску разработаны в проекте. Похожие решения перечислены в разделе «Преимущества»."],
    ],
    [
      "Руководство и персонал, работающий над проектом",
      [
        "Автор и разработчик — ", v(a.fio, "ФИО автора полностью"), ", студент ", v(a.course, "курс"),
        " курса ГБПОУ РО «ВТИТБиД»: анализ, программирование, подготовка данных, тестирование. Научный руководитель — ",
        v(s.fio, "ФИО руководителя"), ", ", v(s.position, "должность"), ". Всего в проекте: 2 человека.",
      ],
    ],
    [
      "Контактные координаты руководителя проекта",
      ["Телефон: ", v(s.phone, "телефон руководителя"), "; e-mail: ", v(s.email, "e-mail руководителя")],
    ],
    [
      "Данные об организации, представляющей проект",
      [`ГБПОУ РО «Волгодонский техникум информационных технологий, бизнеса и дизайна имени В.В. Самарского»; ${ORG_ADDR}; тел./факс ${ORG_PHONE}; e-mail ${ORG_MAIL}; сайт ${ORG_SITE}; директор — ${ORG_HEAD}.`],
    ],
    ["Ссылка на видео-презентацию (фильм) проекта", [v(d.videoUrl, "ссылка на видео в Яндекс.Диске или Облаке Mail.ru")]],
  ],
};

const questionnaire = {
  file: "Анкета",
  appendix: "Приложение № 3",
  title: "АНКЕТА",
  subtitle: "для включения в базу талантливой молодежи Ростовской области",
  intro: "Выберите способ использования информации о Вас в Базе данных талантливой молодежи Ростовской области:",
  options: [
    "Я согласен на внесение информации обо мне и открытую публикацию моих контактных данных.",
    "Я согласен на внесение информации обо мне, но запрещаю любой способ публикации моих контактных данных.",
    "Я согласен получать рассылку о мероприятиях, проводимых в сфере молодежной политики.",
  ],
};

const APPENDIX_TAIL =
  "к Положению об областной Выставке научно-технического творчества «Техника молодежи» студентов образовательных организаций среднего профессионального образования в 2026 году";

/* ---------- DOCX ---------- */

const FONT = "Times New Roman";
const run = (text, opts = {}) => new TextRun({ text, font: FONT, size: opts.size || 24, ...opts });
const runs = (parts, opts = {}) =>
  parts.map((p) =>
    Array.isArray(p)
      ? isEmpty(p)
        ? run(`⟨${p[1]}⟩`, { ...opts, highlight: "yellow" })
        : run(String(p[0]), opts)
      : run(p, opts)
  );
const para = (children, opts = {}) => new Paragraph({ children, spacing: { after: opts.after ?? 0 }, ...opts });

function docxHeader(doc) {
  return [
    para([run(doc.appendix)], { alignment: AlignmentType.RIGHT }),
    para([run(APPENDIX_TAIL, { size: 20 })], { alignment: AlignmentType.RIGHT, indent: { left: 4200 }, after: 240 }),
    para([run(doc.title, { bold: true, size: 28 })], { alignment: AlignmentType.CENTER }),
    ...(doc.subtitle ? [para([run(doc.subtitle, { bold: true })], { alignment: AlignmentType.CENTER, after: 200 })] : []),
  ];
}

const cellBorders = {
  top: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  left: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
  right: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
};

function docxTable(rows, leftPct = 38) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      ([label, parts]) =>
        new TableRow({
          children: [
            new TableCell({
              width: { size: leftPct, type: WidthType.PERCENTAGE },
              borders: cellBorders,
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              children: [para([run(label, { bold: true })])],
            }),
            new TableCell({
              width: { size: 100 - leftPct, type: WidthType.PERCENTAGE },
              borders: cellBorders,
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              children: [para(runs(parts), { alignment: AlignmentType.LEFT })],
            }),
          ],
        })
    ),
  });
}

const page = { margin: { top: 1134, bottom: 1134, left: 1701, right: 850 } };

function docxApplication() {
  return [
    ...docxHeader(application),
    para([run(application.note, { italics: true })], { alignment: AlignmentType.CENTER, after: 160 }),
    docxTable(application.rows),
    para([run("")], { after: 200 }),
    para([run("Примечания. Категория экспонента: студент (указаны курс и год обучения). Уровень проработки: законченная разработка (есть работающий образец и презентация).", { size: 20 })]),
  ];
}

function docxDescription() {
  return [...docxHeader(description), docxTable(description.rows, 30)];
}

function docxQuestionnaire() {
  return [
    ...docxHeader(questionnaire),
    para([run(questionnaire.intro)], { indent: { firstLine: 709 }, after: 200, alignment: AlignmentType.JUSTIFIED }),
    ...questionnaire.options.map((o) => para([run(`☐  ${o}`)], { indent: { firstLine: 709 }, after: 160, alignment: AlignmentType.JUSTIFIED })),
    para([run("Отметьте нужные варианты галочкой.", { italics: true, size: 20 })], { indent: { firstLine: 709 }, after: 480 }),
    para([run("Ф.И.О.  "), ...runs([v(a.fio, "ФИО полностью")], { underline: {} }), run("                    ____________  Подпись")], { after: 240 }),
    para([run("Дата: «___» ______________ 2026 г.")], { after: 480 }),
    para([run("* Прикладывается отсканированная версия (распечатать, подписать, отсканировать).", { size: 20 })]),
  ];
}

async function writeDocx(name, children) {
  const doc = new Document({ sections: [{ properties: { page }, children }] });
  await writeFile(path.join(OUT, `${name}.docx`), await Packer.toBuffer(doc));
}

/* ---------- HTML → PDF ---------- */

const esc = (t) => String(t).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]);
const htmlParts = (parts) =>
  parts
    .map((p) => (Array.isArray(p) ? (isEmpty(p) ? `<mark>⟨${esc(p[1])}⟩</mark>` : esc(p[0])) : esc(p)))
    .join("");

const CSS = `
@page { size: A4; margin: 20mm 15mm 20mm 30mm; }
body { font-family: "Times New Roman", serif; font-size: 12pt; line-height: 1.15; color: #000; }
.app { text-align: right; } .tail { text-align: right; font-size: 10pt; margin: 0 0 14pt 45%; }
h1 { text-align: center; font-size: 14pt; margin: 0; } h2 { text-align: center; font-size: 12pt; margin: 2pt 0 10pt; }
.note { text-align: center; font-style: italic; margin-bottom: 8pt; }
table { width: 100%; border-collapse: collapse; } td { border: 1px solid #000; padding: 3pt 5pt; vertical-align: top; text-align: left; }
td.l { font-weight: bold; text-align: left; }
mark { background: #ffeb3b; }
p { margin: 0 0 8pt; text-align: justify; } .ind { text-indent: 12.5mm; } .small { font-size: 10pt; }
`;

function htmlDoc(title, body) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function htmlHeader(doc) {
  return `<div class="app">${doc.appendix}</div><div class="tail">${APPENDIX_TAIL}</div><h1>${doc.title}</h1>${doc.subtitle ? `<h2>${esc(doc.subtitle)}</h2>` : ""}`;
}

const htmlTable = (rows, left) =>
  `<table>${rows.map(([l, p]) => `<tr><td class="l" style="width:${left}%">${esc(l)}</td><td>${htmlParts(p)}</td></tr>`).join("")}</table>`;

function htmlApplication() {
  return htmlDoc(
    "Заявка",
    `${htmlHeader(application)}<div class="note">${application.note}</div>${htmlTable(application.rows, 38)}
     <p class="small" style="margin-top:10pt">Примечания. Категория экспонента: студент (указаны курс и год обучения). Уровень проработки: законченная разработка (есть работающий образец и презентация).</p>`
  );
}

const htmlDescription = () => htmlDoc("Описание проекта", `${htmlHeader(description)}${htmlTable(description.rows, 30)}`);

function htmlQuestionnaire() {
  return htmlDoc(
    "Анкета",
    `${htmlHeader(questionnaire)}<p class="ind">${questionnaire.intro}</p>
     ${questionnaire.options.map((o) => `<p class="ind">☐&nbsp; ${esc(o)}</p>`).join("")}
     <p class="ind small"><i>Отметьте нужные варианты галочкой.</i></p><br><br>
     <p>Ф.И.О. <u>${htmlParts([v(a.fio, "ФИО полностью")])}</u> &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; ____________ Подпись</p>
     <p>Дата: «___» ______________ 2026 г.</p><br><br>
     <p class="small">* Прикладывается отсканированная версия (распечатать, подписать, отсканировать).</p>`
  );
}

async function writePdf(name, html) {
  const htmlPath = path.join(OUT, `.${name}.html`);
  await writeFile(htmlPath, html, "utf8");
  execFileSync(EDGE, [
    "--headless=new",
    "--disable-gpu",
    "--no-pdf-header-footer",
    `--print-to-pdf=${path.join(OUT, `${name}.pdf`)}`,
    pathToFileURL(htmlPath).href,
  ], { stdio: "ignore" });
  await rm(htmlPath);
}

/* ---------- сборка ---------- */

await mkdir(OUT, { recursive: true });
await writeDocx(application.file, docxApplication());
await writeDocx(description.file, docxDescription());
await writeDocx(questionnaire.file, docxQuestionnaire());
await writePdf(application.file, htmlApplication());
await writePdf(description.file, htmlDescription());
await writePdf(questionnaire.file, htmlQuestionnaire());

const missing = [];
const collect = (parts) => parts.forEach((p) => isEmpty(p) && !missing.includes(p[1]) && missing.push(p[1]));
[...application.rows, ...description.rows].forEach(([, p]) => collect(p));
console.log("Готово:", OUT);
console.log(missing.length ? `Не заполнено (${missing.length}):\n- ${missing.join("\n- ")}` : "Все поля заполнены.");

const surname = (a.fio || "").trim().split(/\s+/);
if (surname[0]) {
  const initials = surname.slice(1).map((x) => x[0] + ".").join("");
  console.log(`Имя архива: IT-технологии_ГБПОУ РО ВТИТБиД_${surname[0]} ${initials}.zip`);
}
