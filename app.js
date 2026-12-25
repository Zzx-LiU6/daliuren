const LIBRARY_URL = 'https://esm.sh/liuren-ts-lib@3.0.0';
const PALACES = [
    ['zi', '子'], ['chou', '丑'], ['yin', '寅'], ['mao', '卯'],
    ['chen', '辰'], ['si', '巳'], ['wu', '午'], ['wei', '未'],
    ['shen', '申'], ['you', '酉'], ['xu', '戌'], ['hai', '亥']
];
const LESSON_IDS = ['ke1', 'ke2', 'ke3', 'ke4'];
const LESSON_LABELS = ['第一课', '第二课', '第三课', '第四课'];
const TRANSMISSION_IDS = ['chuChuan', 'zhongChuan', 'moChuan'];
const TRANSMISSION_LABELS = ['初传', '中传', '末传'];
const $ = id => document.getElementById(id);
const datetimeInput = $('datetimeInput');
const resultArea = $('resultArea');
const platformInline = $('platformInline');
const copyBtn = $('copyBtn');
const outputText = $('outputText');
const chartButton = $('paiPanBtn');
const loadingStatus = $('loadingStatus');
const toast = $('toast');
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '浏览器本地时区';

let getLiuRenByDate;
let currentChart = null;
let chartInput = datetimeInput.value;

let toastTimer;
function dismissToast() {
    clearTimeout(toastTimer);
    toast.textContent = '';
    toast.classList.remove('show');
}

function showToast(msg) {
    clearTimeout(toastTimer);
    toast.textContent = msg;
    toast.classList.add('show');
    toastTimer = setTimeout(dismissToast, 2600);
}

async function loadLibrary() {
    try {
        const library = await import(LIBRARY_URL);
        if (typeof library.getLiuRenByDate !== 'function') {
            throw new Error('排盘库缺少必要接口');
        }
        getLiuRenByDate = library.getLiuRenByDate;
        loadingStatus.textContent = '✅ 排盘库加载成功';
        loadingStatus.dataset.state = 'ready';
        chartButton.disabled = false;
    } catch (error) {
        loadingStatus.textContent = '⚠️ 排盘库加载失败，请检查网络后重试。';
        loadingStatus.dataset.state = 'failed';
        $('retryLibraryBtn').classList.remove('hidden');
        console.error(error);
    }
}

function formatLocalDatetime(date) {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function parseCivilTime(value) {
    if (!value) throw new Error('请选择日期时间');
    const date = new Date(value);
    if (!datetimeInput.validity.valid || Number.isNaN(date.getTime())) {
        throw new Error('日期格式或范围无效');
    }
    if (formatLocalDatetime(date) !== value) {
        throw new Error('此本地时间不存在或被改写，可能处于夏令时跳时，请选择其他时间。');
    }

    // 跳时前后的偏移量可不同。用相邻两天的偏移量反查同一个本地时间。
    const minute = 60_000;
    const day = 24 * 60 * minute;
    for (const shift of [-day, day]) {
        const nearby = new Date(date.getTime() + shift);
        const difference = nearby.getTimezoneOffset() - date.getTimezoneOffset();
        const alternative = new Date(date.getTime() + difference * minute);
        if (difference && formatLocalDatetime(alternative) === value) {
            throw new Error('此本地时间重复出现，当前版本无法区分回拨前后的占时，请选择其他时间。');
        }
    }
    return date;
}

function formatTimeContext(date) {
    const offset = -date.getTimezoneOffset();
    const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
    const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
    return `${timezone} · UTC${offset < 0 ? '-' : '+'}${hours}:${minutes}`;
}

function setCopyState({ enabled = Boolean(currentChart), copied = false } = {}) {
    copyBtn.disabled = !enabled;
    copyBtn.textContent = copied ? '✅ 已复制！' : '📋 复制';
    copyBtn.classList.toggle('btn-success', copied);
    copyBtn.classList.toggle('btn-primary', !copied);
    platformInline.classList.toggle('open', copied);
}

function clearResult() {
    currentChart = null;
    dismissToast();
    resultArea.classList.add('hidden');
    outputText.value = '';
    for (const id of [
        'displayDate', 'displayTimeContext', 'displayBazi', 'displayYueJiang',
        'displayKong', 'displayKeTi', 'displayDiPan', 'displayTianPan',
        'displayTianJiang', 'displayShenSha', 'stepGuideContainer',
        ...LESSON_IDS, ...TRANSMISSION_IDS
    ]) {
        $(id)?.replaceChildren();
    }
    setCopyState();
}

function syncDateInput() {
    if (datetimeInput.value !== chartInput) {
        chartInput = datetimeInput.value;
        clearResult();
    }
}

function setNow() {
    datetimeInput.value = formatLocalDatetime(new Date());
    syncDateInput();
}

function requireText(value, field, allowEmpty = false) {
    if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
        throw new Error(`排盘库缺少有效的${field}`);
    }
    return value;
}

function readPalaces(record, label, allowEmpty = false) {
    return PALACES.map(([key, branch]) => {
        if (!record || !Object.hasOwn(record, key)) {
            throw new Error(`排盘库缺少${label}的${branch}宫`);
        }
        return requireText(record[key], `${label}的${branch}宫`, allowEmpty);
    });
}

function readList(values, label, length, separator, allowEmptyTail = false) {
    if (!Array.isArray(values) || values.length !== length) {
        throw new Error(`排盘库缺少有效的${label}`);
    }
    return Array.from(values, (value, index) =>
        requireText(value, label, allowEmptyTail && index === values.length - 1)
    ).join(separator);
}

function prepareChart(result, date) {
    const info = result?.dateInfo;
    const board = result?.tianDiPan;
    const bazi = requireText(info?.bazi, '八字');
    const pillars = bazi.trim().split(/\s+/);
    if (pillars.length !== 4 || pillars.some(pillar => pillar.length < 2)) {
        throw new Error('排盘库返回的八字格式不完整');
    }

    if (!Array.isArray(result.shenSha)) {
        throw new Error('排盘库缺少有效的神煞列表');
    }

    return {
        date: requireText(info?.date, '占时'),
        timeContext: formatTimeContext(date),
        bazi,
        yuejiang: requireText(info?.yuejiang, '月将'),
        kong: readList(info?.kong, '空亡', 2, '、'),
        keTi: requireText(result?.sanChuan?.keTi, '课体'),
        riGan: pillars[2][0],
        zhanShi: pillars[3][1],
        diPan: readPalaces(board?.diPan, '地盘'),
        tianPan: readPalaces(board?.tianPan, '天盘'),
        tianJiang: readPalaces(board?.tianJiang, '天将'),
        dunGan: readPalaces(result?.dunGan, '遁干', true),
        yangGuiRen: readPalaces(result?.yinYangGuiRen?.yangGuiRen, '阳贵人'),
        yinGuiRen: readPalaces(result?.yinYangGuiRen?.yinGuiRen, '阴贵人'),
        lessons: LESSON_IDS.map((id, index) => readList(result?.siKe?.[id], LESSON_LABELS[index], 2, ' ')),
        transmissions: TRANSMISSION_IDS.map((id, index) =>
            readList(result?.sanChuan?.[id], TRANSMISSION_LABELS[index], 4, ' ', true)),
        shenSha: Array.from(result.shenSha, item => ({
            name: requireText(item?.name, '神煞名称'),
            value: requireText(item?.value, '神煞值'),
            description: item?.description == null ? '' : requireText(item.description, '神煞说明', true)
        }))
    };
}

function doPaiPan() {
    if (!getLiuRenByDate) return;
    chartInput = datetimeInput.value;
    clearResult();
    try {
        const date = parseCivilTime(chartInput);
        const chart = prepareChart(getLiuRenByDate(date), date);
        const text = formatAIOutput(chart);
        renderResult(chart);
        renderStepGuide(chart);
        outputText.value = text;
        currentChart = chart;
        resultArea.classList.remove('hidden');
        setCopyState();
        showToast('✅ 排盘完成');
    } catch (error) {
        clearResult();
        showToast('⚠️ 排盘失败：' + error.message);
    }
}

function textSpan(value, className) {
    const span = document.createElement('span');
    span.textContent = value;
    if (className) span.className = className;
    return span;
}

function renderResult(chart) {
    $('displayDate').textContent = chart.date;
    $('displayTimeContext').textContent = chart.timeContext;
    $('displayBazi').textContent = chart.bazi;
    $('displayYueJiang').textContent = chart.yuejiang;
    $('displayKong').textContent = chart.kong;
    $('displayKeTi').textContent = chart.keTi;

    for (const [id, values] of [
        ['displayDiPan', chart.diPan], ['displayTianPan', chart.tianPan],
        ['displayTianJiang', chart.tianJiang]
    ]) {
        $(id).replaceChildren(...values.map(value => textSpan(value)));
    }
    LESSON_IDS.forEach((id, index) => { $(id).textContent = chart.lessons[index]; });
    TRANSMISSION_IDS.forEach((id, index) => { $(id).textContent = chart.transmissions[index]; });
    const shenSha = chart.shenSha.slice(0, 12).map(({ name, value }) => {
        const item = textSpan('', 'shensha-item');
        item.append(textSpan(name, 'shensha-name'), `：${value}`);
        return item;
    });
    $('displayShenSha').replaceChildren(...(shenSha.length ? shenSha : [textSpan('无', 'text-muted')]));
}

// 模板的静态标签保留，所有插值仅进入 HTML 文本节点。
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function textTemplate(parts, ...values) {
    return parts.reduce((html, part, index) => {
        const value = index < values.length
            ? String(values[index]).replace(/[&<>"']/g, char => HTML_ENTITIES[char])
            : '';
        return html + part + value;
    }, '');
}

function renderStepGuide(d) {
    const { riGan, zhanShi, keTi } = d;
    const diPanStr = d.diPan.join('、');
    const tianPanStr = d.tianPan.join('、');
    const tianJiangStr = d.tianJiang.join('、');
    const yinGuiRenStr = d.yinGuiRen.join('、');
    const yangGuiRenStr = d.yangGuiRen.join('、');
    const dunGanStr = PALACES.map(([, branch], index) => `${branch}: ${d.dunGan[index] || '空'}`).join('、');
    const [ke1, ke2, ke3, ke4] = d.lessons;
    const [chu, zhong, mo] = d.transmissions;

    let html = '<div class="step-guide">';

    // ---- 步骤1：定月将 ----
    html += textTemplate`
        <div class="step-block">
            <div class="step-title">第一步：定月将</div>
            <div class="step-desc">
                占时 <span class="value">${d.date}</span>，月将为 <span class="highlight">${d.yuejiang}</span>。
            </div>
            <div class="step-result">
                <span class="label">→ 月将 = </span>${d.yuejiang}
            </div>
        </div>
    `;

    // ---- 步骤2：排天地盘 ----
    html += textTemplate`
        <div class="step-block">
            <div class="step-title">第二步：排天地盘</div>
            <div class="step-desc">
                地盘固定：<span class="value">${diPanStr}</span><br />
                月将 <span class="highlight">${d.yuejiang}</span> 加临占时 <span class="highlight">${zhanShi}</span>，天盘顺布。
            </div>
            <div class="step-result">
                <span class="label">→ 天盘：</span>${tianPanStr}<br />
                <span class="label">→ 天将：</span>${tianJiangStr}
            </div>
        </div>
    `;

    // ---- 步骤3：遁干（新增） ----
    html += textTemplate`
        <div class="step-block" style="border-left-color:#f0883e;">
            <div class="step-title" style="color:#f0883e;">第三步：遁干</div>
            <div class="step-desc">
                天干遁于十二地支，配入课式。
            </div>
            <div class="step-result">
                <span class="label">→ 十二宫遁干：</span>${dunGanStr}
            </div>
        </div>
    `;

    // ---- 步骤4：起四课 ----
    html += textTemplate`
        <div class="step-block">
            <div class="step-title">第四步：起四课</div>
            <div class="step-desc">
                日干 <span class="highlight">${riGan}</span> 寄宫，逐课取天盘、天将。
            </div>
            <div class="step-result">
                <span class="label">第一课：</span>${ke1}<br />
                <span class="label">第二课：</span>${ke2}<br />
                <span class="label">第三课：</span>${ke3}<br />
                <span class="label">第四课：</span>${ke4}
            </div>
        </div>
    `;

    // ---- 步骤5：定三传 ----
    html += textTemplate`
        <div class="step-block">
            <div class="step-title">第五步：定三传</div>
            <div class="step-desc">
                根据四课生克关系，定三传与课体。
            </div>
            <div class="step-result">
                <span class="label">初传：</span>${chu}<br />
                <span class="label">中传：</span>${zhong}<br />
                <span class="label">末传：</span>${mo}<br />
                <span class="label">课体：</span>${keTi}
            </div>
        </div>
    `;

    // ---- 步骤6：阴阳贵人（新增） ----
    html += textTemplate`
        <div class="step-block" style="border-left-color:#f0883e;">
            <div class="step-title" style="color:#f0883e;">第六步：阴阳贵人</div>
            <div class="step-desc">
                阳贵人、阴贵人天将分布。
            </div>
            <div class="step-result">
                <span class="label">→ 阳贵人：</span>${yangGuiRenStr}<br />
                <span class="label">→ 阴贵人：</span>${yinGuiRenStr}
            </div>
        </div>
    `;

    // ---- 步骤7：课式总览 ----
    html += textTemplate`
        <div class="step-block" style="border-left-color:#f0883e;">
            <div class="step-title" style="color:#f0883e;">📋 课式总览</div>
            <div class="step-result" style="background:#161b22;border-color:#30363d;">
                <span class="label">四课：</span><br />
                &nbsp;&nbsp;${ke1}<br />
                &nbsp;&nbsp;${ke2}<br />
                &nbsp;&nbsp;${ke3}<br />
                &nbsp;&nbsp;${ke4}<br />
                <span class="label">三传：</span>${chu} → ${zhong} → ${mo}<br />
                <span class="label">课体：</span>${keTi}
            </div>
        </div>
    `;

    html += '</div>';
    $('stepGuideContainer').innerHTML = html;
}

function formatAIOutput(chart) {
    const [ke1, ke2, ke3, ke4] = chart.lessons;
    const [chu, zhong, mo] = chart.transmissions;
    const lines = [
        '【大六壬课式记录】', '',
        `时间：${chart.date}`,
        `时区：${chart.timeContext}`,
        `八字：${chart.bazi}`,
        `月将：${chart.yuejiang}`,
        `空亡：${chart.kong}`,
        `课体：${chart.keTi}`, '',
        '【天地盘】',
        `地盘：${chart.diPan.join(' ')}`,
        `天盘：${chart.tianPan.join(' ')}`,
        `天将：${chart.tianJiang.join(' ')}`, '',
        '【四课】',
        `第一课：${ke1}`, `第二课：${ke2}`, `第三课：${ke3}`, `第四课：${ke4}`, '',
        '【三传】',
        `初传：${chu}`, `中传：${zhong}`, `末传：${mo}`,
        `课体：${chart.keTi}`, ''
    ];
    const { shenSha } = chart;
    if (shenSha.length > 0) {
        lines.push('【神煞（主要）】');
        shenSha.slice(0, 15).forEach(({ name, value, description }) => {
            lines.push(`  ${name}：${value}${description ? `（${description}）` : ''}`);
        });
        if (shenSha.length > 15) lines.push(`  ... 共 ${shenSha.length} 项`);
        lines.push('');
    }
    lines.push('【请解读】请根据以上大六壬课式，针对我的问题进行详细解读。');
    return lines.join('\n');
}

async function copyAndShowPlatforms() {
    const chart = currentChart;
    if (!chart) return;
    const text = outputText.value;
    setCopyState({ enabled: false });
    let copied = false;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch {
        // 浏览器可能禁止使用 Clipboard API，接着尝试降级复制。
    }
    if (chart !== currentChart) return;
    if (!copied) {
        try {
            outputText.focus();
            outputText.select();
            copied = document.execCommand('copy') === true;
        } catch {
            // 复制区保留文本，用户可以手动选取。
        }
    }

    setCopyState({ copied });
    showToast(copied ? '📋 已复制！选择下方 AI 平台' : '⚠️ 复制失败，请手动选择并复制文本。');
}

function openAI(platform) {
    const urls = {
        chatgpt: 'https://chat.openai.com/',
        deepseek: 'https://chat.deepseek.com/',
        gemini: 'https://gemini.google.com/',
        claude: 'https://claude.ai/'
    };
    if (urls[platform]) {
        window.open(urls[platform], '_blank');
        showToast('🔗 已打开 ' + platform.charAt(0).toUpperCase() + platform.slice(1));
    }
}

function switchView(view) {
    const guide = view === 'guide';
    $('viewResultContent').classList.toggle('hidden', guide);
    $('viewGuideContent').classList.toggle('hidden', !guide);
    $('viewResultBtn').classList.toggle('active', !guide);
    $('viewGuideBtn').classList.toggle('active', guide);
}

function resetAll() {
    clearResult();
    switchView('result');
    setNow();
    showToast('↺ 已重置');
}

$('localTimezone').textContent = timezone;
datetimeInput.addEventListener('input', syncDateInput);
datetimeInput.addEventListener('change', syncDateInput);
datetimeInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        doPaiPan();
    }
});
chartButton.addEventListener('click', doPaiPan);
$('nowBtn').addEventListener('click', () => {
    setNow();
    showToast('📌 已恢复当前时间');
});
$('resetBtn').addEventListener('click', resetAll);
// 用新页面重新加载整个 ESM 依赖图，包括此前加载失败的传递依赖。
$('retryLibraryBtn').addEventListener('click', () => location.reload());
$('viewResultBtn').addEventListener('click', () => switchView('result'));
$('viewGuideBtn').addEventListener('click', () => switchView('guide'));
copyBtn.addEventListener('click', copyAndShowPlatforms);
platformInline.querySelectorAll('button[data-platform]').forEach(button => {
    button.addEventListener('click', () => openAI(button.dataset.platform));
});

setNow();
loadLibrary();
